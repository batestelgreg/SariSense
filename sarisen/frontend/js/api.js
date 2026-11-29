/* ==================================================================
   Shared API client + auth helpers
   ================================================================== */

const API_BASE = (window.SARISENSE_API || "http://127.0.0.1:5000").replace(/\/$/, "");

const Token = {
  get()   { return localStorage.getItem("sarisen_token"); },
  set(t)  { localStorage.setItem("sarisen_token", t); },
  clear() {
    localStorage.removeItem("sarisen_token");
    localStorage.removeItem("sarisen_store");
  },
};

const Store = {
  get()  { try { return JSON.parse(localStorage.getItem("sarisen_store")); } catch { return null; } },
  set(s) { localStorage.setItem("sarisen_store", JSON.stringify(s)); },
};

/** Fetch wrapper: adds the Bearer token, parses JSON, throws readable errors. */
async function api(path, { method = "GET", body = null } = {}) {
  const headers = { "Content-Type": "application/json" };
  const token = Token.get();
  if (token) headers.Authorization = `Bearer ${token}`;

  let res;
  try {
    res = await fetch(API_BASE + path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new Error("Cannot reach the server. Is the backend running?");
  }

  let data = {};
  try { data = await res.json(); } catch { /* empty body */ }

  if (res.status === 401) {
    Token.clear();
    if (!document.getElementById("loginForm")) location.href = "index.html";
    throw new Error("Session expired. Please log in again.");
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

/** Redirect to the login page when there is no token. */
function requireLogin() {
  if (!Token.get()) {
    location.href = "index.html";
    return false;
  }
  return true;
}

function logout() {
  Token.clear();
  location.href = "index.html";
}

/* ---------------- formatting helpers ---------------- */
const peso = (n) =>
  "₱" + Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const pesoShort = (n) => {
  const v = Number(n || 0);
  if (v >= 1000) return "₱" + (v / 1000).toFixed(1) + "k";
  return "₱" + v.toFixed(0);
};

const prettyDate = (iso) => {
  const d = new Date(iso + (iso.length === 10 ? "T00:00:00" : ""));
  return d.toLocaleDateString("en-PH", { month: "short", day: "numeric" });
};

const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );

function toast(message, type = "danger") {
  let box = document.getElementById("toastBox");
  if (!box) {
    box = document.createElement("div");
    box.id = "toastBox";
    box.style.cssText =
      "position:fixed;top:18px;left:50%;transform:translateX(-50%);z-index:9999;" +
      "display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none";
    document.body.appendChild(box);
  }
  const el = document.createElement("div");
  el.textContent = message;
  el.style.cssText =
    `background:${type === "success" ? "#15803d" : "#b91c1c"};color:#fff;` +
    "padding:11px 18px;border-radius:10px;font-size:13.5px;font-weight:600;" +
    "box-shadow:0 10px 30px -10px rgba(0,0,0,.5);max-width:90vw";
  box.appendChild(el);
  setTimeout(() => el.remove(), 3800);
}

/** Auto-scroll any table or list container once it exceeds `maxRows` items. */
function observeAutoScroll(target, wrap, getItems, getHeadHeight, maxRows = 10) {
  const sync = () => {
    const items = getItems();
    if (items.length <= maxRows) {
      wrap.style.maxHeight = "";
      wrap.style.removeProperty("--scroll-max");
      wrap.classList.remove("is-scrollable");
      return;
    }

    requestAnimationFrame(() => {
      const headH = getHeadHeight();
      const span = items[maxRows - 1].getBoundingClientRect().bottom - items[0].getBoundingClientRect().top;
      if (span > 0) {
        const px = `${Math.ceil(headH + span)}px`;
        wrap.style.setProperty("--scroll-max", px);
        if (!wrap.classList.contains("list-scroll")) wrap.style.maxHeight = px;
        wrap.classList.add("is-scrollable");
      }
    });
  };

  new MutationObserver(sync).observe(target, { childList: true });
  sync();
}

function initTableAutoScroll(maxRows = 10) {
  document.querySelectorAll("table.table-x").forEach((table) => {
    const tbody = table.tBodies[0];
    const wrap = table.closest(".table-responsive");
    if (!tbody || !wrap) return;
    observeAutoScroll(
      tbody,
      wrap,
      () => Array.from(tbody.rows).filter((r) => !r.querySelector(".empty")),
      () => (table.tHead ? table.tHead.getBoundingClientRect().height : 0),
      maxRows
    );
  });

  document.querySelectorAll("[data-auto-scroll]").forEach((list) => {
    const limit = parseInt(list.dataset.autoScroll || String(maxRows), 10) || maxRows;
    observeAutoScroll(
      list,
      list,
      () => Array.from(list.children).filter((el) => !el.classList.contains("empty")),
      () => 0,
      limit
    );
  });
}

/** Paint the store name + wire up the logout button on every page. */
function paintChrome() {
  const store = Store.get();
  const main = document.querySelector("main.main");
  if (main && !main.querySelector(".mobile-topbar")) {
    const bar = document.createElement("div");
    bar.className = "mobile-topbar";
    bar.innerHTML =
      `<div class="brand-mini">` +
        `<div class="brand-mark">S</div>` +
        `<span data-store-name>${escapeHtml(store?.name || "My Store")}</span>` +
      `</div>` +
      `<button type="button" class="btn-x btn-ghost-x btn-xs-x" data-logout>` +
        `<i class="bi bi-box-arrow-right"></i> Log out` +
      `</button>`;
    main.prepend(bar);
  }

  document.querySelectorAll("[data-store-name]").forEach((el) => {
    el.textContent = store?.name || "My Store";
  });
  document.querySelectorAll("[data-logout]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      logout();
    });
  });
  initTableAutoScroll(10);
}
