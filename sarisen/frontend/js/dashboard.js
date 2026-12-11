/* Dashboard page script for KPIs, trend chart, restock list, and quick assistant. */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  const restockCache = new Map();
  let trendChart = null;
  let horizon = 7;
  let restockSeq = 0;

  function paintHorizonButtons() {
    document.querySelectorAll("[data-horizon]").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.horizon) === horizon);
    });
  }

  /* Load dashboard and restock data. */
  async function load(force = false) {
    if (force) restockCache.clear();
    paintHorizonButtons();
    const seq = ++restockSeq;
    try {
      const [dash, restock] = await Promise.all([
        api("/api/dashboard"),
        restockCache.has(horizon)
          ? Promise.resolve(restockCache.get(horizon))
          : api(`/api/restock?days=${horizon}`),
      ]);
      restockCache.set(horizon, restock);
      if (seq !== restockSeq) return;
      renderKpis(dash, restock.summary);
      renderTrend(dash.trend, dash.trend_state);
      renderTop(dash.top_products);
      renderLowStock(dash.low_stock);
      renderRecentAlerts(dash.recent_alerts);
      renderRestock(restock);
      renderModel(dash.model);
      if ($("dashRecoveryBody")) {
        $("dashRecoveryBody").innerHTML = buildRecoveryHtml(dash.recovery);
      }
      const alertCount = dash.unverified_alerts || 0;
      $("alertBadge").textContent = `${alertCount} ${alertCount === 1 ? "alert" : "alerts"}`;
      $("alertBadge").style.display = alertCount ? "inline-block" : "none";
      setAlertBadgeCount(alertCount);
    } catch (e) {
      toast(e.message);
    }
  }

  async function loadRestock() {
    if (restockCache.has(horizon)) {
      const cached = restockCache.get(horizon);
      renderRestock(cached);
      renderRestockKpi(cached.summary);
      return;
    }
    const seq = ++restockSeq;
    try {
      const restock = await api(`/api/restock?days=${horizon}`);
      restockCache.set(horizon, restock);
      if (seq !== restockSeq) return;
      renderRestock(restock);
      renderRestockKpi(restock.summary);
    } catch (e) {
      if (seq === restockSeq) toast(e.message);
    }
  }

  /* Render KPI summary cards. */
  function renderRestockKpi(summary) {
    $("kpiCapital").textContent = pesoShort(summary.total_capital);
    $("kpiCapitalFoot").textContent =
      `${summary.critical_count} critical · ${summary.high_count} high`;
  }

  function renderKpis(d, restockSummary) {
    $("kpiRevenue").textContent = peso(d.today.revenue);
    $("kpiRevenueFoot").textContent = `${d.today.transactions} transaction(s) today`;

    $("kpiUnits").textContent = d.today.units;
    $("kpiUnitsFoot").textContent = "items sold today";

    $("kpiWeek").textContent = pesoShort(d.week.revenue);
    $("kpiWeekFoot").textContent = `${d.week.units} items in the last 7 days`;

    renderRestockKpi(restockSummary || d.restock);
  }

  /* Render the 14-day sales trend chart with Red decline vs Teal/Green growth clarity. */
  function renderTrend(trend, trendState) {
    const ctx = $("trendChart");
    if (!ctx) return;
    const labels = trend.map((t) => prettyDate(t.date));
    const units = trend.map((t) => t.units);
    const revenue = trend.map((t) => t.revenue);

    const status = trendState?.status || "stable";
    const pct = Number(trendState?.rev_change_pct || 0);
    const isDecline = status === "declining";
    const isGrowth = status === "growing";
    const primaryColor = isDecline ? "#dc2626" : "#0e9f9f";
    const primaryFill = isDecline ? "rgba(220,38,38,.14)" : "rgba(14,159,159,.12)";

    const badge = $("trendBadge");
    if (badge) {
      badge.style.display = "inline-block";
      badge.className = `badge-x ms-auto ${isDecline ? "bg-critical" : isGrowth ? "bg-low" : "bg-info-x"}`;
      badge.textContent = isDecline
        ? `Sales Dropped ${Math.abs(pct).toFixed(0)}% vs. Last Week`
        : isGrowth
          ? `Sales Up +${pct.toFixed(0)}% vs. Last Week`
          : `Steady Sales vs. Last Week`;
    }

    const noteEl = $("trendNote");
    if (noteEl) {
      noteEl.style.display = "flex";
      noteEl.className = `chart-note-strip${isDecline ? " is-decline" : isGrowth ? " is-growth" : ""}`;
      noteEl.innerHTML = isDecline
        ? `<i class="bi bi-exclamation-circle-fill"></i><span><strong>Red warning: Sales dropped ${Math.abs(pct).toFixed(0)}% compared to the week before.</strong> Solid line = items sold; dashed line = cash sales (₱). Check the <em>Recovery Plan</em> below for combo promo ideas.</span>`
        : isGrowth
          ? `<i class="bi bi-graph-up-arrow"></i><span><strong>Good news: Sales went up +${pct.toFixed(0)}% vs. last week!</strong> Solid teal line = items sold each day; dashed navy line = cash sales (₱).</span>`
          : `<i class="bi bi-info-circle"></i><span><strong>Easy Guide:</strong> Solid line shows how many items sold each day; dashed line shows total cash sales (₱). If the line turns red, check the Recovery Plan below.</span>`;
    }

    if (trendChart) trendChart.destroy();

    trendChart = new Chart(ctx, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: "Items Sold (Units)",
            data: units,
            borderColor: primaryColor,
            backgroundColor: primaryFill,
            fill: true,
            tension: 0.35,
            borderWidth: 2.5,
            pointRadius: 3.5,
            pointBackgroundColor: primaryColor,
            yAxisID: "y",
          },
          {
            label: "Cash Sales (₱)",
            data: revenue,
            borderColor: "#1F3864",
            backgroundColor: "transparent",
            borderDash: [5, 4],
            tension: 0.35,
            borderWidth: 2,
            pointRadius: 0,
            yAxisID: "y1",
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        layout: { padding: { top: 4, right: 2, bottom: 0, left: 0 } },
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { position: "bottom", labels: { boxWidth: 12, padding: 12, font: { size: 12 } } },
          tooltip: {
            callbacks: {
              label: (c) =>
                c.datasetIndex === 1
                  ? `Cash Sales: ${peso(c.parsed.y)}`
                  : `Items Sold: ${c.parsed.y} pcs`,
            },
          },
        },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 11 } } },
          y: {
            beginAtZero: true,
            grid: { color: "#eef1f7" },
            ticks: { font: { size: 11 } },
            title: { display: true, text: "Items Sold (pcs)", font: { size: 11 } },
          },
          y1: {
            position: "right",
            beginAtZero: true,
            grid: { display: false },
            ticks: { font: { size: 11 }, callback: (v) => "₱" + v },
            title: { display: true, text: "Cash Sales (₱)", font: { size: 11 } },
          },
        },
      },
    });
  }

  /* Render top-selling products table. */
  function renderTop(products) {
    const body = $("topBody");
    if (!products || !products.length) {
      body.innerHTML = `<tr><td colspan="3"><div class="empty">No sales recorded yet.</div></td></tr>`;
      return;
    }
    body.innerHTML = products
      .map(
        (p, i) => `
        <tr class="row-link" data-forecast-id="${escapeHtml(p.id)}" title="View demand forecast chart">
          <td><span class="badge-x bg-info-x">${i + 1}</span></td>
          <td><strong>${escapeHtml(p.name)}</strong></td>
          <td class="num text-end">${p.units}</td>
        </tr>`
      )
      .join("");
  }

  /* Render low-stock products table. */
  function renderLowStock(items) {
    const body = $("lowStockBody");
    if (!body) return;
    if (!items || !items.length) {
      body.innerHTML = `<tr><td colspan="2"><div class="empty">All items have healthy stock.</div></td></tr>`;
      return;
    }
    body.innerHTML = items
      .map(
        (p) => `
        <tr class="row-link" data-forecast-id="${escapeHtml(p.id)}" title="View demand forecast chart">
          <td><strong>${escapeHtml(p.name)}</strong></td>
          <td class="num text-end"><span class="badge-x ${p.stock === 0 ? "bg-critical" : "bg-high"}">${p.stock}</span></td>
        </tr>`
      )
      .join("");
  }

  /* Render recent anomaly alerts list. */
  function renderRecentAlerts(alerts) {
    const body = $("recentAlertsBody");
    if (!body) return;
    if (!alerts || !alerts.length) {
      body.innerHTML = `<div class="empty" style="padding:18px 8px">No anomalies detected.</div>`;
      return;
    }
    body.innerHTML = alerts
      .slice(0, 4)
      .map(
        (a) => `
        <div class="alert-item alert-compact sev-${escapeHtml(a.severity || "medium")} alert-link"
             ${a.product_id ? `data-pid="${escapeHtml(a.product_id)}" data-date="${escapeHtml(a.alert_date)}" data-msg="${escapeHtml(a.message)}" data-sev="${escapeHtml(a.severity || "high")}" title="View anomaly on forecast chart"` : 'data-fallback="alerts" title="Open anomaly alerts"'}>
          <div class="alert-icon">${a.severity === "high" ? "🔴" : "🟠"}</div>
          <div class="flex-grow-1 min-w-0">
            <div class="alert-title">${escapeHtml(a.message)}</div>
            <div class="alert-meta">
              ${escapeHtml(a.product_name || "Product")} · ${prettyDateFull(a.alert_date)}
              ${a.is_verified ? ' · <span class="badge-x bg-low">verified</span>' : ""}
            </div>
          </div>
        </div>`
      )
      .join("");
  }

  /* Render the smart restock priority table. */
  function renderRestock(payload) {
    const body = $("restockBody");
    const items = payload.items || [];

    if (!items.length) {
      body.innerHTML = `<tr><td colspan="7"><div class="empty">Add products and record sales to get recommendations.</div></td></tr>`;
      return;
    }

    body.innerHTML = items
      .map((i) => {
        const days = i.days_until_stockout;
        const daysText = days === null ? "—" : `${days} d`;
        return `
        <tr class="row-link" data-forecast-id="${escapeHtml(i.product_id)}" title="View demand forecast chart">
          <td><strong>${escapeHtml(i.name)}</strong><div class="prod-meta">${escapeHtml(i.category || "")}</div></td>
          <td class="num text-end">${i.stock}</td>
          <td class="num text-end">${i.predicted_demand}</td>
          <td class="num text-end">${daysText}</td>
          <td class="text-center"><span class="badge-x bg-${i.urgency}">${i.urgency}</span></td>
          <td class="num text-end"><strong>${i.suggested_quantity}</strong></td>
          <td class="num text-end">${peso(i.capital_needed)}</td>
        </tr>`;
      })
      .join("");

    $("restockTotal").textContent = peso(payload.summary.total_capital);
  }

  function renderModel(model) {
    const el = $("modelInfo");
    if (!el) return;
    if (!model?.loaded) {
      el.textContent = "Simple average estimate";
      return;
    }
    const acc = Math.max(0, Math.min(99, 100 - Number(model.mape || 0))).toFixed(0);
    el.textContent = `Est. ~${acc}% accuracy`;
    el.title = `Trained model: ${model.model} (MAPE ${model.mape}%)`;
  }

  /* Handle quick AI assistant chat interactions. */
  const chat = $("chatBox");
  const input = $("chatInput");
  const chatSubmitBtn = $("chatForm")?.querySelector("button[type=submit]");
  let quickSessionId = null;
  let isAsking = false;

  function setQuickChatBusy(busy) {
    isAsking = busy;
    if (chatSubmitBtn) chatSubmitBtn.disabled = busy;
    document.querySelectorAll("[data-quick]").forEach((btn) => {
      btn.disabled = busy;
    });
  }

  function bubble(text, who) {
    const el = document.createElement("div");
    el.className = "msg " + who;
    if (who === "bot") {
      el.innerHTML = formatChatMarkdown(text);
    } else {
      el.textContent = text;
    }
    chat.appendChild(el);
    chat.scrollTop = chat.scrollHeight;
    return el;
  }

  async function ask(question) {
    if (isAsking) return;
    bubble(question, "user");
    const typing = bubble("SariSense is thinking…", "bot typing");
    setQuickChatBusy(true);
    try {
      const body = quickSessionId
        ? { question, session_id: quickSessionId }
        : { question, save: true };
      const res = await api("/api/assistant", { method: "POST", body });
      typing.remove();
      bubble(res.answer, "bot");
      if (res.saved === false) {
        toast("Reply shown, but chat history could not be saved.");
      }
      if (res.session_id) {
        quickSessionId = res.session_id;
        const link = $("fullChatLink");
        if (link) link.href = `assistant.html?session=${encodeURIComponent(quickSessionId)}`;
      }
    } catch (e) {
      typing.remove();
      bubble("Sorry, something went wrong: " + e.message, "bot");
    } finally {
      setQuickChatBusy(false);
    }
  }

  $("chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (!q) return;
    input.value = "";
    ask(q);
  });

  document.querySelectorAll("[data-quick]").forEach((btn) => {
    btn.addEventListener("click", () => ask(btn.dataset.quick));
  });

  ["restockBody", "topBody", "lowStockBody"].forEach((id) => {
    $(id)?.addEventListener("click", (e) => {
      const row = e.target.closest("tr[data-forecast-id]");
      if (!row) return;
      location.href = `forecast.html?product=${encodeURIComponent(row.dataset.forecastId)}&days=${encodeURIComponent(horizon)}`;
    });
  });

  $("recentAlertsBody")?.addEventListener("click", (e) => {
    const card = e.target.closest(".alert-item");
    if (!card) return;
    if (card.dataset.pid) {
      const qs = new URLSearchParams({
        product: card.dataset.pid,
        days: String(horizon),
        anomaly: card.dataset.date || "",
        msg: card.dataset.msg || "",
        sev: card.dataset.sev || "high",
      });
      location.href = `forecast.html?${qs.toString()}`;
      return;
    }
    location.href = "alerts.html";
  });

  document.querySelectorAll("[data-horizon]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = Number(btn.dataset.horizon);
      if (next === horizon) return;
      horizon = next;
      paintHorizonButtons();
      loadRestock();
    });
  });

  $("refreshBtn")?.addEventListener("click", () => load(true));

  $("printRestockBtn")?.addEventListener("click", () => {
    const payload = restockCache.get(horizon);
    const items = payload?.items || [];
    if (!items.length) {
      toast("No restock data to print.");
      return;
    }
    const critHigh = items.filter((i) => i.urgency === "critical" || i.urgency === "high").length;
    const toOrder = items.filter((i) => Number(i.suggested_quantity || 0) > 0).length;
    const modelText = $("modelInfo")?.textContent?.trim();
    printReport({
      title: "Smart Restock Priority Report",
      subtitle: `${horizon}-day demand horizon${modelText ? ` · ${modelText}` : ""}`,
      summary: [
        { label: "Products Evaluated", value: String(items.length) },
        { label: "Critical / High", value: String(critHigh) },
        { label: "Items to Order", value: String(toOrder) },
        { label: "Total Capital Needed", value: peso(payload.summary?.total_capital || 0) },
      ],
      columns: [
        { label: "Product" },
        { label: "Category" },
        { label: "Stock", align: "end" },
        { label: "Predicted", align: "end" },
        { label: "Runs Out", align: "end" },
        { label: "Urgency", align: "center" },
        { label: "Order Qty", align: "end" },
        { label: "Capital", align: "end" },
      ],
      rows: items.map((i) => [
        i.name,
        i.category || "General",
        i.stock,
        i.predicted_demand,
        i.days_until_stockout === null ? "—" : `${i.days_until_stockout} d`,
        i.urgency,
        i.suggested_quantity,
        peso(i.capital_needed),
      ]),
    });
  });

  $("exportRestockBtn")?.addEventListener("click", () => {
    const payload = restockCache.get(horizon);
    const items = payload?.items || [];
    if (!items.length) {
      toast("No restock data to export.");
      return;
    }
    const headers = [
      "Product", "Category", "Stock", "Predicted Demand", "Days Until Stockout",
      "Urgency", "Suggested Order", "Capital Needed (PHP)",
    ];
    const rows = items.map((i) => [
      i.name,
      i.category || "General",
      i.stock,
      i.predicted_demand,
      i.days_until_stockout === null ? "N/A" : i.days_until_stockout,
      i.urgency,
      i.suggested_quantity,
      Number(i.capital_needed || 0).toFixed(2),
    ]);
    downloadCsv(`sarisense-restock-${horizon}d-${phIsoToday()}.csv`, headers, rows);
    toast(`Exported ${items.length} product(s) to CSV.`, "success");
  });

  load();
})();
