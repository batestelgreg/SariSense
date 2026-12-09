create extension if not exists pgcrypto;


-- 1. STORES  (one row per sari-sari store)
create table if not exists stores (
    id                uuid        primary key default gen_random_uuid(),
    name              text        not null check (length(trim(name)) > 0),
    owner_name        text,
    owner_last_name   text,
    owner_first_name  text,
    owner_middle_name text,
    language          text        not null default 'en'
                                  check (language in ('en', 'tl', 'ceb')),
    avatar_url        text,
    created_at        timestamptz not null default now()
);


-- 2. USERS  (store owners / login accounts)
--    Separate from stores so one store can later have several accounts.
create table if not exists users (
    id            uuid        primary key default gen_random_uuid(),
    store_id      uuid        not null references stores(id) on delete cascade,
    email         text        not null,
    password_hash text        not null,
    created_at    timestamptz not null default now()
);

-- Email uniqueness is case-insensitive (Ana@x.com == ana@x.com).
create unique index if not exists uq_users_email_lower
    on users (lower(email));


-- 3. PRODUCTS  (master data — one row per item, never duplicated)
create table if not exists products (
    id              uuid          primary key default gen_random_uuid(),
    store_id        uuid          not null references stores(id) on delete cascade,
    name            text          not null check (length(trim(name)) > 0),
    category        text          not null default 'General',
    cost_price      numeric(10,2) not null default 0 check (cost_price >= 0),
    sell_price      numeric(10,2) not null default 0 check (sell_price >= 0),
    stock           integer       not null default 0 check (stock >= 0),
    lead_time_days  integer       not null default 3 check (lead_time_days >= 0),
    expiration_date date,
    is_active       boolean       not null default true,
    created_at      timestamptz   not null default now()
);


-- 4. SALES  (transaction table — the fact table of the system)
--    unit_price is a deliberate snapshot of the price at the moment of
--    sale. It must NOT be read from products later, otherwise historical
--    revenue would change whenever a price is edited.
create table if not exists sales (
    id         bigserial     primary key,
    store_id   uuid          not null references stores(id) on delete cascade,
    product_id uuid          not null references products(id) on delete cascade,
    quantity   integer       not null check (quantity > 0),
    unit_price numeric(10,2) not null default 0 check (unit_price >= 0),
    sold_at    date          not null default current_date,
    created_at timestamptz   not null default now()
);


-- 5. ALERTS  (anomaly findings produced by IsolationForest)
create table if not exists alerts (
    id          bigserial   primary key,
    store_id    uuid        not null references stores(id) on delete cascade,
    product_id  uuid        references products(id) on delete cascade,
    alert_date  date        not null,
    severity    text        not null default 'medium'
                            check (severity in ('low', 'medium', 'high')),
    message     text        not null,
    is_verified boolean     not null default false,
    created_at  timestamptz not null default now(),

    -- Stops the same anomaly being inserted twice on every re-scan.
    constraint uq_alerts_finding unique (product_id, alert_date, message)
);


--  INDEXES — chosen to match the actual query patterns

-- Products are listed per store; partial index keeps it small.
create index if not exists idx_products_store_active
    on products (store_id)
    where is_active;

-- Expiring/expired product lookups per store.
create index if not exists idx_products_store_expiration
    on products (store_id, expiration_date)
    where is_active and expiration_date is not null;

-- Dashboard: "sales for this store in the last N days"
create index if not exists idx_sales_store_date
    on sales (store_id, sold_at desc);

-- Forecasting: "sales of this product over time"
create index if not exists idx_sales_product_date
    on sales (product_id, sold_at desc);

-- Alerts page: unverified alerts per store, newest first
create index if not exists idx_alerts_store_recent
    on alerts (store_id, is_verified, alert_date desc);



-- VIEW — daily quantity per product (feeds the ML feature builder)
create or replace view v_daily_sales as
select
    s.store_id,
    s.product_id,
    s.sold_at,
    sum(s.quantity)::int           as quantity,
    sum(s.quantity * s.unit_price) as revenue
from sales s
group by s.store_id, s.product_id, s.sold_at;


-- 6. CHAT_SESSIONS  (persistent AI assistant conversations per store)
create table if not exists chat_sessions (
    id         uuid        primary key default gen_random_uuid(),
    store_id   uuid        not null references stores(id) on delete cascade,
    title      text        not null default 'New chat' check (length(trim(title)) > 0),
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);


-- 7. CHAT_MESSAGES  (ordered turns inside a chat session)
create table if not exists chat_messages (
    id         bigserial   primary key,
    session_id uuid        not null references chat_sessions(id) on delete cascade,
    store_id   uuid        not null references stores(id) on delete cascade,
    role       text        not null check (role in ('user', 'assistant')),
    content    text        not null,
    source     text        not null default 'gemini'
                           check (source in ('gemini', 'fallback', 'rules')),
    created_at timestamptz not null default now()
);

-- Assistant history sidebar: newest conversations per store
create index if not exists idx_chat_sessions_store_updated
    on chat_sessions (store_id, updated_at desc);

-- Assistant thread: messages for a session in chronological order
create index if not exists idx_chat_messages_session_id
    on chat_messages (session_id, id asc);

-- 8. INVENTORY_LOGS  (audit trail for stock-in, stock-out, edits, and sale undos)
create table if not exists inventory_logs (
    id            bigserial   primary key,
    store_id      uuid        not null references stores(id) on delete cascade,
    product_id    uuid        references products(id) on delete set null,
    product_name  text        not null,
    action        text        not null
                              check (action in ('stock_in', 'stock_out', 'edit', 'created', 'activated', 'deactivated', 'sale_undo')),
    qty_change    integer     not null default 0,
    stock_before  integer,
    stock_after   integer,
    reason        text,
    note          text,
    created_at    timestamptz not null default now()
);

-- Inventory history logs per store, newest first
create index if not exists idx_inventory_logs_store_created
    on inventory_logs (store_id, created_at desc);

-- Security lockdown: enable Row-Level Security on all tables and revoke direct
-- Supabase PostgREST access from anon/authenticated roles (Flask uses owner role).
alter table stores         enable row level security;
alter table users          enable row level security;
alter table products       enable row level security;
alter table sales          enable row level security;
alter table alerts         enable row level security;
alter table chat_sessions  enable row level security;
alter table chat_messages  enable row level security;
alter table inventory_logs enable row level security;

do $$
begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        revoke all on all tables in schema public from anon;
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
        revoke all on all tables in schema public from authenticated;
    end if;
end $$;