/* Shared API client and authentication helpers. */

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

/** Fetch wrapper: adds the Bearer token, client date sync, parses JSON, throws readable errors. */
async function api(path, { method = "GET", body = null } = {}) {
  const headers = { "Content-Type": "application/json" };
  const clientDate = typeof phIsoToday === "function" ? phIsoToday() : "";
  if (clientDate) headers["X-Client-Date"] = clientDate;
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
    if (!document.getElementById("loginForm")) location.href = "login.html";
    throw new Error("Session expired. Please log in again.");
  }
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

/** Redirect to the login page when there is no token. */
function requireLogin() {
  if (!Token.get()) {
    location.href = "login.html";
    return false;
  }
  return true;
}

function logout() {
  sessionStorage.removeItem("sarisen_sidebar_hover");
  sessionStorage.removeItem("sarisen_alert_badge");
  Token.clear();
  location.href = "index.html";
}

/* Formatting helpers. */
const peso = (n) =>
  "₱" + Number(n || 0).toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

const pesoShort = (n) => {
  const v = Number(n || 0);
  if (v >= 1000) return "₱" + (v / 1000).toFixed(1) + "k";
  return "₱" + v.toFixed(0);
};

const PH_TZ = "Asia/Manila";

function parseIsoDate(iso) {
  if (!iso) return null;
  const s = String(iso).trim();
  if (!s) return null;
  const normalized = s.length === 10 && /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00+08:00` : s;
  const d = new Date(normalized);
  return Number.isNaN(d.getTime()) ? null : d;
}

const prettyDate = (iso) => {
  const d = parseIsoDate(iso);
  if (!d) return "—";
  return d.toLocaleDateString("en-PH", { month: "short", day: "numeric", timeZone: PH_TZ });
};

const prettyDateFull = (iso) => {
  const d = parseIsoDate(iso);
  if (!d) return "—";
  return d.toLocaleDateString("en-PH", {
    month: "short", day: "numeric", year: "numeric", timeZone: PH_TZ,
  });
};

const prettyDateTime = (iso) => {
  const d = parseIsoDate(iso);
  if (!d) return "—";
  return d.toLocaleString("en-PH", {
    month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", timeZone: PH_TZ,
  });
};

function phIsoDate(input = new Date()) {
  const d = input instanceof Date ? input : parseIsoDate(input);
  if (!d) return "";
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: PH_TZ, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(d);
}

const phIsoToday = () => phIsoDate(new Date());

const phIsoDaysAgo = (n) => phIsoDate(new Date(Date.now() - Number(n || 0) * 86400000));

const phNowPretty = () => prettyDateTime(new Date().toISOString());

function formatSaleDate(soldAt, createdAt) {
  if (createdAt && soldAt && phIsoDate(createdAt) === String(soldAt).slice(0, 10)) {
    return prettyDateTime(createdAt);
  }
  return prettyDateFull(soldAt);
}

function csvDateText(iso) {
  const d = parseIsoDate(iso);
  if (!d) return "";
  return d.toLocaleDateString("en-PH", {
    weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: PH_TZ,
  });
}

function csvDateTimeText(iso) {
  const d = parseIsoDate(iso);
  if (!d) return "";
  return d.toLocaleString("en-PH", {
    weekday: "short", month: "short", day: "numeric", year: "numeric",
    hour: "numeric", minute: "2-digit", timeZone: PH_TZ,
  });
}

function csvSaleDate(soldAt, createdAt) {
  if (createdAt && soldAt && phIsoDate(createdAt) === String(soldAt).slice(0, 10)) {
    return csvDateTimeText(createdAt);
  }
  return csvDateText(soldAt);
}

/* Compute expiration status against Philippine today with a 14-day default warning window. */
function getExpirationStatus(isoDate, warnDays = 14) {
  const s = String(isoDate || "").trim().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return { state: "none", label: "—", sub: "", cls: "", daysLeft: null, dateText: "—" };
  }
  const [ey, em, ed] = s.split("-").map(Number);
  const [ty, tm, td] = phIsoToday().split("-").map(Number);
  const daysLeft = Math.round((Date.UTC(ey, em - 1, ed) - Date.UTC(ty, tm - 1, td)) / 86400000);
  const dateText = prettyDateFull(s);

  const _tl = typeof window.t === "function" ? window.t : ((k) => k);
  const _fd = typeof window.fmtDaysWhole === "function" ? window.fmtDaysWhole : ((n) => `${Math.round(n)}d`);
  const _lang = typeof window.storeLang === "function" ? window.storeLang() : "en";

  if (daysLeft <= 0) {
    const expiredAgo =
      daysLeft === 0
        ? (_lang === "ceb" ? "Ma-expire karon" : _lang === "tl" ? "Mag-e-expire ngayon" : "Expires today")
        : (_lang === "ceb" ? `${Math.abs(daysLeft)} ka adlaw na nilabay` : _lang === "tl" ? `${Math.abs(daysLeft)} araw na nakalipas` : `${Math.abs(daysLeft)}d ago`);
    return {
      state: "expired",
      label: _tl("exp_expired"),
      sub: expiredAgo,
      cls: "bg-critical",
      daysLeft,
      dateText,
    };
  }
  if (daysLeft <= warnDays) {
    const leftTxt = _lang === "ceb" ? `${_fd(daysLeft)} na lang` : _lang === "tl" ? `${_fd(daysLeft)} natitira` : `${_fd(daysLeft)} left`;
    return {
      state: "soon",
      label: _tl("exp_soon"),
      sub: leftTxt,
      cls: "bg-high",
      daysLeft,
      dateText,
    };
  }
  const goodTxt = _lang === "ceb" ? `${_fd(daysLeft)} pa` : _lang === "tl" ? `${_fd(daysLeft)} natitira` : `${_fd(daysLeft)} left`;
  return {
    state: "good",
    label: _tl("exp_good"),
    sub: goodTxt,
    cls: "bg-low",
    daysLeft,
    dateText,
  };
}

/* Treat out-of-stock products (stock <= 0) as having no active batch expiration. */
function effectiveExpirationStatus(product, warnDays = 14) {
  if (!product || Math.round(Number(product.stock || 0)) <= 0) {
    return { state: "none", label: "—", sub: "", cls: "", daysLeft: null, dateText: "—" };
  }
  return getExpirationStatus(product.expiration_date, warnDays);
}

const escapeHtml = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])
  );

/* Shared FSN velocity badge, sales trend indicator, (i) technical tooltip, and decline-recovery panel builders. */
function infoTipHtml(text) {
  if (!text) return "";
  const safe = escapeHtml(text);
  return `<span class="ss-info-tip" tabindex="0" role="note" aria-label="Technical formula" data-tip="${safe}" title="${safe}">i</span>`;
}

function fsnBadgeHtml(fsn, label) {
  const key = fsn || "non_moving";
  const lang = typeof window.storeLang === "function" ? window.storeLang() : "en";
  const text = (typeof window.fsnLocalizedLabel === "function" ? window.fsnLocalizedLabel(key) : label) || "Non-Moving";
  const tips = {
    en: {
      fast: "Sells quickly — high customer demand over the last 30 days.",
      normal: "Steady everyday seller — moderate turnover.",
      slow: "Sells slowly — stock tends to sit on the shelf for over 30 days.",
      non_moving: "No units sold in the last 30 days — money is sitting in this stock.",
      new_suggestion: "Not in your store yet — dynamically suggested based on the upcoming season and items your store already sells.",
    },
    tl: {
      fast: "Mabilis mabenta — mataas ang demand sa nakaraang 30 araw.",
      normal: "Katamtamang benta — tuloy-tuloy araw-araw.",
      slow: "Mabagal mabenta — matagal nakatengga ang stock lampas 30 araw.",
      non_moving: "Walang nabenta sa nakaraang 30 araw — naka-tengga ang puhunan dito.",
      new_suggestion: "Wala pa sa tindahan mo — iminungkahing idagdag para sa parating na okasyon.",
    },
    ceb: {
      fast: "Kusog kaayo mahalin sa miaging 30 ka adlaw.",
      normal: "Regular ang halin kada adlaw.",
      slow: "Hinay mahalin — sobra 30 ka adlaw na sa estante.",
      non_moving: "Walay nahalin sa miaging 30 ka adlaw — natanggong ang puhunan.",
      new_suggestion: "Wala pa sa imong tindahan — sugyot nga idugang para sa umaabot nga okasyon.",
    },
  };
  const tip = (tips[lang] || tips.en)[key] || "";
  return `<span class="badge-x bg-fsn-${escapeHtml(key)}" title="${escapeHtml(tip)}">${escapeHtml(text)}</span>`;
}

function trendReasonText(pct, isNewSales = false, ctx = null) {
  const val = Number(pct || 0);
  const abs = Math.round(Math.abs(val));
  const lang = typeof window.storeLang === "function" ? window.storeLang() : "en";
  const hasStoreRev = ctx && ctx.recentRev !== undefined && ctx.priorRev !== undefined;
  const hasProdUnits = ctx && ctx.recentUnits !== undefined && ctx.priorUnits !== undefined;

  if (hasStoreRev) {
    const rTxt = peso(ctx.recentRev);
    const pTxt = peso(ctx.priorRev);
    const isHalf = ctx.window === "half";
    if (val <= -5 && abs >= 5) {
      return lang === "ceb"
        ? `Niubos og ${abs}% kay ${rTxt} ra ang halin ${isHalf ? "sa ulahing katunga" : "karong semana"} kumpara sa ${pTxt} ${isHalf ? "sa unang katunga" : "sa miaging semana"}.`
        : lang === "tl"
          ? `Bumaba ng ${abs}% dahil ${rTxt} lang ang benta ${isHalf ? "sa huling kalahati" : "ngayong linggo"} kumpara sa ${pTxt} ${isHalf ? "sa unang kalahati" : "noong nakaraang linggo"}.`
          : `Sales dropped ${abs}% because ${isHalf ? "recent" : "this week's"} sales (${rTxt}) were lower than ${isHalf ? "earlier" : "last week"} (${pTxt}).`;
    }
    if (val >= 5 && abs >= 5) {
      return lang === "ceb"
        ? `Nisaka og +${abs}% kay mas dako ang halin ${isHalf ? "sa ulahing katunga" : "karong semana"} (${rTxt}) kumpara sa ${pTxt} ${isHalf ? "sa unang katunga" : "sa miaging semana"}.`
        : lang === "tl"
          ? `Tumaas ng +${abs}% dahil mas malaki ang benta ${isHalf ? "sa huling kalahati" : "ngayong linggo"} (${rTxt}) kumpara sa ${pTxt} ${isHalf ? "sa unang kalahati" : "noong nakaraang linggo"}.`
          : `Sales grew +${abs}% because ${isHalf ? "recent" : "this week's"} sales (${rTxt}) were higher than ${isHalf ? "earlier" : "last week"} (${pTxt}).`;
    }
    return lang === "ceb"
      ? `Halos pareho ra ang halin (${rTxt} vs. ${pTxt}).`
      : lang === "tl"
        ? `Halos pareho lang ang benta (${rTxt} vs. ${pTxt}).`
        : `Sales stayed steady (${rTxt} vs. ${pTxt}).`;
  }

  if (isNewSales && val > 0) {
    const uRec = hasProdUnits ? Math.round(Number(ctx.recentUnits || 0)) : null;
    if (uRec !== null) {
      return lang === "ceb"
        ? `Bag-ong halin — ${uRec} pcs nahalin sa miaging 2 ka semana (gikan 0 sa una).`
        : lang === "tl"
          ? `Bagong benta — ${uRec} pcs nabenta sa nakaraang 2 linggo (mula 0 dati).`
          : `New recent sales — sold ${uRec} pcs in the last 2 weeks (up from 0 earlier).`;
    }
    return lang === "ceb"
      ? "Bag-ong halin — walay halin sa naunang 2 ka semana, unya nahalin sa miaging 2 ka semana."
      : lang === "tl"
        ? "Bagong benta — walang benta sa naunang 2 linggo, tapos nakabenta sa nakaraang 2 linggo."
        : "New recent sales — had 0 sales in the earlier 2 weeks and started selling in the last 2 weeks.";
  }

  if (hasProdUnits) {
    const uRec = Math.round(Number(ctx.recentUnits || 0));
    const uPri = Math.round(Number(ctx.priorUnits || 0));
    if (val <= -5 && abs >= 5) {
      return lang === "ceb"
        ? `Niubos og ${abs}% kay ${uRec} pcs na lang ang nahalin sa miaging 2 ka semana kumpara sa ${uPri} pcs sa naunang 2 ka semana.`
        : lang === "tl"
          ? `Bumaba ng ${abs}% dahil ${uRec} pcs na lang ang nabenta sa nakaraang 2 linggo kumpara sa ${uPri} pcs sa naunang 2 linggo.`
          : `Dropped ${abs}% because only ${uRec} pcs sold in the last 2 weeks vs. ${uPri} pcs in the prior 2 weeks.`;
    }
    if (val >= 5 && abs >= 5) {
      return lang === "ceb"
        ? `Nisaka og +${abs}% kay ${uRec} pcs ang nahalin sa miaging 2 ka semana kumpara sa ${uPri} pcs sa naunang 2 ka semana.`
        : lang === "tl"
          ? `Tumaas ng +${abs}% dahil ${uRec} pcs ang nabenta sa nakaraang 2 linggo kumpara sa ${uPri} pcs sa naunang 2 linggo.`
          : `Grew +${abs}% because ${uRec} pcs sold in the last 2 weeks vs. ${uPri} pcs in the prior 2 weeks.`;
    }
    return lang === "ceb"
      ? `Halos pareho ra ang halin (${uRec} pcs vs. ${uPri} pcs sa miaging 2 ka semana).`
      : lang === "tl"
        ? `Matatag ang benta (${uRec} pcs vs. ${uPri} pcs sa nakaraang 2 linggo).`
        : `Steady sales (${uRec} pcs vs. ${uPri} pcs in the prior 2 weeks).`;
  }

  if (val <= -5 && abs >= 5) {
    return lang === "ceb" ? `Niubos og ${abs}% ang halin sa miaging 2 ka semana kumpara sa naunang 2 ka semana.` : lang === "tl" ? `Bumaba ng ${abs}% ang benta kumpara sa nakaraang 2 linggo.` : `Sales dropped ${abs}% in the last 2 weeks compared to the previous 2 weeks.`;
  }
  if (val >= 5 && abs >= 5) {
    return lang === "ceb" ? `Nisaka og +${abs}% ang halin sa miaging 2 ka semana kumpara sa naunang 2 ka semana.` : lang === "tl" ? `Tumaas ng +${abs}% ang benta kumpara sa nakaraang 2 linggo.` : `Sales went up +${abs}% in the last 2 weeks compared to the previous 2 weeks.`;
  }
  return lang === "ceb" ? "Pareho ra ang dagan sa halin sa miaging 2 ka semana." : lang === "tl" ? "Matatag ang benta sa nakaraang 2 linggo." : "Sales stayed almost the same over the last 2 weeks.";
}
window.trendReasonText = trendReasonText;

function trendBadgeHtml(pct, isNewSales = false, ctx = null) {
  const val = Number(pct || 0);
  const abs = Math.round(Math.abs(val));
  const _tl = typeof window.t === "function" ? window.t : ((k, v) => `${k} ${v?.n ?? ""}%`);
  const tip = trendReasonText(pct, isNewSales, ctx);
  if (isNewSales && val > 0) {
    return `<span class="trend-up" title="${escapeHtml(tip)}">&#9733; ${escapeHtml(_tl("new_sales"))}</span>`;
  }
  if (val <= -5 && abs >= 5) {
    return `<span class="trend-down" title="${escapeHtml(tip)}">&#9660; ${escapeHtml(_tl("trend_down", { n: abs }))}</span>`;
  }
  if (val >= 5 && abs >= 5) {
    return `<span class="trend-up" title="${escapeHtml(tip)}">&#9650; ${escapeHtml(_tl("trend_up", { n: abs }))}</span>`;
  }
  return `<span class="trend-flat" title="${escapeHtml(tip)}">${escapeHtml(_tl("trend_steady"))}</span>`;
}

