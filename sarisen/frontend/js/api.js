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

const LANG_LABELS = { en: "English", tl: "Tagalog", ceb: "Cebuano" };

function initialsFor(store) {
  const src = (store?.owner_name || store?.name || "S").trim();
  const words = src.split(/\s+/).filter(Boolean);
  if (words.length >= 2) return (words[0][0] + words[1][0]).toUpperCase();
  return src.slice(0, 2).toUpperCase();
}

function profileSubtext(store) {
  const lang = LANG_LABELS[store?.language] || "English";
  return store?.owner_name ? `${store.owner_name} · ${lang}` : lang;
}

function ensureSettingsModal() {
  let modal = document.getElementById("ssSettingsModal");
  if (modal) return modal;

  modal = document.createElement("div");
  modal.id = "ssSettingsModal";
  modal.className = "ss-backdrop";
  modal.setAttribute("role", "dialog");
  modal.setAttribute("aria-modal", "true");
  modal.setAttribute("aria-labelledby", "ssModalTitle");
  modal.innerHTML =
    `<div class="ss-dialog">` +
      `<div class="ss-head">` +
        `<h5 id="ssModalTitle"><i class="bi bi-gear me-2" style="color:var(--accent)"></i>Account &amp; Store Settings</h5>` +
        `<button type="button" class="ss-close" id="ssCloseBtn" aria-label="Close">&times;</button>` +
      `</div>` +
      `<div class="ss-body">` +
        `<div class="auth-tabs mb-3">` +
          `<div class="auth-tab active" data-ss-tab="profile">Store profile</div>` +
          `<div class="auth-tab" data-ss-tab="password">Change password</div>` +
        `</div>` +
        `<form id="ssProfileForm">` +
          `<div class="mb-3">` +
            `<label class="label-x" for="ssStoreName">Store name</label>` +
            `<input class="input-x" id="ssStoreName" required minlength="2" />` +
          `</div>` +
          `<div class="mb-3">` +
            `<label class="label-x" for="ssOwnerName">Owner name</label>` +
            `<input class="input-x" id="ssOwnerName" placeholder="Full name" />` +
          `</div>` +
          `<div class="mb-3">` +
            `<label class="label-x" for="ssLanguage">Assistant language</label>` +
            `<select class="input-x" id="ssLanguage">` +
              `<option value="en">English</option>` +
              `<option value="tl">Tagalog</option>` +
              `<option value="ceb">Cebuano / Bisaya</option>` +
            `</select>` +
          `</div>` +
          `<div class="d-flex justify-content-end gap-2">` +
            `<button type="button" class="btn-x btn-ghost-x" data-ss-close>Cancel</button>` +
            `<button type="submit" class="btn-x btn-primary-x" id="ssProfileBtn">Save changes</button>` +
          `</div>` +
        `</form>` +
        `<form id="ssPasswordForm" style="display:none">` +
          `<div class="mb-3">` +
            `<label class="label-x" for="ssCurPass">Current password</label>` +
            `<input type="password" class="input-x" id="ssCurPass" autocomplete="current-password" required />` +
          `</div>` +
          `<div class="mb-3">` +
            `<label class="label-x" for="ssNewPass">New password</label>` +
            `<input type="password" class="input-x" id="ssNewPass" autocomplete="new-password" minlength="6" required />` +
          `</div>` +
          `<div class="mb-3">` +
            `<label class="label-x" for="ssConfPass">Confirm new password</label>` +
            `<input type="password" class="input-x" id="ssConfPass" autocomplete="new-password" minlength="6" required />` +
          `</div>` +
          `<div class="d-flex justify-content-end gap-2">` +
            `<button type="button" class="btn-x btn-ghost-x" data-ss-close>Cancel</button>` +
            `<button type="submit" class="btn-x btn-accent-x" id="ssPassBtn">Update password</button>` +
          `</div>` +
        `</form>` +
      `</div>` +
    `</div>`;
  document.body.appendChild(modal);

  const close = () => modal.classList.remove("open");
  modal.querySelector("#ssCloseBtn").addEventListener("click", close);
  modal.querySelectorAll("[data-ss-close]").forEach((b) => b.addEventListener("click", close));
  modal.addEventListener("click", (e) => { if (e.target === modal) close(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal.classList.contains("open")) close();
  });

  const tabs = modal.querySelectorAll("[data-ss-tab]");
  const pForm = modal.querySelector("#ssProfileForm");
  const pwForm = modal.querySelector("#ssPasswordForm");
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => {
      const target = tab.dataset.ssTab;
      tabs.forEach((t) => t.classList.toggle("active", t.dataset.ssTab === target));
      pForm.style.display = target === "profile" ? "block" : "none";
      pwForm.style.display = target === "password" ? "block" : "none";
    });
  });

  pForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = modal.querySelector("#ssProfileBtn");
    btn.disabled = true;
    try {
      const res = await api("/api/me", {
        method: "PATCH",
        body: {
          name: modal.querySelector("#ssStoreName").value.trim(),
          owner_name: modal.querySelector("#ssOwnerName").value.trim(),
          language: modal.querySelector("#ssLanguage").value,
        },
      });
      if (res.store) {
        Store.set(res.store);
        refreshProfileChrome();
      }
      toast("Store settings saved.", "success");
      close();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  pwForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const current_password = modal.querySelector("#ssCurPass").value;
    const new_password = modal.querySelector("#ssNewPass").value;
    const confirm_password = modal.querySelector("#ssConfPass").value;
    if (new_password !== confirm_password) {
      toast("New passwords do not match.");
      return;
    }
    const btn = modal.querySelector("#ssPassBtn");
    btn.disabled = true;
    try {
      await api("/api/auth/password", {
        method: "POST",
        body: { current_password, new_password },
      });
      pwForm.reset();
      toast("Password updated successfully.", "success");
      close();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  return modal;
}

async function openSettingsModal(tabName = "profile") {
  const modal = ensureSettingsModal();
  const store = Store.get() || {};
  modal.querySelector("#ssStoreName").value = store.name || "";
  modal.querySelector("#ssOwnerName").value = store.owner_name || "";
  modal.querySelector("#ssLanguage").value = store.language || "en";
  modal.querySelectorAll("[data-ss-tab]").forEach((t) => {
    t.classList.toggle("active", t.dataset.ssTab === tabName);
  });
  modal.querySelector("#ssProfileForm").style.display = tabName === "profile" ? "block" : "none";
  modal.querySelector("#ssPasswordForm").style.display = tabName === "password" ? "block" : "none";
  modal.classList.add("open");

  if (store.owner_name === undefined) {
    try {
      const res = await api("/api/me");
      if (res.store) {
        Store.set(res.store);
        refreshProfileChrome();
        modal.querySelector("#ssStoreName").value = res.store.name || "";
        modal.querySelector("#ssOwnerName").value = res.store.owner_name || "";
        modal.querySelector("#ssLanguage").value = res.store.language || "en";
      }
    } catch { /* ignore background sync failure */ }
  }
}

function refreshProfileChrome() {
  const store = Store.get() || {};
  document.querySelectorAll("[data-store-name]").forEach((el) => {
    el.textContent = store.name || "My Store";
  });
  document.querySelectorAll("[data-profile-avatar]").forEach((el) => {
    el.textContent = initialsFor(store);
  });
  document.querySelectorAll("[data-profile-sub]").forEach((el) => {
    el.textContent = profileSubtext(store);
  });
}

/** Paint the store profile footer, mobile topbar, settings modal, and auto-scroll. */
function paintChrome() {
  const store = Store.get() || {};
  const main = document.querySelector("main.main");
  if (main && !main.querySelector(".mobile-topbar")) {
    const bar = document.createElement("div");
    bar.className = "mobile-topbar";
    bar.innerHTML =
      `<div class="brand-mini">` +
        `<div class="brand-mark">S</div>` +
        `<span data-store-name>${escapeHtml(store.name || "My Store")}</span>` +
      `</div>` +
      `<div class="d-flex align-items-center gap-1">` +
        `<button type="button" class="btn-x btn-ghost-x btn-xs-x" data-open-settings title="Settings" aria-label="Settings">` +
          `<i class="bi bi-gear"></i>` +
        `</button>` +
        `<button type="button" class="btn-x btn-ghost-x btn-xs-x" data-logout>` +
          `<i class="bi bi-box-arrow-right"></i> Log out` +
        `</button>` +
      `</div>`;
    main.prepend(bar);
  }

  const foot = document.querySelector(".sidebar-foot");
  if (foot && !foot.querySelector(".profile-card")) {
    foot.innerHTML =
      `<div class="profile-menu" id="profileMenu">` +
        `<button type="button" data-open-settings><i class="bi bi-gear"></i> Settings</button>` +
        `<button type="button" class="danger" data-logout><i class="bi bi-box-arrow-right"></i> Log out</button>` +
      `</div>` +
      `<div class="profile-card">` +
        `<div class="profile-avatar" data-profile-avatar>${escapeHtml(initialsFor(store))}</div>` +
        `<div class="profile-info">` +
          `<div class="profile-name" data-store-name>${escapeHtml(store.name || "My Store")}</div>` +
          `<div class="profile-sub" data-profile-sub>${escapeHtml(profileSubtext(store))}</div>` +
        `</div>` +
        `<button type="button" class="profile-gear" id="profileGearBtn" title="Settings & account" aria-label="Settings and account" aria-expanded="false">` +
          `<i class="bi bi-gear"></i>` +
        `</button>` +
      `</div>`;

    const menu = foot.querySelector("#profileMenu");
    const gear = foot.querySelector("#profileGearBtn");
    gear.addEventListener("click", (e) => {
      e.stopPropagation();
      const open = menu.classList.toggle("open");
      gear.setAttribute("aria-expanded", String(open));
    });
    document.addEventListener("click", (e) => {
      if (!foot.contains(e.target) && menu.classList.contains("open")) {
        menu.classList.remove("open");
        gear.setAttribute("aria-expanded", "false");
      }
    });
  }

  refreshProfileChrome();
  document.querySelectorAll("[data-open-settings]").forEach((el) => {
    el.addEventListener("click", () => {
      document.getElementById("profileMenu")?.classList.remove("open");
      openSettingsModal("profile");
    });
  });
  document.querySelectorAll("[data-logout]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      logout();
    });
  });
  initTableAutoScroll(10);
}
