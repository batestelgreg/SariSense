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
    source     text        not null default 'rules'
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

-- 9. SEASONAL_EVENTS  (12-month Philippine retail occasion multipliers)
create table if not exists seasonal_events (
    month             smallint      primary key check (month between 1 and 12),
    month_name        text          not null,
    occasion_name     text          not null,
    occasion_tag      text          not null,
    summary_en        text          not null,
    summary_tl        text          not null,
    summary_ceb       text          not null,
    beverages_mult    numeric(4,2)  not null default 1.00 check (beverages_mult > 0),
    snacks_mult       numeric(4,2)  not null default 1.00 check (snacks_mult > 0),
    noodles_mult      numeric(4,2)  not null default 1.00 check (noodles_mult > 0),
    staples_mult      numeric(4,2)  not null default 1.00 check (staples_mult > 0),
    household_mult    numeric(4,2)  not null default 1.00 check (household_mult > 0),
    fresh_mult        numeric(4,2)  not null default 1.00 check (fresh_mult > 0),
    general_mult      numeric(4,2)  not null default 1.00 check (general_mult > 0),
    prep_days_before  smallint      not null default 7 check (prep_days_before between 1 and 45)
);

-- 10. SEASONAL_CATALOG  (unified Philippine sari-sari catalog linked to ml_sales_dataset)
create table if not exists seasonal_catalog (
    product_code     text           primary key,
    product_name     text           not null unique check (length(trim(product_name)) > 0),
    category         text           not null default 'General',
    suggested_cost   numeric(10,2)  not null check (suggested_cost >= 0),
    suggested_price  numeric(10,2)  not null check (suggested_price >= 0),
    baseline_daily   numeric(8,2)   not null default 1.00 check (baseline_daily >= 0),
    peak_months      smallint[]     not null default '{}',
    keywords         text[]         not null default '{}',
    pair_with        text[]         not null default '{}',
    occasion_reason  text           not null default '',
    lead_prep_days   smallint       not null default 7 check (lead_prep_days between 1 and 45),
    created_at       timestamptz    not null default now()
);

-- 11. ML_SALES_DATASET  (benchmark daily sales dataset stored in PostgreSQL for ML training & seasonal proof)
create table if not exists ml_sales_dataset (
    id            bigserial  primary key,
    sale_date     date       not null,
    product_code  text       not null references seasonal_catalog(product_code) on delete cascade,
    product_name  text       not null,
    category      text       not null,
    dow           smallint   not null check (dow between 0 and 6),
    dom           smallint   not null check (dom between 1 and 31),
    month         smallint   not null check (month between 1 and 12),
    is_weekend    boolean    not null default false,
    is_payday     boolean    not null default false,
    occasion      text       not null default '',
    units_sold    integer    not null check (units_sold >= 0),
    constraint uq_ml_sales_dataset_date_prod unique (sale_date, product_code)
);

create index if not exists idx_ml_sales_dataset_prod_date
    on ml_sales_dataset (product_code, sale_date);

create index if not exists idx_ml_sales_dataset_month_prod
    on ml_sales_dataset (month, product_code);

create or replace view v_ml_dataset_monthly as
select
    product_code,
    product_name,
    category,
    month,
    count(*)::int as days_observed,
    sum(units_sold)::int as total_units,
    round(avg(units_sold)::numeric, 2) as avg_daily_units,
    round((avg(units_sold) * 30.0)::numeric, 1) as est_monthly_units
from ml_sales_dataset
group by product_code, product_name, category, month;

-- 12. ASSISTANT_INTENTS  (NLP TF-IDF intent training phrases stored in PostgreSQL)
create table if not exists assistant_intents (
    id         bigserial    primary key,
    intent     text         not null,
    language   text         not null check (language in ('en', 'tl', 'ceb')),
    phrase     text         not null,
    is_active  boolean      not null default true,
    created_at timestamptz  not null default now(),
    constraint uq_assistant_intents_phrase unique (intent, language, phrase)
);

create index if not exists idx_assistant_intents_active
    on assistant_intents (is_active)
    where is_active;

alter table seasonal_events   enable row level security;
alter table seasonal_catalog  enable row level security;
alter table ml_sales_dataset  enable row level security;
alter table assistant_intents enable row level security;

do $$
begin
    if exists (select 1 from pg_roles where rolname = 'anon') then
        revoke all on all tables in schema public from anon;
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
        revoke all on all tables in schema public from authenticated;
    end if;
end $$;