function buildFsnLegendHtml(fsn) {
  if (!fsn) return "";
  const lang = typeof window.storeLang === "function" ? window.storeLang() : "en";
  const counts = fsn.counts || {};
  const med = Math.round(Number(fsn.store_median_daily || 0));
  const desc = {
    en: {
      title: `How Fast Your Items Sell (Last 30 Days · Store average: ~${med} sold/day)`,
      fast: "Sells fast or sells out in 10 days or less — keep these well stocked.",
      normal: "Steady daily demand — reorder normally when stock gets low.",
      slow: "Sells slowly (takes over 30 days to clear) — avoid over-ordering and try combos.",
      non_moving: "Zero sales in the past 30 days — consider discounting or bundling with best-sellers.",
      badges: [`Fast: ${counts.fast || 0}`, `Normal: ${counts.normal || 0}`, `Slow: ${counts.slow || 0}`, `No Sales: ${counts.non_moving || 0}`],
    },
    tl: {
      title: `Bilis ng Benta ng Paninda (Nakaraang 30 Araw · Average: ~${med} pcs/araw)`,
      fast: "Mabilis mabenta o mauubos sa 10 araw o mas maaga — laging siguraduhing may stock.",
      normal: "Tuloy-tuloy ang benta araw-araw — mag-restock lang kapag paubos na.",
      slow: "Mabagal mabenta (lampas 30 araw bago maubos) — huwag damihan ang order at subukang i-combo.",
      non_moving: "Walang benta sa nakaraang 30 araw — magbigay ng ligtas na discount o ipares sa mabilis mabenta.",
      badges: [`Mabilis: ${counts.fast || 0}`, `Normal: ${counts.normal || 0}`, `Mabagal: ${counts.slow || 0}`, `Walang Benta: ${counts.non_moving || 0}`],
    },
    ceb: {
      title: `Paspas sa Halin sa Paninda (Miaging 30 ka Adlaw · Kasagaran: ~${med} pcs/adlaw)`,
      fast: "Kusog mahalin o mahurot sulod sa 10 ka adlaw o ubos pa — unaha pirmi sa restock.",
      normal: "Padayon nga nahalin kada adlaw — i-restock lang kung hapit na mahurot.",
      slow: "Hinay mahalin (sobra 30 ka adlaw magpundo) — ayaw palabig order ug sulayi ang combo.",
      non_moving: "Walay halin sa miaging 30 ka adlaw — i-discount og gamay o ipares sa kusog mahalin.",
      badges: [`Kusog: ${counts.fast || 0}`, `Normal: ${counts.normal || 0}`, `Hinay: ${counts.slow || 0}`, `Walay Halin: ${counts.non_moving || 0}`],
    },
  }[lang] || {};
  const params = fsn.parameters || [];
  const rows = params
    .map((p) =>
      `<div style="margin-bottom:4px">${fsnBadgeHtml(p.key, p.tier)} <span>${escapeHtml(desc[p.key] || p.meaning)}</span>${infoTipHtml(p.rule || "")}</div>`
    )
    .join("");
  const formulaNote = infoTipHtml(
    `FSN Classification (30-day rolling window, store median ~${med}/day): Fast (STR >= 50% or DOH <= 10d or >= 1.25x median); Normal (STR 20-49%, DOH 11-30d); Slow (STR < 20% or DOH > 30d); Non-Moving (0 sold in 30d).`
  );
  return (
    `<div class="fsn-legend-box">` +
      `<div class="d-flex justify-content-between align-items-center flex-wrap gap-2 mb-2">` +
        `<strong>${escapeHtml(desc.title || "")} ${formulaNote}</strong>` +
        `<div class="d-flex gap-1 flex-wrap">` +
          `<span class="badge-x bg-fsn-fast">${escapeHtml(desc.badges[0])}</span>` +
          `<span class="badge-x bg-fsn-normal">${escapeHtml(desc.badges[1])}</span>` +
          `<span class="badge-x bg-fsn-slow">${escapeHtml(desc.badges[2])}</span>` +
          `<span class="badge-x bg-fsn-non_moving">${escapeHtml(desc.badges[3])}</span>` +
        `</div>` +
      `</div>` +
      rows +
    `</div>`
  );
}

