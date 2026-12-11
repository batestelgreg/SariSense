/* Alerts page script for anomaly detection results. */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  let lastAlerts = [];
  let lastClosedPeriods = [];

  async function load() {
    $("alertList").innerHTML = `<div class="empty">${escapeHtml(t("loading"))}</div>`;
    try {
      const res = await api("/api/alerts");
      const unverified = res.unverified_count ?? (res.alerts || []).filter((a) => !a.is_verified).length;
      setAlertBadgeCount(unverified);
      lastAlerts = res.alerts || [];
      lastClosedPeriods = res.closed_periods || [];
      updateMarkAllBtn(unverified);
      const hintWrap = $("alHintWrap");
      if (hintWrap && !hintWrap.querySelector(".ss-info-tip")) {
        hintWrap.innerHTML = `${escapeHtml(t("al_hint"))}${infoTipHtml("Isolation Forest anomaly detector checks the last 30 days for sudden drops or spikes (>= 3 units and >= 50% vs normal). Store-wide 0-sale days are grouped above.")}`;
      }
      renderClosedPeriods(lastClosedPeriods);
      render(lastAlerts);
    } catch (e) {
      $("alertList").innerHTML = `<div class="empty">${escapeHtml(e.message)}</div>`;
    }
  }

  function updateMarkAllBtn(unverified) {
    const btn = $("markAllBtn");
    if (btn) btn.style.display = unverified > 0 ? "inline-flex" : "none";
  }

  function renderClosedPeriods(periods) {
    const box = $("closedPeriodsBox");
    if (!box) return;
    if (!periods || !periods.length) {
      box.style.display = "none";
      box.innerHTML = "";
      return;
    }
    const lang = storeLang();
    const title = t("al_closed_title");
    const cards = periods
      .map((cp) => {
        const rangeText = cp.start_date === cp.end_date
          ? prettyDateFull(cp.start_date)
          : `${prettyDateFull(cp.start_date)} – ${prettyDateFull(cp.end_date)} (${fmtDaysWhole(cp.days)})`;
        const msg = lang === "ceb"
          ? `Walay na-record nga halin niining adlawa (${rangeText}) — sirado ba ang tindahan?`
          : lang === "tl"
            ? `Walang naitalang benta noong ${rangeText} — sarado ba ang tindahan?`
            : cp.message;
        return (
          `<div class="chart-note-strip mb-2" style="background:#f0f9ff;border-left-color:#0284c7;color:#0c4a6e">` +
            `<i class="bi bi-calendar2-minus"></i>` +
            `<span><strong>${escapeHtml(title)}:</strong> ${escapeHtml(msg)}</span>` +
          `</div>`
        );
      })
      .join("");
    box.style.display = "block";
    box.innerHTML = cards;
  }

  function render(alerts) {
    const list = $("alertList");
    const lang = storeLang();
    if (!alerts.length) {
      list.innerHTML = `<div class="empty">${
        lang === "ceb"
          ? "Walay nakitang talagsaong halin. Normal ra ang dagan sa imong tindahan."
          : lang === "tl"
            ? "Walang nakitang kakaibang benta. Normal ang takbo ng tindahan."
            : "No anomalies detected. Your sales look normal."
      }</div>`;
      return;
    }

    const markLabel = lang === "ceb" ? "Nasusi na" : lang === "tl" ? "Nasuri na" : "Mark reviewed";
    const viewLabel = lang === "ceb" ? "Tan-awa sa chart &rarr;" : lang === "tl" ? "Tingnan sa chart &rarr;" : "View on chart &rarr;";
    const verLabel = lang === "ceb" ? "nasusi" : lang === "tl" ? "nasuri" : "reviewed";

    list.innerHTML = alerts
      .map(
        (a) => `
        <div class="alert-item sev-${escapeHtml(a.severity || "medium")}${a.product_id ? " alert-link" : ""}"
             ${a.product_id ? `data-pid="${escapeHtml(a.product_id)}" data-date="${escapeHtml(a.alert_date)}" data-msg="${escapeHtml(a.message)}" data-sev="${escapeHtml(a.severity)}" title="Click to highlight on forecast chart"` : ""}>
          <div class="alert-icon">${a.severity === "high" ? "🔴" : "🟠"}</div>
          <div class="flex-grow-1">
            <div class="alert-title">${escapeHtml(a.message)}</div>
            <div class="alert-meta">
              ${escapeHtml(a.product_name || "")} · ${prettyDateFull(a.alert_date)}
              ${a.is_verified ? ` · <span class="badge-x bg-low">${escapeHtml(verLabel)}</span>` : ""}
              ${a.product_id ? ` · <span style="color:var(--accent);font-weight:600">${viewLabel}</span>` : ""}
            </div>
          </div>
          ${
            a.is_verified
              ? ""
              : `<button class="btn-x btn-ghost-x btn-sm-x" data-verify="${a.id}">${escapeHtml(markLabel)}</button>`
          }
        </div>`
      )
      .join("");
  }

  $("markAllBtn")?.addEventListener("click", async () => {
    const btn = $("markAllBtn");
    btn.disabled = true;
    try {
      await api("/api/alerts/verify-all", { method: "POST" });
      setAlertBadgeCount(0);
      lastAlerts = lastAlerts.map((a) => ({ ...a, is_verified: true }));
      updateMarkAllBtn(0);
      render(lastAlerts);
      toast(storeLang() === "ceb" ? "Nasusi na tanan nga alerto." : storeLang() === "tl" ? "Minarkahan na lahat ng alerto." : "All alerts marked as reviewed.", "success");
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  $("alertList").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-verify]");
    if (btn) {
      e.stopPropagation();
      btn.disabled = true;
      try {
        const res = await api(`/api/alerts/${btn.dataset.verify}/verify`, { method: "POST" });
        const unverified = res.unverified_count ?? 0;
        setAlertBadgeCount(unverified);
        updateMarkAllBtn(unverified);
        const aid = Number(btn.dataset.verify);
        lastAlerts = lastAlerts.map((a) => (Number(a.id) === aid ? { ...a, is_verified: true } : a));
        render(lastAlerts);
      } catch (err) {
        toast(err.message);
        btn.disabled = false;
      }
      return;
    }

    const card = e.target.closest(".alert-item[data-pid]");
    if (!card) return;
    const qs = new URLSearchParams({
      product: card.dataset.pid,
      days: "7",
      anomaly: card.dataset.date,
      msg: card.dataset.msg || "",
      sev: card.dataset.sev || "high",
    });
    location.href = `forecast.html?${qs.toString()}`;
  });

  $("refreshBtn").addEventListener("click", load);
  window.addEventListener("sarisen:langchange", () => {
    renderClosedPeriods(lastClosedPeriods);
    render(lastAlerts);
  });
  load();
})();
