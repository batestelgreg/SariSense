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
    const reqHorizon = horizon;
    try {
      const [dash, restock] = await Promise.all([
        api("/api/dashboard"),
        restockCache.has(reqHorizon)
          ? Promise.resolve(restockCache.get(reqHorizon))
          : api(`/api/restock?days=${reqHorizon}`),
      ]);
      restockCache.set(Number(restock?.horizon_days || reqHorizon), restock);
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
        bindRecoveryActions($("dashRecoveryBody"), () => load(true));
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
    const reqHorizon = horizon;
    if (restockCache.has(reqHorizon)) {
      const cached = restockCache.get(reqHorizon);
      renderRestock(cached);
      renderRestockKpi(cached.summary);
      return;
    }
    const seq = ++restockSeq;
    try {
      const restock = await api(`/api/restock?days=${reqHorizon}`);
      restockCache.set(Number(restock?.horizon_days || reqHorizon), restock);
      if (seq !== restockSeq) return;
      renderRestock(restock);
      renderRestockKpi(restock.summary);
    } catch (e) {
      if (seq === restockSeq) toast(e.message);
    }
  }

  /* Render KPI summary cards. */
  function renderRestockKpi(summary) {
    const lang = storeLang();
    $("kpiCapital").textContent = pesoShort(summary.total_capital);
    $("kpiCapitalFoot").textContent =
      lang === "ceb"
        ? `${summary.critical_count} kritikal · ${summary.high_count} taas`
        : lang === "tl"
          ? `${summary.critical_count} kritikal · ${summary.high_count} mataas`
          : `${summary.critical_count} critical · ${summary.high_count} high`;
  }

  function renderKpis(d, restockSummary) {
    const lang = storeLang();
    const tx = Math.max(0, Math.round(Number(d.today.transactions || 0)));
    $("kpiRevenue").textContent = peso(d.today.revenue);
    $("kpiRevenueFoot").textContent =
      lang === "ceb"
        ? `${tx} ka halin karon`
        : lang === "tl"
          ? `${tx} transaksyon ngayon`
          : `${tx} ${tx === 1 ? "transaction" : "transactions"} today`;

    $("kpiUnits").textContent = fmtWhole(d.today.units);
    $("kpiUnitsFoot").textContent =
      lang === "ceb"
        ? "buok nahalin karon"
        : lang === "tl"
          ? "piraso nabenta ngayon"
          : `${Math.round(Number(d.today.units || 0)) === 1 ? "item" : "items"} sold today`;

    $("kpiWeek").textContent = pesoShort(d.week.revenue);
    $("kpiWeekFoot").textContent =
      lang === "ceb"
        ? `${fmtUnits(d.week.units)} sa miaging 7 ka adlaw`
        : lang === "tl"
          ? `${fmtUnits(d.week.units)} sa nakaraang 7 araw`
          : `${fmtItems(d.week.units)} in the last 7 days`;

    renderRestockKpi(restockSummary || d.restock);
  }

  /* Render the 14-day sales trend chart with Red decline vs Teal/Green growth clarity. */
  function renderTrend(trend, trendState) {
    const ctx = $("trendChart");
    if (!ctx) return;
    const lang = storeLang();
    const labels = trend.map((t) => prettyDate(t.date));
    const units = trend.map((t) => Math.max(0, Math.round(t.units)));
    const revenue = trend.map((t) => t.revenue);

    const status = trendState?.status || "stable";
    const pct = Number(trendState?.rev_change_pct || 0);
    const absPct = Math.round(Math.abs(pct));
    const isDecline = status === "declining" && pct <= -5 && absPct >= 5;
    const isGrowth = status === "growing" && pct >= 5 && absPct >= 5;
    const primaryColor = isDecline ? "#dc2626" : "#0e9f9f";
    const primaryFill = isDecline ? "rgba(220,38,38,.14)" : "rgba(14,159,159,.12)";
    const recRevTxt = peso(trendState?.recent_rev ?? 0);
    const priRevTxt = peso(trendState?.prior_rev ?? 0);
    const storeTip = trendReasonText(pct, false, {
      recentRev: trendState?.recent_rev ?? 0,
      priorRev: trendState?.prior_rev ?? 0,
      mode: "store",
    });

    const headEl = $("trendHeadline");
    if (headEl) {
      headEl.className = `chart-headline${isDecline ? " is-decline" : isGrowth ? " is-growth" : ""}`;
      headEl.textContent = isDecline
        ? (lang === "ceb"
            ? `Niubos og ${absPct}% ang halin ning semanaha (${recRevTxt} vs. ${priRevTxt} sa miaging semana) — i-combo ang hinay mahalin sa ubos.`
            : lang === "tl"
              ? `Bumaba ng ${absPct}% ang benta ngayong linggo (${recRevTxt} vs. ${priRevTxt} noong nakaraang linggo) — i-combo ang mabagal na stock sa ibaba.`
              : `Sales dipped ${absPct}% this week (${recRevTxt} vs. ${priRevTxt} last week) — bundle slow or expiring stock below.`)
        : isGrowth
          ? (lang === "ceb"
              ? `Nisaka og +${absPct}% ang halin ning semanaha (${recRevTxt} vs. ${priRevTxt} sa miaging semana) — siguroha nga puno ang kusog mahalin.`
              : lang === "tl"
                ? `Tumaas ng +${absPct}% ang benta ngayong linggo (${recRevTxt} vs. ${priRevTxt} noong nakaraang linggo) — siguraduhing may stock ang mabilis mabenta.`
                : `Great job: Sales grew +${absPct}% this week (${recRevTxt} vs. ${priRevTxt} last week) — keep your top daily staples well stocked.`)
          : (lang === "ceb"
              ? "Pareho ra ang halin matag adlaw — i-check lang ang hapit mahurot sa listahan."
              : lang === "tl"
                ? "Matatag ang benta araw-araw — i-check lang ang paubos na stock sa ibaba."
                : "Store sales are steady — check the Smart Restock list below for any items running low.");
    }

    const badge = $("trendBadge");
    if (badge) {
      badge.style.display = "inline-block";
      badge.className = `badge-x ms-auto ${isDecline ? "bg-critical" : isGrowth ? "bg-low" : "bg-info-x"}`;
      badge.title = storeTip;
      badge.textContent = isDecline
        ? (lang === "ceb" ? `Niubos ${absPct}% vs. Miaging Semana` : lang === "tl" ? `Bumaba ${absPct}% vs. Nakaraang Linggo` : `Sales Dropped ${absPct}% vs. Last Week`)
        : isGrowth
          ? (lang === "ceb" ? `Nisaka +${absPct}% vs. Miaging Semana` : lang === "tl" ? `Tumaas +${absPct}% vs. Nakaraang Linggo` : `Sales Up +${absPct}% vs. Last Week`)
          : (lang === "ceb" ? "Pareho ra ang Halin" : lang === "tl" ? "Matatag ang Benta" : "Steady Sales vs. Last Week");
    }

    const noteEl = $("trendNote");
    if (noteEl) {
      noteEl.style.display = "flex";
      noteEl.className = `chart-note-strip${isDecline ? " is-decline" : isGrowth ? " is-growth" : ""}`;
      if (lang === "ceb") {
        noteEl.innerHTML = isDecline
          ? `<i class="bi bi-exclamation-circle-fill"></i><span><strong>Nganong niubos (-${absPct}%):</strong> Mas gamay ang halin karong semana (<strong>${recRevTxt}</strong>) kumpara sa miaging semana (<strong>${priRevTxt}</strong>). Solid line = piraso; putol-putol = peso (₱).</span>`
          : isGrowth
            ? `<i class="bi bi-graph-up-arrow"></i><span><strong>Nganong nisaka (+${absPct}%):</strong> Mas dako ang halin karong semana (<strong>${recRevTxt}</strong>) kumpara sa miaging semana (<strong>${priRevTxt}</strong>). Solid line = piraso; putol-putol = peso (₱).</span>`
            : `<i class="bi bi-info-circle"></i><span><strong>Giya:</strong> Solid line = piraso nga nahalin kada adlaw; putol-putol = halin sa peso (₱).</span>`;
      } else if (lang === "tl") {
        noteEl.innerHTML = isDecline
          ? `<i class="bi bi-exclamation-circle-fill"></i><span><strong>Bakit bumaba (-${absPct}%):</strong> Mas mababa ang benta ngayong linggo (<strong>${recRevTxt}</strong>) kumpara noong nakaraang linggo (<strong>${priRevTxt}</strong>). Solid line = piraso; putol-putol = peso (₱).</span>`
          : isGrowth
            ? `<i class="bi bi-graph-up-arrow"></i><span><strong>Bakit tumaas (+${absPct}%):</strong> Mas malaki ang benta ngayong linggo (<strong>${recRevTxt}</strong>) kumpara noong nakaraang linggo (<strong>${priRevTxt}</strong>). Solid line = piraso; putol-putol = peso (₱).</span>`
            : `<i class="bi bi-info-circle"></i><span><strong>Gabay:</strong> Solid line = pirasong nabenta araw-araw; putol-putol = kabuuang benta (₱).</span>`;
      } else {
        noteEl.innerHTML = isDecline
          ? `<i class="bi bi-exclamation-circle-fill"></i><span><strong>Why it dropped (-${absPct}%):</strong> This week's sales (<strong>${recRevTxt}</strong>) were lower than last week (<strong>${priRevTxt}</strong>). Solid line = items sold; dashed line = cash sales (₱).</span>`
          : isGrowth
            ? `<i class="bi bi-graph-up-arrow"></i><span><strong>Why it went up (+${absPct}%):</strong> This week's sales (<strong>${recRevTxt}</strong>) were higher than last week (<strong>${priRevTxt}</strong>). Solid line = items sold; dashed line = cash sales (₱).</span>`
            : `<i class="bi bi-info-circle"></i><span><strong>Easy Guide:</strong> Solid line shows how many items sold each day; dashed line shows total cash sales (₱). If the line turns red, check the Recovery Plan below.</span>`;
      }
    }

    if (trendChart) trendChart.destroy();

    const lblUnits = lang === "ceb" ? "Nahalin (Pcs)" : lang === "tl" ? "Nabenta (Pcs)" : "Items Sold (Units)";
    const lblCash = lang === "ceb" ? "Halin sa Peso (₱)" : lang === "tl" ? "Benta sa Peso (₱)" : "Cash Sales (₱)";
    const axUnits = lang === "ceb" ? "Piraso Nahalin" : lang === "tl" ? "Piraso Nabenta" : "Items Sold (pcs)";

    trendChart = new Chart(ctx, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: lblUnits,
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
            label: lblCash,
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
                  ? `${lblCash}: ${peso(c.parsed.y)}`
                  : `${lblUnits}: ${Math.round(c.parsed.y)} pcs`,
            },
          },
        },
        scales: {
          x: { grid: { display: false }, ticks: { font: { size: 11 } } },
          y: {
            beginAtZero: true,
            grid: { color: "#eef1f7" },
            ticks: { font: { size: 11 }, precision: 0 },
            title: { display: true, text: axUnits, font: { size: 11 } },
          },
          y1: {
            position: "right",
            beginAtZero: true,
            grid: { display: false },
            ticks: { font: { size: 11 }, callback: (v) => "₱" + v },
            title: { display: true, text: lblCash, font: { size: 11 } },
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
    const revLabel = t("al_reviewed_pill");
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
              ${a.is_verified ? ` · <span class="badge-x bg-low">${escapeHtml(revLabel)}</span>` : ""}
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
        const qty = Math.max(0, Math.round(Number(i.suggested_quantity || 0)));
        const daysText = fmtRunway(i.days_until_stockout);
        const isPaused = Boolean(i.restock_paused) || i.restock_action === "pause_buying";
        const qtyHtml = qty === 0
          ? (isPaused
              ? `<span class="badge-x bg-medium" title="Reordering paused: clear slow, overstocked, or expiring stock first.">${escapeHtml(t("paused_clear"))}</span>`
              : `<span class="badge-x bg-low">${escapeHtml(t("enough_stock"))}</span>`)
          : `<strong>+${fmtWhole(qty)}</strong>${
              i.restock_action === "restock_carefully"
                ? infoTipHtml("Restock Carefully: order slightly scaled back due to recent slower movement.")
                : ""
            }`;
        return `
        <tr class="row-link" data-forecast-id="${escapeHtml(i.product_id)}" title="View demand forecast chart">
          <td><strong>${escapeHtml(i.name)}</strong><div class="prod-meta">${escapeHtml(i.category || "")}</div></td>
          <td class="num text-end">${fmtWhole(i.stock)}</td>
          <td class="num text-end">${fmtWhole(i.predicted_demand)}</td>
          <td class="num text-end">${escapeHtml(daysText)}</td>
          <td class="text-center"><span class="badge-x bg-${i.urgency}">${escapeHtml(urgencyLocalized(i.urgency))}</span></td>
          <td class="num text-end">${qtyHtml}</td>
          <td class="num text-end">${peso(i.capital_needed)}</td>
        </tr>`;
      })
      .join("");

    $("restockTotal").textContent = peso(payload.summary.total_capital);
  }

  function renderModel(model) {
    const el = $("modelInfo");
    if (!el) return;
    const lang = storeLang();
    if (!model?.loaded) {
      el.textContent = lang === "ceb" ? "Simple nga banabana" : lang === "tl" ? "Simpleng pagtataya" : "Simple average estimate";
      return;
    }
    const acc = Math.max(0, Math.min(99, 100 - Number(model.mape || 0))).toFixed(0);
    const label =
      lang === "ceb"
        ? `Mga ~${acc}% tukma ang tagna`
        : lang === "tl"
          ? `Tinatayang ~${acc}% tama ang hula`
          : `Est. ~${acc}% accuracy`;
    el.innerHTML = `${escapeHtml(label)}${infoTipHtml(`ML Model: ${model.model} · Avg error (MAPE): ${model.mape}%`)}`;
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
        ? { question, language: storeLang(), session_id: quickSessionId }
        : { question, language: storeLang(), save: true };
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
        Math.round(i.stock),
        Math.round(i.predicted_demand),
        fmtDaysWhole(i.days_until_stockout),
        urgencyLocalized(i.urgency),
        Math.round(i.suggested_quantity),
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
      Math.round(i.stock),
      Math.round(i.predicted_demand),
      i.days_until_stockout === null ? "N/A" : Math.round(i.days_until_stockout),
      urgencyLocalized(i.urgency),
      Math.round(i.suggested_quantity),
      Number(i.capital_needed || 0).toFixed(2),
    ]);
    downloadCsv(`sarisense-restock-${horizon}d-${phIsoToday()}.csv`, headers, rows);
    toast(`Exported ${items.length} product(s) to CSV.`, "success");
  });

  window.addEventListener("sarisen:langchange", () => load(false));
  load();
})();