function buildRecoveryHtml(recovery) {
  if (!recovery) return "";
  const lang = typeof window.storeLang === "function" ? window.storeLang() : "en";
  const trend = recovery.store_trend || {};
  const isDecline = trend.status === "declining";
  const _tl = typeof window.t === "function" ? window.t : ((k) => k);
  const bundles = recovery.combo_bundles || [];
  const promos = recovery.clearance_promos || [];
  const declining = recovery.declining_items || [];
  const tied = Number(recovery.tied_up_capital || 0);
  const prog = recovery.recovery_progress || {};
  const recCash = Number(prog.recovered_cash || 0);
  const progPct = Math.max(0, Math.min(100, Math.round(Number(prog.progress_pct || 0))));
  const pctAbs = Math.round(Math.abs(Number(trend.rev_change_pct || 0)));

  const storeTrendTip = trendReasonText(trend.rev_change_pct, false, {
    recentRev: trend.recent_rev,
    priorRev: trend.prior_rev,
    mode: "store",
  });
  const statusHtml = isDecline && pctAbs >= 5
    ? `<span class="badge-x bg-critical" title="${escapeHtml(storeTrendTip)}">${lang === "ceb" ? `Niubos ${pctAbs}% vs. Miaging Semana` : lang === "tl" ? `Bumaba ${pctAbs}% vs. Nakaraang Linggo` : `Sales Dropped ${pctAbs}% vs. Last Week`}</span>`
    : trend.status === "growing" && pctAbs >= 5
      ? `<span class="badge-x bg-low" title="${escapeHtml(storeTrendTip)}">${lang === "ceb" ? `Nisaka +${pctAbs}% vs. Miaging Semana` : lang === "tl" ? `Tumaas +${pctAbs}% vs. Nakaraang Linggo` : `Sales Up +${pctAbs}% vs. Last Week`}</span>`
      : `<span class="badge-x bg-info-x" title="${escapeHtml(storeTrendTip)}">${lang === "ceb" ? "Pareho ra ang Halin Matag Semana" : lang === "tl" ? "Matatag ang Benta Linggo-linggo" : "Steady Weekly Sales"}</span>`;

  const localizeReason = (d) => {
    const rk = d.reason_key;
    if (rk === "expired") return lang === "ceb" ? "Expired na" : lang === "tl" ? "Expired na" : "Expired";
    if (rk === "expiring_in") {
      const days = Math.max(1, Math.round(Number(d.days_until_expiry || 1)));
      return lang === "ceb" ? `Ma-expire sa ${days}d` : lang === "tl" ? `Mag-expire sa ${days}d` : `Expiring in ${days}d`;
    }
    if (rk === "non_moving") return lang === "ceb" ? "Walay halin (30d)" : lang === "tl" ? "Walang benta (30d)" : "No sales in 30d";
    if (rk === "slow") return lang === "ceb" ? "Hinay mahalin" : lang === "tl" ? "Mabagal mabenta" : "Slow-Moving";
    if (rk === "overstocked") {
      const st = Math.round(Number(d.stock || 0));
      return lang === "ceb" ? `Sobra ang stock · ${st} pcs` : lang === "tl" ? `Labis na stock · ${st} pcs` : `Overstocked · ${st} pcs`;
    }
    return d.reason_tag || d.fsn_label || "";
  };

  const bundleList = bundles.length
    ? bundles.map((b) => {
        const isAct = Boolean(b.active_promo_id);
        const btnHtml = isAct
          ? `<button type="button" class="rec-btn is-active" data-promo-end="${escapeHtml(b.active_promo_id)}">${escapeHtml(_tl("combo_active_end"))}</button>`
          : `<button type="button" class="rec-btn" data-combo-activate data-slow-id="${escapeHtml(b.slow_id)}" data-anchor-id="${escapeHtml(b.anchor_id)}" data-promo-price="${Number(b.bundle_price).toFixed(0)}">${escapeHtml(_tl("combo_activate_btn"))}</button>`;
        const copyHtml = lang === "ceb"
          ? `<div>Ipares ang <strong>${escapeHtml(b.slow_product)}</strong> + <strong>${escapeHtml(b.anchor_product)}</strong> &rarr; <strong>${peso(b.bundle_price)}</strong> <span style="color:var(--muted)">(daginot ${peso(b.savings)}, ginansya ${peso(b.bundle_profit)})</span></div>`
          : lang === "tl"
            ? `<div>Ipares ang <strong>${escapeHtml(b.slow_product)}</strong> + <strong>${escapeHtml(b.anchor_product)}</strong> &rarr; <strong>${peso(b.bundle_price)}</strong> <span style="color:var(--muted)">(tipid ${peso(b.savings)}, kita ${peso(b.bundle_profit)})</span></div>`
            : `<div>Pair <strong>${escapeHtml(b.slow_product)}</strong> + <strong>${escapeHtml(b.anchor_product)}</strong> &rarr; <strong>${peso(b.bundle_price)}</strong> <span style="color:var(--muted)">(save ${peso(b.savings)}, earn ${peso(b.bundle_profit)})</span></div>`;
        return `<li class="rec-item-row">${copyHtml}${btnHtml}</li>`;
      }).join("")
    : `<li>${lang === "ceb" ? "Walay combo nga kinahanglan karon — maayo ang dagan sa mga paninda." : lang === "tl" ? "Hindi kailangan ng combo ngayon — maayos ang benta ng mga paninda." : "No combo bundles needed right now — your products are selling steadily."}</li>`;

  const promoList = promos.length
    ? promos.map((pr) => {
        const isAct = Boolean(pr.active_promo_id);
        const btnHtml = isAct
          ? `<button type="button" class="rec-btn is-active" data-promo-end="${escapeHtml(pr.active_promo_id)}">${escapeHtml(_tl("promo_active_end"))}</button>`
          : `<button type="button" class="rec-btn" data-disc-activate data-prod-id="${escapeHtml(pr.product_id)}" data-promo-price="${Number(pr.promo_price).toFixed(0)}">${escapeHtml(_tl("promo_apply_btn"))}</button>`;
        const copyHtml = lang === "ceb"
          ? `<div><strong>${escapeHtml(pr.name)}</strong>: ${peso(pr.current_price)} &rarr; <strong>${peso(pr.promo_price)}</strong> <span style="color:#15803d">(-${pr.discount_pct}%, +${peso(pr.profit_per_unit)}/pc)</span></div>`
          : lang === "tl"
            ? `<div><strong>${escapeHtml(pr.name)}</strong>: ${peso(pr.current_price)} &rarr; <strong>${peso(pr.promo_price)}</strong> <span style="color:#15803d">(-${pr.discount_pct}%, +${peso(pr.profit_per_unit)}/pc)</span></div>`
            : `<div><strong>${escapeHtml(pr.name)}</strong>: ${peso(pr.current_price)} &rarr; <strong>${peso(pr.promo_price)}</strong> <span style="color:#15803d">(-${pr.discount_pct}%, still +${peso(pr.profit_per_unit)}/pc)</span></div>`;
        return `<li class="rec-item-row">${copyHtml}${btnHtml}</li>`;
      }).join("")
    : `<li>${lang === "ceb" ? "Walay produkto nga kinahanglan i-discount karon." : lang === "tl" ? "Walang kailangang i-discount na paninda ngayon." : "No discount promos needed right now."}</li>`;

  const declineList = declining.length
    ? declining.slice(0, 4).map((d) => {
        const rText = localizeReason(d);
        const hasDrop = Number(d.trend_pct || 0) <= -10 && !d.is_new_sales;
        const dropPart = hasDrop
          ? ` ${trendBadgeHtml(d.trend_pct, false, { recentUnits: d.recent_14d, priorUnits: d.prior_14d, mode: "product" })}` +
            ` <span style="font-size:11.5px;color:#b91c1c">(${Math.round(Number(d.recent_14d || 0))} vs ${Math.round(Number(d.prior_14d || 0))} pcs)</span>`
          : "";
        return `<li><strong>${escapeHtml(d.name)}</strong> · <span class="badge-x bg-medium">${escapeHtml(rText)}</span>${dropPart}</li>`;
      }).join("")
    : `<li>${lang === "ceb" ? "Walay produktong sobra o hapit ma-expire karon." : lang === "tl" ? "Walang produktong labis o malapit ma-expire ngayon." : "No overstocked, slow, or expiring items to clear right now."}</li>`;

  const hdrSub = lang === "ceb"
    ? `Mga pamaagi aron makabawi ang hinay nga halin — <strong>${peso(tied)}</strong> ang puhunan nga natanggong sa hinay nga stocks.`
    : lang === "tl"
      ? `Mga paraan para makabawi sa mabagal na benta — <strong>${peso(tied)}</strong> ang puhunang naka-tengga sa mabagal na stock.`
      : `Practical tips to turn slow or expiring stock back into cash — <strong>${peso(tied)}</strong> currently tied up on shelves.`;

  const moveFirstMode = recovery.warning_mode === "items_to_move_first";
  const b1 = moveFirstMode
    ? (lang === "ceb" ? "Mga Unahon og Baligya" : lang === "tl" ? "Mga Unahing Ibenta" : "Items to Move First")
    : (lang === "ceb" ? "Mga Produkto nga Niubos" : lang === "tl" ? "Mga Produktong Bumababa" : "Items Slowing Down");
  const b1Tip = lang === "ceb"
    ? "Tip: Ayaw una pag-order og dugang niini; gamita ang promo o combo sa tuo."
    : lang === "tl"
      ? "Tip: Huwag munang bumili nito; i-apply ang promo o combo sa kanan."
      : "Tip: Pause buying these first, and activate a promo or combo on the right to turn stock into cash.";

  const isFastOver = recovery.combo_mode === "fast_plus_overstocked_expiring" || recovery.combo_mode === "move_overstocked_expiring";
  const b2 = isFastOver
    ? (lang === "ceb" ? "Sugyot nga Combo Promos (Kusog + Sobra / Hapit Ma-expire)" : lang === "tl" ? "Mungkahing Combo Promos (Mabilis + Labis / Malapit Ma-expire)" : "Suggested Combo Promos (Fast + Overstocked / Expiring)")
    : (lang === "ceb" ? "Sugyot nga Combo Promos (Kusog + Hinay)" : lang === "tl" ? "Mungkahing Combo Promos (Mabilis + Mabagal)" : "Suggested Combo Promos (Fast + Slow)");
  const b3 = lang === "ceb" ? "Luwas nga Discount Ideas (May Ginansya)" : lang === "tl" ? "Ligtas na Discount Ideas (May Kita Pa Rin)" : "Safe Discount Ideas (Still Profitable)";

  const progLabel = lang === "ceb"
    ? `Nabawi na <strong>${peso(recCash)}</strong> sa <strong>${peso(tied)}</strong> nga natanggong nga puhunan (${progPct}%) — andam na ipalit sa kusog mahalin`
    : lang === "tl"
      ? `Nabawi na ang <strong>${peso(recCash)}</strong> sa <strong>${peso(tied)}</strong> naka-tenggang puhunan (${progPct}%) — handa nang ipambili ng mabilis mabenta`
      : `Recovered <strong>${peso(recCash)}</strong> of <strong>${peso(tied)}</strong> tied-up cash (${progPct}%) — ready to reinvest in top restock items`;

  return (
    `<div class="d-flex justify-content-between align-items-center flex-wrap gap-2">` +
      `<div style="font-size:13px;color:#334155">${hdrSub}</div>` +
      statusHtml +
    `</div>` +
    `<div class="rec-progress-wrap">` +
      `<div class="rec-progress-head">` +
        `<span><i class="bi bi-cash-coin" style="color:#16a34a"></i> ${progLabel}</span>` +
        `<span style="font-weight:700">${Math.round(Number(prog.promo_units_sold || 0))} ${lang === "ceb" ? "promo sold" : lang === "tl" ? "promo nabenta" : "promo sold"} · ${Math.round(Number(prog.active_promos || 0))} active</span>` +
      `</div>` +
      `<div class="rec-progress-bar"><div class="rec-progress-fill" style="width:${progPct}%"></div></div>` +
    `</div>` +
    `<div class="recovery-grid">` +
      `<div class="recovery-box${isDecline || declining.length ? " is-alert" : ""}">` +
        `<h3><i class="bi bi-box-arrow-up-right"></i> ${escapeHtml(b1)}</h3>` +
        `<ul class="recovery-list">${declineList}</ul>` +
        `<div style="font-size:12px;color:#475569;margin-top:6px">${escapeHtml(b1Tip)}</div>` +
      `</div>` +
      `<div class="recovery-box">` +
        `<h3><i class="bi bi-box2-heart" style="color:var(--accent)"></i> ${escapeHtml(b2)}</h3>` +
        `<ul class="recovery-list" style="padding-left:0;list-style:none">${bundleList}</ul>` +
      `</div>` +
      `<div class="recovery-box">` +
        `<h3><i class="bi bi-tag" style="color:#0369a1"></i> ${escapeHtml(b3)}</h3>` +
        `<ul class="recovery-list" style="padding-left:0;list-style:none">${promoList}</ul>` +
      `</div>` +
    `</div>`
  );
}

