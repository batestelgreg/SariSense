/* Alerts page script for anomaly detection results. */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);

  async function load() {
    $("alertList").innerHTML = `<div class="empty">Running anomaly detection…</div>`;
    try {
      const res = await api("/api/alerts");
      setAlertBadgeCount(res.unverified_count ?? (res.alerts || []).filter((a) => !a.is_verified).length);
      render(res.alerts || []);
    } catch (e) {
      $("alertList").innerHTML = `<div class="empty">${escapeHtml(e.message)}</div>`;
    }
  }

  function render(alerts) {
    const list = $("alertList");
    if (!alerts.length) {
      list.innerHTML = `<div class="empty">No anomalies detected. Your sales look normal.</div>`;
      return;
    }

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
              ${a.is_verified ? ' · <span class="badge-x bg-low">verified</span>' : ""}
              ${a.product_id ? ' · <span style="color:var(--accent);font-weight:600">View on chart &rarr;</span>' : ""}
            </div>
          </div>
          ${
            a.is_verified
              ? ""
              : `<button class="btn-x btn-ghost-x btn-sm-x" data-verify="${a.id}">Mark reviewed</button>`
          }
        </div>`
      )
      .join("");
  }

  $("alertList").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-verify]");
    if (btn) {
      e.stopPropagation();
      btn.disabled = true;
      try {
        const res = await api(`/api/alerts/${btn.dataset.verify}/verify`, { method: "POST" });
        setAlertBadgeCount(res.unverified_count ?? 0);
        const meta = btn.closest(".alert-item").querySelector(".alert-meta");
        const hint = meta.querySelector("span[style]");
        if (hint) {
          hint.insertAdjacentHTML("beforebegin", '<span class="badge-x bg-low">verified</span> · ');
        } else {
          meta.innerHTML += ' · <span class="badge-x bg-low">verified</span>';
        }
        btn.remove();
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
  load();
})();