function bindRecoveryActions(containerEl, onChanged) {
  if (!containerEl || containerEl.dataset.recBound) return;
  containerEl.dataset.recBound = "1";
  containerEl.addEventListener("click", async (e) => {
    const discBtn = e.target.closest("[data-disc-activate]");
    const comboBtn = e.target.closest("[data-combo-activate]");
    const endBtn = e.target.closest("[data-promo-end]");
    const btn = discBtn || comboBtn || endBtn;
    if (!btn) return;

    btn.disabled = true;
    try {
      if (discBtn) {
        await api("/api/promotions", {
          method: "POST",
          body: {
            promo_type: "discount",
            primary_product_id: discBtn.dataset.prodId,
            promo_price: Number(discBtn.dataset.promoPrice),
          },
        });
        toast("7-day promo activated! Check Record Sales to sell at promo price.", "success");
      } else if (comboBtn) {
        await api("/api/promotions", {
          method: "POST",
          body: {
            promo_type: "combo",
            primary_product_id: comboBtn.dataset.slowId,
            secondary_product_id: comboBtn.dataset.anchorId,
            promo_price: Number(comboBtn.dataset.promoPrice),
          },
        });
        toast("Combo promo activated! Now available as a one-tap card in Record Sales.", "success");
      } else if (endBtn) {
        await api(`/api/promotions/${encodeURIComponent(endBtn.dataset.promoEnd)}/end`, { method: "POST" });
        toast("Promotion ended — regular price restored.", "success");
      }
      if (typeof onChanged === "function") await onChanged();
    } catch (err) {
      toast(err.message);
      btn.disabled = false;
    }
  });
}

/* Download rows as an Excel-friendly UTF-8 CSV file with spreadsheet formula protection. */
function downloadCsv(filename, headers, rows) {
  const safeCell = (val) => {
    if (val === null || val === undefined) return '""';
    let s = String(val);
    if (typeof val === "string" && /^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s.trim())) {
      s = "'" + s;
    }
    return `"${s.replace(/"/g, '""')}"`;
  };
  const lines = [
    headers.map(safeCell).join(","),
    ...rows.map((r) => r.map(safeCell).join(",")),
  ];
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* Render a clean bond-paper print/PDF report (with optional chart image) and open the print dialog. */
function printReport({ title, subtitle = "", columns = [], rows = [], summary = [], chartImage = "", chartTitle = "" }) {
  let root = document.getElementById("ssPrintRoot");
  if (!root) {
    root = document.createElement("div");
    root.id = "ssPrintRoot";
    root.setAttribute("aria-hidden", "true");
    document.body.appendChild(root);
  }

  const store = Store.get() || {};
  const storeName = store.name || "My Sari-Sari Store";
  const ownerLine = store.owner_name ? `Owner: ${store.owner_name}` : "";
  const printedAt = phNowPretty();

  const summaryHtml = summary.length
    ? `<div class="ss-print-summary">${summary
        .map(
          (item) => `
          <div class="ss-print-stat">
            <div class="ss-print-stat-lbl">${escapeHtml(item.label)}</div>
            <div class="ss-print-stat-val">${escapeHtml(item.value)}</div>
          </div>`
        )
        .join("")}</div>`
    : "";

  const safeImg = /^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(String(chartImage || ""))
    ? `<div class="ss-print-chart">${chartTitle ? `<div class="ss-print-chart-title">${escapeHtml(chartTitle)}</div>` : ""}<img src="${chartImage}" alt="Report chart" /></div>`
    : "";

  const alignClass = (col) =>
    col.align === "end" ? "text-end num" : col.align === "center" ? "text-center" : "";

  const headHtml = columns
    .map((c) => `<th class="${alignClass(c)}">${escapeHtml(c.label)}</th>`)
    .join("");

  const bodyHtml = rows
    .map(
      (r) =>
        `<tr>${columns
          .map((c, idx) => `<td class="${alignClass(c)}">${escapeHtml(r[idx] ?? "")}</td>`)
          .join("")}</tr>`
    )
    .join("");

  root.innerHTML = `
    <table class="ss-print-page">
      <thead class="ss-print-margin"><tr><td></td></tr></thead>
      <tbody class="ss-print-body"><tr><td>
        <div class="ss-print-sheet">
          <header class="ss-print-head">
            <div class="ss-print-brand">
              <img src="img/SariSense-Circle.png" alt="SariSense" />
              <div>
                <div class="ss-print-store">${escapeHtml(storeName)}</div>
                ${ownerLine ? `<div class="ss-print-owner">${escapeHtml(ownerLine)}</div>` : ""}
              </div>
            </div>
            <div class="ss-print-meta">
              <div class="ss-print-title">${escapeHtml(title)}</div>
              ${subtitle ? `<div class="ss-print-sub">${escapeHtml(subtitle)}</div>` : ""}
              <div class="ss-print-time">Generated: ${escapeHtml(printedAt)}</div>
            </div>
          </header>
          ${summaryHtml}
          ${safeImg}
          <table class="ss-print-table">
            <thead><tr>${headHtml}</tr></thead>
            <tbody>${bodyHtml}</tbody>
          </table>
        </div>
      </td></tr></tbody>
      <tfoot class="ss-print-margin"><tr><td></td></tr></tfoot>
    </table>`;

  const prevTitle = document.title;
  document.title = `${title} - ${storeName}`;
  const cleanup = () => {
    document.title = prevTitle;
    root.innerHTML = "";
  };
  window.addEventListener("afterprint", cleanup, { once: true });
  window.print();
}

/* Safely render basic AI markdown (bold, italic, bullets, headings, inline code) after escaping HTML. */
function formatChatMarkdown(text) {
  let html = escapeHtml(text || "");
  html = html.replace(/^[ \t]*#{1,4}[ \t]+(.+)$/gm, "<strong>$1</strong>");
  html = html.replace(/^[ \t]*[*-][ \t]+/gm, "• ");
  html = html.replace(/\*\*\*(.+?)\*\*\*/g, "<strong><em>$1</em></strong>");
  html = html.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
  html = html.replace(/(^|[^\w*])\*([^*\n]+?)\*(?!\*)/g, "$1<em>$2</em>");
  html = html.replace(/`([^`\n]+)`/g, "<code>$1</code>");
  return html;
}

function replayFade(el, cls = "ss-tab-enter") {
  if (!el) return;
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}
window.replayFade = replayFade;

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
  el.className = "ss-toast";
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

function getPaginationPages(totalPages, current) {
  if (totalPages <= 7) {
    return Array.from({ length: totalPages }, (_, i) => i + 1);
  }
  const pages = [1];
  const left = Math.max(2, current - 1);
  const right = Math.min(totalPages - 1, current + 1);
  if (left > 2) pages.push("...");
  for (let p = left; p <= right; p += 1) pages.push(p);
  if (right < totalPages - 1) pages.push("...");
  pages.push(totalPages);
  return pages;
}

/** Render a compact pagination bar and return the clamped page number. */
function renderPagination(pagerEl, totalItems, pageSize, currentPage, onPage) {
  if (!pagerEl) return 1;
  const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
  const page = Math.min(Math.max(1, Number(currentPage || 1)), totalPages);

  if (totalItems <= pageSize) {
    pagerEl.hidden = true;
    pagerEl.innerHTML = "";
    return 1;
  }

  const start = (page - 1) * pageSize + 1;
  const end = Math.min(totalItems, page * pageSize);
  const pageButtons = getPaginationPages(totalPages, page)
    .map((item) =>
      item === "..."
        ? `<span class="ss-pager-dots" aria-hidden="true">&hellip;</span>`
        : `<button type="button" class="ss-pager-btn${item === page ? " active" : ""}" data-page="${item}" aria-label="Page ${item}"${item === page ? ' aria-current="page"' : ""}>${item}</button>`
    )
    .join("");

  pagerEl.hidden = false;
  pagerEl.innerHTML =
    `<span class="ss-pager-info">Showing ${start}&ndash;${end} of ${totalItems}</span>` +
    `<div class="ss-pager-btns">` +
      `<button type="button" class="ss-pager-btn" data-page="${page - 1}" ${page <= 1 ? "disabled" : ""} aria-label="Previous page">&lsaquo; Prev</button>` +
      pageButtons +
      `<button type="button" class="ss-pager-btn" data-page="${page + 1}" ${page >= totalPages ? "disabled" : ""} aria-label="Next page">Next &rsaquo;</button>` +
    `</div>`;

  pagerEl.onclick = (e) => {
    const btn = e.target.closest("button[data-page]");
    if (!btn || btn.disabled) return;
    const next = Number(btn.dataset.page);
    if (Number.isFinite(next) && next !== page) onPage(next);
  };
  return page;
}

/** Paginate every .table-x table at `pageSize` rows per page and keep [data-auto-scroll] for lists. */
function initTableAutoScroll(maxRows = 10) {
  document.querySelectorAll("table.table-x").forEach((table) => {
    const tbody = table.tBodies[0];
    const wrap = table.closest(".table-responsive");
    if (!tbody || !wrap || wrap.dataset.ssPaginated) return;
    wrap.dataset.ssPaginated = "1";

    const pager = document.createElement("div");
    pager.className = "ss-pager";
    pager.hidden = true;
    wrap.after(pager);

    let page = 1;
    let lastCount = -1;

    const render = () => {
      if (wrap.style.display === "none" || wrap.hidden) {
        pager.hidden = true;
        return;
      }
      const rows = Array.from(tbody.rows).filter((r) => !r.querySelector(".empty"));
      if (lastCount !== -1 && rows.length !== lastCount) {
        page = 1;
      }
      lastCount = rows.length;

      wrap.style.maxHeight = "";
      wrap.style.removeProperty("--scroll-max");
      wrap.classList.remove("is-scrollable");

      if (!rows.length) {
        pager.hidden = true;
        pager.innerHTML = "";
        return;
      }

      page = renderPagination(pager, rows.length, maxRows, page, (next) => {
        page = next;
        render();
      });

      const startIdx = (page - 1) * maxRows;
      const endIdx = startIdx + maxRows;
      rows.forEach((row, idx) => {
        row.hidden = idx < startIdx || idx >= endIdx;
      });
    };

    // Reset to page 1 when the user triggers filters or searches in the same card.
    const card = wrap.closest(".card-x");
    if (card) {
      const onControlChange = (e) => {
        if (wrap.contains(e.target) || pager.contains(e.target)) return;
        if (e.target.closest(".seg-btn, select, input[type='search'], input[type='date'], #applyRangeBtn")) {
          page = 1;
        }
      };
      card.addEventListener("click", onControlChange);
      card.addEventListener("input", onControlChange);
      card.addEventListener("change", onControlChange);
    }

    new MutationObserver(render).observe(tbody, { childList: true });
    new MutationObserver(render).observe(wrap, { attributes: true, attributeFilter: ["style", "hidden"] });
    render();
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

const APP_CREDITS = {
  name: "SariSense",
  subtitle: "AI-Powered Demand Forecasting and Smart Restocking Web Platform for Sari-Sari Stores",
  developers: [
    { name: "Greg Anderson M. Batestel", email: "greganderson.batestel@ctu.edu.ph" },
    { name: "Blands Germin R. Obeso", email: "blandsgermin.obeso@ctu.edu.ph" },
  ],
  institution: "Cebu Technological University — CCICT",
  address: "M J Cuenco Avenue, Cebu City, Philippines",
  copyright: "© 2026 SariSense. All rights reserved.",
};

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

function renderAvatarEl(el, store, overrideUrl = undefined) {
  const url = overrideUrl !== undefined ? overrideUrl : store?.avatar_url;
  if (url) {
    el.innerHTML = `<img src="${escapeHtml(url)}" alt="" />`;
  } else {
    el.textContent = initialsFor(store);
  }
}

function compressAvatar(file) {
  return new Promise((resolve, reject) => {
    if (!file || !file.type.startsWith("image/")) {
      reject(new Error("Please choose a PNG, JPG, or WebP image."));
      return;
    }
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Could not read that image."));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("Invalid image file."));
      img.onload = () => {
        const size = 128;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        let dataUrl = canvas.toDataURL("image/webp", 0.85);
        if (!dataUrl.startsWith("data:image/webp")) {
          dataUrl = canvas.toDataURL("image/jpeg", 0.82);
        }
        resolve(dataUrl);
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function closePopovers() {
  document.querySelectorAll(".pop-panel.open").forEach((el) => el.classList.remove("open"));
  const sidebar = document.querySelector(".sidebar");
  sidebar?.classList.remove("is-locked");
  if (sidebar && !sidebar.classList.contains("is-open")) {
    document.getElementById("mobileBackdrop")?.classList.remove("open");
  }
}

function positionPopover(pop, anchor) {
  const rect = anchor.getBoundingClientRect();
  const margin = 10;
  pop.style.left = "14px";
  pop.style.right = "";
  pop.style.top = "";
  pop.style.bottom = `${Math.max(12, window.innerHeight - rect.top + margin)}px`;
}

function ensurePopovers() {
  if (document.getElementById("ssAccountPop")) return;

  const acc = document.createElement("div");
  acc.id = "ssAccountPop";
  acc.className = "pop-panel";
  acc.setAttribute("role", "dialog");
  acc.setAttribute("aria-label", "Account menu");
  acc.innerHTML =
    `<div class="acc-head">` +
      `<div class="d-flex align-items-center gap-2 min-w-0">` +
        `<div class="profile-avatar sm" data-profile-avatar></div>` +
        `<span class="acc-email" data-store-email>—</span>` +
      `</div>` +
      `<button type="button" class="acc-close" data-pop-close aria-label="Close">&times;</button>` +
    `</div>` +
    `<div class="acc-store-card">` +
      `<div class="profile-avatar lg" data-profile-avatar></div>` +
      `<div class="min-w-0">` +
        `<div class="acc-store-title" data-store-name>My Store</div>` +
        `<div class="acc-store-sub" data-profile-sub>English</div>` +
      `</div>` +
    `</div>` +
    `<button type="button" class="pop-item" data-open-settings="photo"><i class="bi bi-camera"></i><span>Change profile photo</span></button>` +
    `<button type="button" class="pop-item" data-open-settings="profile"><i class="bi bi-person-gear"></i><span>Manage store profile</span></button>` +
    `<div class="pop-divider"></div>` +
    `<button type="button" class="pop-item danger" data-logout><i class="bi bi-box-arrow-right"></i><span>Sign out</span></button>`;

  const set = document.createElement("div");
  set.id = "ssSettingsPop";
  set.className = "pop-panel";
  set.setAttribute("role", "menu");
  set.setAttribute("aria-label", "Settings menu");
  set.innerHTML =
    `<div class="pop-sec-label">Account</div>` +
    `<button type="button" class="pop-item" data-open-settings="profile"><i class="bi bi-shop"></i><span>Store profile</span><i class="bi bi-chevron-right pop-hint"></i></button>` +
    `<button type="button" class="pop-item" data-open-settings="password"><i class="bi bi-shield-lock"></i><span>Change password</span><i class="bi bi-chevron-right pop-hint"></i></button>` +
    `<div class="pop-sec-label">Preferences</div>` +
    `<button type="button" class="pop-item" data-open-settings="photo"><i class="bi bi-person-bounding-box"></i><span>Profile photo</span><i class="bi bi-chevron-right pop-hint"></i></button>` +
    `<button type="button" class="pop-item" data-open-settings="profile"><i class="bi bi-translate"></i><span>Store language</span><span class="pop-hint" data-store-lang>EN</span></button>` +
    `<div class="pop-sec-label">Shortcuts</div>` +
    `<a class="pop-item" href="assistant.html"><i class="bi bi-stars"></i><span>AI Chat history</span><i class="bi bi-chevron-right pop-hint"></i></a>` +
    `<a class="pop-item" href="inventory.html"><i class="bi bi-box-seam"></i><span>Manage inventory</span><i class="bi bi-chevron-right pop-hint"></i></a>` +
    `<div class="pop-divider"></div>` +
    `<button type="button" class="pop-item" data-open-settings="about"><i class="bi bi-info-circle"></i><span>About SariSense</span><i class="bi bi-chevron-right pop-hint"></i></button>`;

  document.body.append(acc, set);

  [acc, set].forEach((pop) => {
    pop.addEventListener("click", (e) => e.stopPropagation());
  });
  acc.querySelector("[data-pop-close]").addEventListener("click", closePopovers);
  document.addEventListener("click", closePopovers);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") closePopovers();
  });
}

function togglePopover(popId, anchor) {
  ensurePopovers();
  const pop = document.getElementById(popId);
  const willOpen = !pop.classList.contains("open");
  closePopovers();
  if (!willOpen) return;
  document.querySelector(".sidebar")?.classList.add("is-locked");
  positionPopover(pop, anchor);
  pop.classList.add("open");
  syncStoreInBackground();
}

let _storeSynced = false;
async function syncStoreInBackground() {
  if (_storeSynced) return;
  const store = Store.get() || {};
  if (store.email !== undefined && store.avatar_url !== undefined && store.owner_last_name !== undefined) {
    _storeSynced = true;
    return;
  }
  try {
    const res = await api("/api/me");
    if (res.store) {
      _storeSynced = true;
      Store.set(res.store);
      refreshProfileChrome();
    }
  } catch { /* ignore background sync failure */ }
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
        `<h5 id="ssModalTitle"><i class="bi bi-gear me-2" style="color:var(--accent)"></i>Settings</h5>` +
        `<button type="button" class="ss-close" id="ssCloseBtn" aria-label="Close">&times;</button>` +
      `</div>` +
      `<div class="ss-body">` +
        `<div class="auth-tabs mb-3">` +
          `<div class="auth-tab active" data-ss-tab="profile">Store profile</div>` +
          `<div class="auth-tab" data-ss-tab="photo">Photo</div>` +
          `<div class="auth-tab" data-ss-tab="password">Password</div>` +
          `<div class="auth-tab" data-ss-tab="about">About</div>` +
        `</div>` +
        `<form id="ssProfileForm">` +
          `<div class="mb-3">` +
            `<label class="label-x" for="ssStoreName">Store name</label>` +
            `<input class="input-x" id="ssStoreName" required minlength="2" />` +
          `</div>` +
          `<div class="row g-2 mb-3">` +
            `<div class="col-sm-6">` +
              `<label class="label-x" for="ssLastName">Last name</label>` +
              `<input class="input-x" id="ssLastName" placeholder="Dela Cruz" />` +
            `</div>` +
            `<div class="col-sm-6">` +
              `<label class="label-x" for="ssFirstName">First name</label>` +
              `<input class="input-x" id="ssFirstName" placeholder="Juan" />` +
            `</div>` +
            `<div class="col-12">` +
              `<label class="label-x" for="ssMiddleName">Middle name <span style="color:#98a2b3;font-weight:400">(optional)</span></label>` +
              `<input class="input-x" id="ssMiddleName" placeholder="Optional" />` +
            `</div>` +
          `</div>` +
          `<div class="mb-3">` +
            `<label class="label-x" for="ssLanguage">Store language</label>` +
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
        `<div id="ssPhotoPane" style="display:none">` +
          `<div class="ss-photo-row mb-3">` +
            `<div class="profile-avatar xl" id="ssPhotoPreview"></div>` +
            `<div class="flex-grow-1">` +
              `<div style="font-weight:700;font-size:14px">Store / Owner Photo</div>` +
              `<div style="font-size:12px;color:var(--muted);margin-bottom:10px">PNG, JPG, or WebP · automatically resized</div>` +
              `<div class="d-flex gap-2 flex-wrap">` +
                `<label class="btn-x btn-accent-x btn-sm-x" for="ssAvatarInput" style="margin:0;cursor:pointer">Choose photo</label>` +
                `<input type="file" id="ssAvatarInput" accept="image/png,image/jpeg,image/webp" hidden />` +
                `<button type="button" class="btn-x btn-ghost-x btn-sm-x" id="ssRemovePhotoBtn">Remove</button>` +
              `</div>` +
            `</div>` +
          `</div>` +
          `<div class="d-flex justify-content-end gap-2">` +
            `<button type="button" class="btn-x btn-ghost-x" data-ss-close>Cancel</button>` +
            `<button type="button" class="btn-x btn-primary-x" id="ssSavePhotoBtn">Save photo</button>` +
          `</div>` +
        `</div>` +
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
        `<div id="ssAboutPane" style="display:none">` +
          `<div class="ss-about-card mb-2">` +
            `<div style="font-weight:800;font-size:15px;color:var(--navy)">${escapeHtml(APP_CREDITS.name)}</div>` +
            `<div style="font-size:12.5px;color:var(--muted);margin-top:2px">${escapeHtml(APP_CREDITS.subtitle)}</div>` +
          `</div>` +
          `<div class="ss-about-card mb-2">` +
            `<div class="ss-about-label">Developers</div>` +
            APP_CREDITS.developers
              .map(
                (d) =>
                  `<div class="mb-1"><strong>${escapeHtml(d.name)}</strong><br />` +
                  `<a href="mailto:${escapeHtml(d.email)}" style="font-size:12.5px">${escapeHtml(d.email)}</a></div>`
              )
              .join("") +
          `</div>` +
          `<div class="ss-about-card mb-3">` +
            `<div class="ss-about-label">Institution &amp; Location</div>` +
            `<div style="font-weight:600;color:var(--ink)">${escapeHtml(APP_CREDITS.institution)}</div>` +
            `<div style="font-size:12.5px;color:var(--muted)">${escapeHtml(APP_CREDITS.address)}</div>` +
            `<div style="font-size:12px;color:var(--muted);margin-top:8px">${escapeHtml(APP_CREDITS.copyright)}</div>` +
          `</div>` +
          `<div class="d-flex justify-content-end">` +
            `<button type="button" class="btn-x btn-primary-x btn-sm-x" data-ss-close>Close</button>` +
          `</div>` +
        `</div>` +
      `</div>` +
    `</div>`;
  document.body.appendChild(modal);

  let pendingAvatar = undefined;
  const close = () => modal.classList.remove("open");
  modal.querySelector("#ssCloseBtn").addEventListener("click", close);
  modal.querySelectorAll("[data-ss-close]").forEach((b) => b.addEventListener("click", close));
  modal.addEventListener("click", (e) => { if (e.target === modal) close(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && modal.classList.contains("open")) close();
  });

  const tabs = modal.querySelectorAll("[data-ss-tab]");
  const panes = {
    profile: modal.querySelector("#ssProfileForm"),
    photo: modal.querySelector("#ssPhotoPane"),
    password: modal.querySelector("#ssPasswordForm"),
    about: modal.querySelector("#ssAboutPane"),
  };
  modal._switchTab = (target) => {
    tabs.forEach((t) => t.classList.toggle("active", t.dataset.ssTab === target));
    Object.entries(panes).forEach(([k, el]) => {
      el.style.display = k === target ? "block" : "none";
    });
    if (target === "photo") {
      pendingAvatar = undefined;
      renderAvatarEl(modal.querySelector("#ssPhotoPreview"), Store.get() || {});
    }
  };
  tabs.forEach((tab) => {
    tab.addEventListener("click", () => modal._switchTab(tab.dataset.ssTab));
  });

  modal.querySelector("#ssAvatarInput").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      pendingAvatar = await compressAvatar(file);
      renderAvatarEl(modal.querySelector("#ssPhotoPreview"), Store.get() || {}, pendingAvatar);
    } catch (err) {
      toast(err.message);
    } finally {
      e.target.value = "";
    }
  });

  modal.querySelector("#ssRemovePhotoBtn").addEventListener("click", () => {
    pendingAvatar = "";
    renderAvatarEl(modal.querySelector("#ssPhotoPreview"), Store.get() || {}, "");
  });

  modal.querySelector("#ssSavePhotoBtn").addEventListener("click", async () => {
    if (pendingAvatar === undefined) {
      close();
      return;
    }
    const btn = modal.querySelector("#ssSavePhotoBtn");
    btn.disabled = true;
    try {
      const res = await api("/api/me", { method: "PATCH", body: { avatar_url: pendingAvatar } });
      if (res.store) {
        Store.set(res.store);
        refreshProfileChrome();
      }
      toast(pendingAvatar ? "Profile photo updated." : "Profile photo removed.", "success");
      close();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  panes.profile.addEventListener("submit", async (e) => {
    e.preventDefault();
    const last = modal.querySelector("#ssLastName").value.trim();
    const first = modal.querySelector("#ssFirstName").value.trim();
    const middle = modal.querySelector("#ssMiddleName").value.trim();
    if ((last && !first) || (first && !last)) {
      toast("Please provide both last name and first name.");
      return;
    }
    const payload = {
      name: modal.querySelector("#ssStoreName").value.trim(),
      language: modal.querySelector("#ssLanguage").value,
    };
    const existing = Store.get() || {};
    if (last || first || middle || existing.owner_last_name || existing.owner_first_name) {
      payload.owner_last_name = last;
      payload.owner_first_name = first;
      payload.owner_middle_name = middle;
    }
    const btn = modal.querySelector("#ssProfileBtn");
    btn.disabled = true;
    const prevLang = (existing.language || "en").toLowerCase();
    try {
      const res = await api("/api/me", {
        method: "PATCH",
        body: payload,
      });
      if (res.store) {
        Store.set(res.store);
        refreshProfileChrome();
      }
      toast("Store settings saved.", "success");
      close();
      if (res.store && (res.store.language || "en").toLowerCase() !== prevLang) {
        setTimeout(() => location.reload(), 250);
      }
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  panes.password.addEventListener("submit", async (e) => {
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
      const res = await api("/api/auth/password", {
        method: "POST",
        body: { current_password, new_password },
      });
      if (res.token) Token.set(res.token);
      panes.password.reset();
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
  closePopovers();
  if (window.innerWidth < 992) {
    document.querySelector(".sidebar")?.classList.remove("is-open");
    document.getElementById("mobileBackdrop")?.classList.remove("open");
  }
  const modal = ensureSettingsModal();
  function fillProfileFields(store) {
    modal.querySelector("#ssStoreName").value = store.name || "";
    modal.querySelector("#ssLastName").value = store.owner_last_name || "";
    modal.querySelector("#ssFirstName").value = store.owner_first_name || "";
    modal.querySelector("#ssMiddleName").value = store.owner_middle_name || "";
    modal.querySelector("#ssLanguage").value = store.language || "en";
  }

  fillProfileFields(Store.get() || {});
  modal._switchTab(tabName);
  modal.classList.add("open");

  await syncStoreInBackground();
  const fresh = Store.get() || {};
  fillProfileFields(fresh);
  if (tabName === "photo") renderAvatarEl(modal.querySelector("#ssPhotoPreview"), fresh);
}

function refreshProfileChrome() {
  const store = Store.get() || {};
  document.querySelectorAll("[data-store-name]").forEach((el) => {
    el.textContent = store.name || "My Store";
  });
  document.querySelectorAll("[data-profile-avatar]").forEach((el) => {
    renderAvatarEl(el, store);
  });
  document.querySelectorAll("[data-profile-sub]").forEach((el) => {
    el.textContent = profileSubtext(store);
  });
  document.querySelectorAll("[data-store-email]").forEach((el) => {
    el.textContent = store.email || store.owner_name || store.name || "Store account";
  });
  document.querySelectorAll("[data-store-lang]").forEach((el) => {
    el.textContent = LANG_LABELS[store.language] || "English";
  });
  const activeLang = (store.language || "en").toLowerCase();
  document.querySelectorAll(".ss-lang-pill[data-lang]").forEach((btn) => {
    const isAct = btn.dataset.lang === activeLang;
    btn.classList.toggle("active", isAct);
    btn.setAttribute("aria-pressed", String(isAct));
  });
}

function mountLangSwitcher(main) {
  if (!main || main.querySelector(".ss-lang-switch")) return;
  const head = main.querySelector(".page-head");
  if (!head) return;

  const box = document.createElement("div");
  box.className = "ss-lang-switch";
  box.setAttribute("role", "group");
  box.setAttribute("aria-label", "Store language");
  box.innerHTML =
    `<button type="button" class="ss-lang-pill" data-lang="en" title="Simple English">EN</button>` +
    `<button type="button" class="ss-lang-pill" data-lang="tl" title="Tagalog">TL</button>` +
    `<button type="button" class="ss-lang-pill" data-lang="ceb" title="Cebuano / Bisaya">CEB</button>`;

  const children = Array.from(head.children);
  const existingAction = children.length > 1 ? children[children.length - 1] : null;
  if (existingAction && existingAction.classList.contains("d-flex")) {
    existingAction.prepend(box);
  } else if (existingAction && existingAction.tagName !== "DIV") {
    const wrap = document.createElement("div");
    wrap.className = "d-flex align-items-center gap-2 flex-wrap";
    head.replaceChild(wrap, existingAction);
    wrap.appendChild(box);
    wrap.appendChild(existingAction);
  } else {
    head.appendChild(box);
  }

  box.addEventListener("click", (e) => {
    const btn = e.target.closest(".ss-lang-pill[data-lang]");
    if (!btn) return;
    const nextLang = btn.dataset.lang;
    const cur = Store.get() || {};
    if ((cur.language || "en").toLowerCase() === nextLang) return;
    Store.set({ ...cur, language: nextLang });
    refreshProfileChrome();
    if (typeof window.applyI18n === "function") window.applyI18n();
    window.dispatchEvent(new CustomEvent("sarisen:langchange", { detail: { language: nextLang } }));
    api("/api/me", { method: "PATCH", body: { language: nextLang } })
      .then((res) => {
        if (res && res.store) {
          Store.set(res.store);
          refreshProfileChrome();
        }
      })
      .catch(() => {});
  });
}

const ALERT_BADGE_KEY = "sarisen_alert_badge";
const ALERT_BADGE_TTL = 60 * 1000;

function renderAlertBadge(count) {
  const n = Math.max(0, Number(count || 0));
  const text = n > 99 ? "99+" : String(n);
  document.querySelectorAll("[data-nav-alert-badge]").forEach((el) => {
    el.textContent = text;
    el.classList.toggle("show", n > 0);
  });
  document.querySelectorAll("[data-burger-dot]").forEach((el) => {
    el.classList.toggle("show", n > 0);
  });
}

function setAlertBadgeCount(count) {
  const n = Math.max(0, Number(count || 0));
  try {
    sessionStorage.setItem(ALERT_BADGE_KEY, JSON.stringify({ n, t: Date.now() }));
  } catch { /* ignore storage quota */ }
  renderAlertBadge(n);
}

async function syncAlertBadge() {
  let cached = null;
  try {
    cached = JSON.parse(sessionStorage.getItem(ALERT_BADGE_KEY) || "null");
  } catch { cached = null; }

  if (cached && typeof cached.n === "number") {
    renderAlertBadge(cached.n);
    if ((Date.now() - cached.t) < ALERT_BADGE_TTL) return;
  }

  // Dashboard and Alerts pages fetch fresh unverified counts via their own endpoints.
  const page = location.pathname.split("/").pop();
  if (page === "dashboard.html" || page === "alerts.html") return;

  try {
    const res = await api("/api/alerts/count");
    setAlertBadgeCount(res.unverified_count || 0);
  } catch { /* ignore background badge check failure */ }
}

/** Paint the unified floating sidebar, mobile burger topbar, popovers, and auto-scroll. */
function paintChrome() {
  const store = Store.get() || {};
  ensurePopovers();

  const sidebar = document.querySelector(".sidebar");
  const isMobile = () => window.innerWidth < 992;

  let backdrop = document.getElementById("mobileBackdrop");
  if (!backdrop) {
    backdrop = document.createElement("div");
    backdrop.id = "mobileBackdrop";
    backdrop.className = "mobile-backdrop";
    document.body.appendChild(backdrop);
  }

  const setMobileDrawer = (open) => {
    if (!sidebar) return;
    sidebar.classList.toggle("is-open", open);
    backdrop.classList.toggle("open", open);
    const burger = document.getElementById("mobileBurgerBtn");
    if (burger) burger.setAttribute("aria-expanded", String(open));
    if (!open) closePopovers();
  };

  const main = document.querySelector("main.main");
  if (main && !main.querySelector(".mobile-topbar")) {
    const bar = document.createElement("div");
    bar.className = "mobile-topbar";
    bar.innerHTML =
      `<button type="button" class="burger-btn" id="mobileBurgerBtn" aria-label="Open menu" aria-expanded="false">` +
        `<i class="bi bi-list"></i>` +
        `<span class="burger-dot" data-burger-dot></span>` +
      `</button>` +
      `<div class="mobile-store-title" data-store-name>${escapeHtml(store.name || "My Store")}</div>`;
    main.prepend(bar);

    bar.querySelector("#mobileBurgerBtn").addEventListener("click", (e) => {
      e.stopPropagation();
      setMobileDrawer(!sidebar?.classList.contains("is-open"));
    });
  }

  let backTopBtn = document.getElementById("backToTopBtn");
  if (main && !backTopBtn) {
    const lang = typeof window.storeLang === "function" ? window.storeLang() : "en";
    const topLabel = lang === "ceb"
      ? "Balik sa ibabaw"
      : lang === "tl"
        ? "Bumalik sa itaas"
        : "Back to top";
    backTopBtn = document.createElement("button");
    backTopBtn.type = "button";
    backTopBtn.id = "backToTopBtn";
    backTopBtn.className = "back-to-top-btn";
    backTopBtn.setAttribute("aria-label", topLabel);
    backTopBtn.title = topLabel;
    backTopBtn.innerHTML = `<i class="bi bi-arrow-up"></i>`;
    document.body.appendChild(backTopBtn);
    backTopBtn.addEventListener("click", () => {
      window.scrollTo({ top: 0, behavior: "smooth" });
    });
  }

  if (main && !window.__sarisenScrollUiBound) {
    window.__sarisenScrollUiBound = true;
    const syncScrollUi = () => {
      const y = window.scrollY || document.documentElement.scrollTop || 0;
      const topbar = document.querySelector(".mobile-topbar");
      if (topbar) topbar.classList.toggle("is-scrolled", y > 8);
      const topBtn = document.getElementById("backToTopBtn");
      if (topBtn) topBtn.classList.toggle("show", y > 280);
    };
    window.addEventListener("scroll", syncScrollUi, { passive: true });
    syncScrollUi();
  }

  if (main && !main.querySelector(".app-footer")) {
    const devNames = APP_CREDITS.developers.map((d) => escapeHtml(d.name)).join(" &amp; ");
    const footer = document.createElement("footer");
    footer.className = "app-footer";
    footer.innerHTML =
      `<span>${escapeHtml(APP_CREDITS.copyright)} · Developed by ${devNames} · ${escapeHtml(APP_CREDITS.institution)}</span>` +
      `<button type="button" class="app-footer-link" data-open-settings="about">About &amp; Contact</button>`;
    main.appendChild(footer);
  }

  if (sidebar && !sidebar.dataset.railInit) {
    sidebar.dataset.railInit = "1";
    const HOVER_KEY = "sarisen_sidebar_hover";

    const brandText = sidebar.querySelector(".brand > div:not(.brand-mark)");
    if (brandText) brandText.classList.add("brand-text");

    sidebar.querySelectorAll(".nav-link-side").forEach((link) => {
      if (!link.querySelector(".nav-label")) {
        const labelText = link.textContent.trim();
        const textNode = Array.from(link.childNodes).find((n) => n.nodeType === 3 && n.textContent.trim());
        if (textNode) {
          const span = document.createElement("span");
          span.className = "nav-label";
          span.textContent = labelText;
          link.replaceChild(span, textNode);
        }
        if (labelText && !link.title) link.title = labelText;
      }
      if (link.getAttribute("href") === "alerts.html" && !link.querySelector("[data-nav-alert-badge]")) {
        const badge = document.createElement("span");
        badge.className = "nav-badge";
        badge.setAttribute("data-nav-alert-badge", "");
        badge.setAttribute("aria-label", "Unverified alerts");
        link.appendChild(badge);
      }
      link.addEventListener("click", () => {
        if (isMobile()) {
          setMobileDrawer(false);
        } else if (sidebar.classList.contains("is-open")) {
          sessionStorage.setItem(HOVER_KEY, "1");
        }
      });
    });

    // Preserve expanded state seamlessly across desktop navigations while cursor remains inside.
    if (!isMobile() && sessionStorage.getItem(HOVER_KEY) === "1") {
      sidebar.classList.add("no-anim", "is-open");
      void sidebar.offsetWidth;
      requestAnimationFrame(() => sidebar.classList.remove("no-anim"));

      const onDocMove = (e) => {
        if (!sidebar.contains(e.target) && !sidebar.classList.contains("is-locked")) {
          sidebar.classList.remove("is-open");
          sessionStorage.removeItem(HOVER_KEY);
        }
        document.removeEventListener("mousemove", onDocMove);
      };
      document.addEventListener("mousemove", onDocMove, { once: true });
    }

    let closeTimer = null;
    sidebar.addEventListener("mouseover", (e) => {
      if (isMobile()) return;
      if (closeTimer) {
        clearTimeout(closeTimer);
        closeTimer = null;
      }
      if (e.target.closest(".brand, .nav-link-side, .sidebar-foot")) {
        sidebar.classList.add("is-open");
        sessionStorage.setItem(HOVER_KEY, "1");
      }
    });
    sidebar.addEventListener("mouseleave", () => {
      if (isMobile()) return;
      if (closeTimer) clearTimeout(closeTimer);
      closeTimer = setTimeout(() => {
        sidebar.classList.remove("is-open");
        sessionStorage.removeItem(HOVER_KEY);
      }, 90);
    });

    backdrop.addEventListener("click", () => setMobileDrawer(false));
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && isMobile() && sidebar.classList.contains("is-open")) {
        setMobileDrawer(false);
      }
    });
  }

  const foot = document.querySelector(".sidebar-foot");
  if (foot && !foot.querySelector(".profile-card")) {
    foot.innerHTML =
      `<div class="profile-card">` +
        `<button type="button" class="profile-trigger" id="profileAccBtn" title="Account & Sign out">` +
          `<div class="profile-avatar" data-profile-avatar></div>` +
          `<div class="profile-info">` +
            `<div class="profile-name" data-store-name>${escapeHtml(store.name || "My Store")}</div>` +
            `<div class="profile-sub" data-profile-sub>${escapeHtml(profileSubtext(store))}</div>` +
          `</div>` +
        `</button>` +
        `<button type="button" class="profile-gear" id="profileGearBtn" title="Settings" aria-label="Settings">` +
          `<i class="bi bi-gear"></i>` +
        `</button>` +
      `</div>`;

    const accBtn = foot.querySelector("#profileAccBtn");
    const gearBtn = foot.querySelector("#profileGearBtn");
    accBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePopover("ssAccountPop", accBtn);
    });
    gearBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      togglePopover("ssSettingsPop", gearBtn);
    });
  }

  refreshProfileChrome();
  mountLangSwitcher(main);
  if (typeof window.applyI18n === "function") window.applyI18n();
  syncStoreInBackground();
  syncAlertBadge();

  document.querySelectorAll("[data-open-settings]").forEach((el) => {
    el.addEventListener("click", () => openSettingsModal(el.dataset.openSettings || "profile"));
  });
  document.querySelectorAll("[data-logout]").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.preventDefault();
      logout();
    });
  });
  initTableAutoScroll(10);
}
