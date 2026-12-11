/* Reports page script for profit, inventory valuation, stock loss, and restock analytics. */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  let activeTab = "profit";
  let daysMode = "30";
  let horizon = 7;
  let searchTerm = "";
  let reportData = null;
  let chart = null;
  let reqSeq = 0;

  const LOG_META = {
    stock_in: { label: "Stock In", cls: "bg-low" },
    stock_out: { label: "Stock Out", cls: "bg-critical" },
    edit: { label: "Edited", cls: "bg-info-x" },
    created: { label: "Added", cls: "bg-info-x" },
    activated: { label: "Activated", cls: "bg-low" },
    deactivated: { label: "Deactivated", cls: "bg-medium" },
    sale_undo: { label: "Sale Undo", cls: "bg-high" },
  };

  function periodLabel() {
    if (activeTab === "inventory") return "Current active inventory";
    if (activeTab === "restock") return `${horizon}-day demand horizon`;
    const r = reportData?.range;
    if (r?.start && r?.end) {
      return r.start === r.end
        ? prettyDateFull(r.start)
        : `${prettyDateFull(r.start)} – ${prettyDateFull(r.end)}`;
    }
    return daysMode === "0" ? "Today" : `Last ${daysMode} days`;
  }

  function paintControls() {
    document.querySelectorAll("[data-rep-tab]").forEach((b) => {
      b.classList.toggle("active", b.dataset.repTab === activeTab);
    });
    document.querySelectorAll("[data-rep-days]").forEach((b) => {
      b.classList.toggle("active", b.dataset.repDays === daysMode);
    });
    document.querySelectorAll("[data-rep-horizon]").forEach((b) => {
      b.classList.toggle("active", Number(b.dataset.repHorizon) === horizon);
    });

    const usesDate = activeTab === "profit" || activeTab === "movements";
    $("repRangeWrap").style.display = usesDate ? "inline-flex" : "none";
    $("repHorizonWrap").style.display = activeTab === "restock" ? "inline-flex" : "none";
    const showCustom = usesDate && daysMode === "custom";
    $("repCustomWrap").style.setProperty("display", showCustom ? "flex" : "none", "important");
  }

  async function loadReport() {
    const seq = ++reqSeq;
    const qs = new URLSearchParams({ horizon: String(horizon) });
    if (daysMode === "custom") {
      if ($("repStart").value) qs.set("start", $("repStart").value);
      if ($("repEnd").value) qs.set("end", $("repEnd").value);
    } else {
      qs.set("days", daysMode);
    }

    try {
      const data = await api(`/api/reports?${qs.toString()}`);
      if (seq !== reqSeq) return;
      reportData = data;
      renderActiveReport();
    } catch (e) {
      if (seq === reqSeq) toast(e.message);
    }
  }

  function renderKpis(cards) {
    $("repKpis").innerHTML = cards
      .map(
        (c, idx) => `
        <div class="kpi${idx === 0 ? " accent" : ""}">
          <div class="label">${escapeHtml(c.label)}</div>
          <div class="value">${escapeHtml(c.value)}</div>
          <div class="foot">${escapeHtml(c.foot || "")}</div>
        </div>`
      )
      .join("");
  }

  function setChart(config) {
    const ctx = $("repChart");
    if (!ctx) return;
    if (chart) chart.destroy();
    chart = new Chart(ctx, config);
  }

  function setChartNote(html, tone = "") {
    const el = $("repChartNote");
    if (!el) return;
    if (!html) {
      el.style.display = "none";
      el.innerHTML = "";
      return;
    }
    el.style.display = "block";
    el.className = `chart-note-strip${tone ? ` ${tone}` : ""}`;
    el.innerHTML = html;
  }

  function renderProfitReport() {
    const sp = reportData.sales_profit || {};
    const sum = sp.summary || {};
    const daily = sp.daily || [];
    const q = searchTerm.trim().toLowerCase();
    const rows = (sp.by_product || []).filter(
      (r) => !q || r.name.toLowerCase().includes(q) || (r.category || "").toLowerCase().includes(q)
    );

    const activeTotal = sum.total_active_products || (sp.by_product || []).length;
    renderKpis([
      {
        label: "Total Cash Sales",
        value: peso(sum.total_revenue),
        foot: `${sum.total_units || 0} pcs sold · ${sum.products_sold || 0} of ${activeTotal} items had sales`,
      },
      { label: "Item Cost (Capital)", value: peso(sum.total_cost), foot: "Wholesale cost of sold items" },
      { label: "Est. Take-Home Profit", value: peso(sum.total_profit), foot: "Cash sales minus item cost" },
      { label: "Profit Margin", value: `${Number(sum.margin_pct || 0).toFixed(1)}%`, foot: `Per ₱100 sold (${periodLabel()})` },
    ]);

    const isDeclining = sum.trend_status === "declining";
    const trendPct = Number(sum.rev_change_pct || 0);
    const badgeEl = $("repChartBadge");
    if (badgeEl) badgeEl.innerHTML = trendBadgeHtml(trendPct);

    $("repChartTitle").textContent = "Daily Sales vs. Estimated Profit";
    $("repChartSub").textContent = periodLabel();
    const revColor = isDeclining ? "#dc2626" : "#1F3864";
    const revBg = daily.length <= 2
      ? (isDeclining ? "rgba(220,38,38,.82)" : "rgba(31,56,100,.82)")
      : (isDeclining ? "rgba(220,38,38,.10)" : "rgba(31,56,100,.08)");
    const profColor = isDeclining ? "#f97316" : "#0e9f9f";
    const profBg = daily.length <= 2
      ? (isDeclining ? "rgba(249,115,22,.85)" : "rgba(14,159,159,.85)")
      : (isDeclining ? "rgba(249,115,22,.14)" : "rgba(14,159,159,.14)");

    setChart({
      type: daily.length <= 2 ? "bar" : "line",
      data: {
        labels: daily.map((d) => prettyDate(d.date)),
        datasets: [
          {
            label: "Total Sales (₱)",
            data: daily.map((d) => d.revenue),
            borderColor: revColor,
            backgroundColor: revBg,
            borderWidth: 2.3,
            tension: 0.3,
            pointRadius: daily.length > 35 ? 0 : 2.5,
          },
          {
            label: "Estimated Profit (₱)",
            data: daily.map((d) => d.profit),
            borderColor: profColor,
            backgroundColor: profBg,
            fill: daily.length > 2,
            borderWidth: 2.2,
            tension: 0.3,
            pointRadius: daily.length > 35 ? 0 : 2.5,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: { legend: { position: "bottom", labels: { boxWidth: 12 } } },
        scales: {
          x: { grid: { display: false }, ticks: { maxTicksLimit: 10, maxRotation: 0 } },
          y: {
            beginAtZero: true,
            grid: { color: "#eef2f8" },
            ticks: { callback: (v) => pesoShort(v) },
            title: { display: true, text: "Amount (Pesos ₱)", font: { size: 11 } },
          },
        },
      },
    });

    if (isDeclining) {
      setChartNote(
        `<strong>Red warning (Sales dropped ${Math.abs(trendPct).toFixed(0)}% vs. prior 2 weeks):</strong> Daily cash sales slowed down. Scroll down to <strong>Decline Recovery &amp; Growth Plan</strong> for combo promo ideas.`,
        "is-decline"
      );
    } else {
      setChartNote(
        `<strong>Easy Guide:</strong> Top line = total cash coming in each day; bottom shaded area = your estimated profit after wholesale cost (avg <strong>₱${Number(sum.margin_pct || 0).toFixed(0)} profit per ₱100</strong>).`,
        sum.trend_status === "growing" ? "is-growth" : ""
      );
    }

    const fsnBox = $("repFsnLegend");
    if (fsnBox) {
      fsnBox.style.display = "block";
      fsnBox.innerHTML = buildFsnLegendHtml(reportData.fsn);
    }

    const recCard = $("repRecoveryCard");
    const recBody = $("repRecoveryBody");
    if (recCard && recBody) {
      recCard.style.display = "block";
      recBody.innerHTML = buildRecoveryHtml(reportData.recovery);
    }

    $("repTableTitle").textContent = "All Store Items — Sales, Speed & Profit";
    $("repTableSub").textContent = `Showing all ${rows.length} active item(s), including 0-sale items`;
    $("repThead").innerHTML =
      `<tr><th>Product</th><th>Selling Speed</th><th class="text-end" title="Change in sales: last 2 weeks vs previous 2 weeks">2-Wk Trend</th><th class="text-end">Sold Qty</th><th class="text-end">Total Sales</th>` +
      `<th class="text-end">Item Cost</th><th class="text-end">Est. Profit</th><th class="text-end">Profit %</th></tr>`;

    $("repTbody").innerHTML = rows.length
      ? rows
          .map((r) => {
            const profColor = Number(r.profit) > 0 ? "#15803d" : Number(r.profit) < 0 ? "#b91c1c" : "var(--muted)";
            const zeroStyle = Number(r.units || 0) === 0 ? " style=\"opacity:0.78\"" : "";
            return `
            <tr${zeroStyle}>
              <td><strong>${escapeHtml(r.name)}</strong><div class="prod-meta">${escapeHtml(r.category || "General")}</div></td>
              <td style="white-space:nowrap">${fsnBadgeHtml(r.fsn, r.fsn_label)}</td>
              <td class="text-end" style="white-space:nowrap">${trendBadgeHtml(r.trend_pct)}</td>
              <td class="num text-end">${r.units}</td>
              <td class="num text-end">${peso(r.revenue)}</td>
              <td class="num text-end">${peso(r.cost)}</td>
              <td class="num text-end" style="font-weight:700;color:${profColor}">${peso(r.profit)}</td>
              <td class="num text-end">${Number(r.margin_pct || 0).toFixed(1)}%</td>
            </tr>`;
          })
          .join("")
      : `<tr><td colspan="8"><div class="empty">No active products match your filter.</div></td></tr>`;
  }

  function renderInventoryReport() {
    const bEl = $("repChartBadge");
    if (bEl) bEl.innerHTML = "";
    const fsnEl = $("repFsnLegend");
    if (fsnEl) fsnEl.style.display = "none";
    const recEl = $("repRecoveryCard");
    if (recEl) recEl.style.display = "none";
    const inv = reportData.inventory || {};
    const sum = inv.summary || {};
    const cats = inv.by_category || [];
    const q = searchTerm.trim().toLowerCase();
    const rows = (inv.items || []).filter(
      (p) => !q || p.name.toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q)
    );

    renderKpis([
      { label: "Stock Cost Value", value: peso(sum.cost_value), foot: `${sum.products || 0} active · ${sum.total_units || 0} units` },
      { label: "Potential Retail", value: peso(sum.retail_value), foot: `Potential profit: ${peso(sum.potential_profit)}` },
      { label: "Stock Alerts", value: `${(sum.out_of_stock || 0) + (sum.low_stock || 0)} items`, foot: `${sum.out_of_stock || 0} out · ${sum.low_stock || 0} low` },
      { label: "Expiration Alerts", value: `${(sum.expired || 0) + (sum.almost_expired || 0)} items`, foot: `${sum.expired || 0} expired · ${sum.almost_expired || 0} ≤14d` },
    ]);

    $("repChartTitle").textContent = "Inventory Value by Category";
    $("repChartSub").textContent = `${cats.length} categor${cats.length === 1 ? "y" : "ies"}`;
    setChart({
      type: "bar",
      data: {
        labels: cats.map((c) => c.category),
        datasets: [
          {
            label: "Cost Value (₱)",
            data: cats.map((c) => c.cost_value),
            backgroundColor: "#1F3864",
            borderRadius: 6,
          },
          {
            label: "Potential Profit (₱)",
            data: cats.map((c) => Math.max(0, Number((c.retail_value - c.cost_value).toFixed(2)))),
            backgroundColor: "#0e9f9f",
            borderRadius: 6,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { position: "bottom", labels: { boxWidth: 12 } } },
        scales: {
          x: { stacked: true, grid: { display: false } },
          y: {
            stacked: true,
            beginAtZero: true,
            grid: { color: "#eef2f8" },
            ticks: { callback: (v) => pesoShort(v) },
            title: { display: true, text: "Stock Value (Pesos ₱)", font: { size: 11 } },
          },
        },
      },
    });
    setChartNote(
      `<strong>Easy Guide:</strong> Dark blue height shows how much capital you spent per category; teal on top shows extra profit once everything is sold.`
    );

    $("repTableTitle").textContent = "Inventory Valuation & Expiration Breakdown";
    $("repTableSub").textContent = `${rows.length} product(s)`;
    $("repThead").innerHTML =
      `<tr><th>Product</th><th class="text-end">Stock</th><th class="text-end">Cost Value</th>` +
      `<th class="text-end">Retail Value</th><th class="text-end">Potential Profit</th><th class="text-center">Expiration</th></tr>`;

    $("repTbody").innerHTML = rows.length
      ? rows
          .map((p) => {
            const exp = getExpirationStatus(p.expiration_date);
            const expHtml =
              exp.state === "none"
                ? `<span style="color:var(--muted)">—</span>`
                : `<span class="badge-x ${exp.cls}">${escapeHtml(exp.label)}</span><div class="prod-meta">${escapeHtml(exp.dateText)}</div>`;
            return `
            <tr>
              <td><strong>${escapeHtml(p.name)}</strong><div class="prod-meta">${escapeHtml(p.category || "General")}</div></td>
              <td class="num text-end"><strong>${p.stock}</strong></td>
              <td class="num text-end">${peso(p.cost_value)}</td>
              <td class="num text-end">${peso(p.retail_value)}</td>
              <td class="num text-end" style="color:#15803d;font-weight:600">${peso(p.potential_profit)}</td>
              <td class="text-center" style="white-space:nowrap">${expHtml}</td>
            </tr>`;
          })
          .join("")
      : `<tr><td colspan="6"><div class="empty">No matching products found.</div></td></tr>`;
  }

  function renderMovementsReport() {
    const bEl = $("repChartBadge");
    if (bEl) bEl.innerHTML = "";
    const fsnEl = $("repFsnLegend");
    if (fsnEl) fsnEl.style.display = "none";
    const recEl = $("repRecoveryCard");
    if (recEl) recEl.style.display = "none";
    const mov = reportData.movements || {};
    const sum = mov.summary || {};
    const reasons = mov.by_reason || [];
    const q = searchTerm.trim().toLowerCase();
    const rows = (mov.logs || []).filter(
      (l) =>
        !q ||
        (l.product_name || "").toLowerCase().includes(q) ||
        (l.reason || "").toLowerCase().includes(q) ||
        (l.note || "").toLowerCase().includes(q)
    );

    renderKpis([
      { label: "Estimated Loss (Stock Out)", value: peso(sum.est_loss), foot: `${sum.stock_out_events || 0} deduction event(s)` },
      { label: "Units Removed (Out)", value: `${sum.stock_out_units || 0} units`, foot: "Damaged, expired, lost, use" },
      { label: "Stock In Deliveries", value: `${sum.stock_in_units || 0} units`, foot: `${sum.stock_in_events || 0} restock event(s)` },
      { label: "Total Audit Events", value: String(sum.total_events || 0), foot: periodLabel() },
    ]);

    $("repChartTitle").textContent = "Stock-Out Losses by Reason";
    $("repChartSub").textContent = periodLabel();
    const hasReasonData = reasons.length > 0;
    setChart({
      type: "bar",
      data: {
        labels: hasReasonData ? reasons.map((r) => r.reason) : ["No stock-out losses in period"],
        datasets: [
          {
            label: "Estimated Cost Loss (₱)",
            data: hasReasonData ? reasons.map((r) => r.est_loss) : [0],
            backgroundColor: hasReasonData ? "#dc2626" : "#cbd5e1",
            borderRadius: 6,
          },
        ],
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: {
            beginAtZero: true,
            grid: { color: "#eef2f8" },
            ticks: { callback: (v) => pesoShort(v) },
            title: { display: true, text: "Estimated Cost Lost (₱)", font: { size: 11 } },
          },
          y: { grid: { display: false } },
        },
      },
    });
    setChartNote(
      hasReasonData
        ? `<strong>Red bars (Shrinkage Losses):</strong> Shows how much peso cost was lost to expired, damaged, or missing items.`
        : `<strong>Good job:</strong> No expired, damaged, or missing stock losses recorded in this date range.`,
      hasReasonData ? "is-decline" : "is-growth"
    );

    $("repTableTitle").textContent = "Stock Movement & Shrinkage Audit Log";
    $("repTableSub").textContent = mov.ready === false ? "Logs table not initialized" : `${rows.length} entry(ies)`;
    $("repThead").innerHTML =
      `<tr><th>Date &amp; Time</th><th>Product</th><th class="text-center">Action</th>` +
      `<th class="text-end">Change</th><th class="text-end">Est. Value</th><th>Reason / Note</th></tr>`;

    $("repTbody").innerHTML =
      mov.ready === false
        ? `<tr><td colspan="6"><div class="empty">Inventory history logs table is not yet initialized in Supabase.</div></td></tr>`
        : rows.length
          ? rows
              .map((l) => {
                const meta = LOG_META[l.action] || { label: l.action, cls: "bg-info-x" };
                const qCh = Number(l.qty_change || 0);
                const qText = qCh > 0 ? `+${qCh}` : String(qCh);
                const qColor = qCh > 0 ? "#15803d" : qCh < 0 ? "#b91c1c" : "var(--muted)";
                const detail = [l.reason, l.note].filter(Boolean).join(" · ") || "—";
                return `
                <tr>
                  <td style="white-space:nowrap;font-size:12.5px;color:var(--muted)">${escapeHtml(prettyDateTime(l.created_at))}</td>
                  <td><strong>${escapeHtml(l.product_name)}</strong></td>
                  <td class="text-center" style="white-space:nowrap"><span class="badge-x ${meta.cls}">${escapeHtml(meta.label)}</span></td>
                  <td class="num text-end" style="font-weight:700;color:${qColor}">${escapeHtml(qText)}</td>
                  <td class="num text-end">${l.est_value ? peso(l.est_value) : "—"}</td>
                  <td style="font-size:13px;color:#475467">${escapeHtml(detail)}</td>
                </tr>`;
              })
              .join("")
          : `<tr><td colspan="6"><div class="empty">No stock movement entries in this period.</div></td></tr>`;
  }

  function renderRestockReport() {
    const bEl = $("repChartBadge");
    if (bEl) bEl.innerHTML = "";
    const fsnEl = $("repFsnLegend");
    if (fsnEl) fsnEl.style.display = "none";
    const recEl = $("repRecoveryCard");
    if (recEl) recEl.style.display = "none";
    const res = reportData.restock || {};
    const sum = res.summary || {};
    const q = searchTerm.trim().toLowerCase();
    const allItems = res.items || [];
    const rows = allItems.filter(
      (i) => !q || i.name.toLowerCase().includes(q) || (i.category || "").toLowerCase().includes(q)
    );
    const toOrder = allItems.filter((i) => Number(i.suggested_quantity || 0) > 0);

    renderKpis([
      { label: "Total Capital Needed", value: peso(sum.total_capital), foot: `${horizon}-day demand horizon` },
      { label: "Critical Urgency", value: String(sum.critical_count || 0), foot: "Order immediately" },
      { label: "High Urgency", value: String(sum.high_count || 0), foot: "Restock soon" },
      { label: "Items to Reorder", value: `${toOrder.length} / ${allItems.length}`, foot: "Products needing order" },
    ]);

    const topChart = toOrder.slice().sort((a, b) => b.capital_needed - a.capital_needed).slice(0, 8);
    const urgColors = { critical: "#dc2626", high: "#d97706", medium: "#eab308", low: "#0e9f9f" };
    $("repChartTitle").textContent = "Top Products by Restock Capital Needed";
    $("repChartSub").textContent = `${horizon}-day forecast`;
    setChart({
      type: "bar",
      data: {
        labels: topChart.length ? topChart.map((i) => i.name) : ["All stocks sufficient"],
        datasets: [
          {
            label: "Capital Needed (₱)",
            data: topChart.length ? topChart.map((i) => i.capital_needed) : [0],
            backgroundColor: topChart.length ? topChart.map((i) => urgColors[i.urgency] || "#0e9f9f") : ["#cbd5e1"],
            borderRadius: 6,
          },
        ],
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { display: false } },
        scales: {
          x: {
            beginAtZero: true,
            grid: { color: "#eef2f8" },
            ticks: { callback: (v) => pesoShort(v) },
            title: { display: true, text: "Cash Needed to Restock (₱)", font: { size: 11 } },
          },
          y: { grid: { display: false } },
        },
      },
    });
    setChartNote(
      `<strong>Easy Guide:</strong> Red bars need restocking right away so you don't lose sales; orange bars should be ordered next.`
    );

    $("repTableTitle").textContent = "Smart Restock & Capital Budget";
    $("repTableSub").textContent = `${rows.length} product(s)`;
    $("repThead").innerHTML =
      `<tr><th>Product</th><th class="text-end">Stock</th><th class="text-end">Predicted</th>` +
      `<th class="text-end">Runs Out</th><th class="text-center">Urgency</th><th class="text-end">Order Qty</th><th class="text-end">Capital</th></tr>`;

    $("repTbody").innerHTML = rows.length
      ? rows
          .map((i) => `
          <tr>
            <td><strong>${escapeHtml(i.name)}</strong><div class="prod-meta">${escapeHtml(i.category || "General")}</div></td>
            <td class="num text-end">${i.stock}</td>
            <td class="num text-end">${i.predicted_demand}</td>
            <td class="num text-end">${i.days_until_stockout === null ? "—" : `${i.days_until_stockout} d`}</td>
            <td class="text-center"><span class="badge-x bg-${escapeHtml(i.urgency)}">${escapeHtml(i.urgency)}</span></td>
            <td class="num text-end"><strong>${i.suggested_quantity}</strong></td>
            <td class="num text-end">${peso(i.capital_needed)}</td>
          </tr>`)
          .join("")
      : `<tr><td colspan="7"><div class="empty">No matching restock recommendations.</div></td></tr>`;
  }

  function renderActiveReport() {
    if (!reportData) return;
    if (activeTab === "profit") renderProfitReport();
    else if (activeTab === "inventory") renderInventoryReport();
    else if (activeTab === "movements") renderMovementsReport();
    else renderRestockReport();
  }

  function exportActiveReport(asPrint) {
    if (!reportData) {
      toast("Report data is still loading.");
      return;
    }
    const q = searchTerm.trim().toLowerCase();
    const sub = `${periodLabel()}${searchTerm.trim() ? ` · Search: "${searchTerm.trim()}"` : ""}`;
    const chartImg = asPrint && chart ? chart.toBase64Image("image/png", 1) : "";
    const chartTitle = $("repChartTitle").textContent || "";

    if (activeTab === "profit") {
      const sp = reportData.sales_profit || {};
      const sum = sp.summary || {};
      const list = (sp.by_product || []).filter(
        (r) => !q || r.name.toLowerCase().includes(q) || (r.category || "").toLowerCase().includes(q)
      );
      if (!list.length) { toast("No sales profit rows to export."); return; }
      if (asPrint) {
        printReport({
          title: "Sales & Profit Report",
          subtitle: sub,
          chartImage: chartImg,
          chartTitle,
          summary: [
            { label: "Total Revenue", value: peso(sum.total_revenue) },
            { label: "Total Cost", value: peso(sum.total_cost) },
            { label: "Est. Gross Profit", value: peso(sum.total_profit) },
            { label: "Profit Margin", value: `${Number(sum.margin_pct || 0).toFixed(1)}%` },
          ],
          columns: [
            { label: "Product" }, { label: "Category" }, { label: "Speed" }, { label: "Trend (%)", align: "end" },
            { label: "Units", align: "end" }, { label: "Revenue", align: "end" },
            { label: "Cost", align: "end" }, { label: "Est. Profit", align: "end" }, { label: "Margin", align: "end" },
          ],
          rows: list.map((r) => [
            r.name, r.category || "General", r.fsn_label || r.fsn || "—",
            `${Number(r.trend_pct || 0) >= 0 ? "+" : ""}${Number(r.trend_pct || 0).toFixed(1)}%`,
            r.units, peso(r.revenue),
            peso(r.cost), peso(r.profit), `${Number(r.margin_pct || 0).toFixed(1)}%`,
          ]),
        });
        return;
      }
      downloadCsv(
        `sarisense-profit-report-${phIsoToday()}.csv`,
        ["Product", "Category", "Speed (FSN)", "Trend (%)", "Units Sold", "Revenue (PHP)", "Cost (PHP)", "Est. Profit (PHP)", "Margin (%)"],
        list.map((r) => [
          r.name, r.category || "General", r.fsn_label || r.fsn || "—", Number(r.trend_pct || 0).toFixed(1),
          r.units, Number(r.revenue || 0).toFixed(2), Number(r.cost || 0).toFixed(2),
          Number(r.profit || 0).toFixed(2), Number(r.margin_pct || 0).toFixed(1),
        ])
      );
      toast(`Exported ${list.length} product profit row(s) to CSV.`, "success");
      return;
    }

    if (activeTab === "inventory") {
      const inv = reportData.inventory || {};
      const sum = inv.summary || {};
      const list = (inv.items || []).filter(
        (p) => !q || p.name.toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q)
      );
      if (!list.length) { toast("No inventory rows to export."); return; }
      if (asPrint) {
        printReport({
          title: "Inventory Valuation & Expiration Report",
          subtitle: sub,
          chartImage: chartImg,
          chartTitle,
          summary: [
            { label: "Cost Value", value: peso(sum.cost_value) },
            { label: "Potential Retail", value: peso(sum.retail_value) },
            { label: "Stock Alerts", value: String((sum.out_of_stock || 0) + (sum.low_stock || 0)) },
            { label: "Expired / Expiring", value: String((sum.expired || 0) + (sum.almost_expired || 0)) },
          ],
          columns: [
            { label: "Product" }, { label: "Category" }, { label: "Stock", align: "end" },
            { label: "Cost Value", align: "end" }, { label: "Retail Value", align: "end" },
            { label: "Expiration" },
          ],
          rows: list.map((p) => {
            const exp = getExpirationStatus(p.expiration_date);
            return [
              p.name, p.category || "General", p.stock, peso(p.cost_value),
              peso(p.retail_value), exp.state === "none" ? "—" : `${exp.dateText} (${exp.label})`,
            ];
          }),
        });
        return;
      }
      downloadCsv(
        `sarisense-valuation-report-${phIsoToday()}.csv`,
        ["Product", "Category", "Stock", "Cost Value (PHP)", "Retail Value (PHP)", "Potential Profit (PHP)", "Expiration Date", "Expiration Status"],
        list.map((p) => {
          const exp = getExpirationStatus(p.expiration_date);
          return [
            p.name, p.category || "General", p.stock,
            Number(p.cost_value || 0).toFixed(2), Number(p.retail_value || 0).toFixed(2),
            Number(p.potential_profit || 0).toFixed(2),
            exp.state === "none" ? "" : csvDateText(p.expiration_date),
            exp.state === "none" ? "" : exp.label,
          ];
        })
      );
      toast(`Exported ${list.length} valuation row(s) to CSV.`, "success");
      return;
    }

    if (activeTab === "movements") {
      const mov = reportData.movements || {};
      const sum = mov.summary || {};
      const list = (mov.logs || []).filter(
        (l) =>
          !q ||
          (l.product_name || "").toLowerCase().includes(q) ||
          (l.reason || "").toLowerCase().includes(q) ||
          (l.note || "").toLowerCase().includes(q)
      );
      if (!list.length) { toast("No stock movement logs to export."); return; }
      if (asPrint) {
        printReport({
          title: "Stock Movement & Shrinkage Loss Report",
          subtitle: sub,
          chartImage: chartImg,
          chartTitle,
          summary: [
            { label: "Estimated Loss", value: peso(sum.est_loss) },
            { label: "Units Removed", value: String(sum.stock_out_units || 0) },
            { label: "Stock In Units", value: String(sum.stock_in_units || 0) },
            { label: "Audit Events", value: String(list.length) },
          ],
          columns: [
            { label: "Date & Time (PH)" }, { label: "Product" }, { label: "Action", align: "center" },
            { label: "Change", align: "end" }, { label: "Est. Value", align: "end" }, { label: "Reason / Note" },
          ],
          rows: list.map((l) => {
            const qCh = Number(l.qty_change || 0);
            return [
              prettyDateTime(l.created_at), l.product_name, LOG_META[l.action]?.label || l.action,
              qCh > 0 ? `+${qCh}` : String(qCh), l.est_value ? peso(l.est_value) : "—",
              [l.reason, l.note].filter(Boolean).join(" · ") || "—",
            ];
          }),
        });
        return;
      }
      downloadCsv(
        `sarisense-stock-movement-${phIsoToday()}.csv`,
        ["Date & Time (PH)", "Product", "Action", "Qty Change", "Est. Value (PHP)", "Reason", "Note"],
        list.map((l) => [
          csvDateTimeText(l.created_at), l.product_name, LOG_META[l.action]?.label || l.action,
          l.qty_change, Number(l.est_value || 0).toFixed(2), l.reason || "", l.note || "",
        ])
      );
      toast(`Exported ${list.length} movement log(s) to CSV.`, "success");
      return;
    }

    const res = reportData.restock || {};
    const sum = res.summary || {};
    const list = (res.items || []).filter(
      (i) => !q || i.name.toLowerCase().includes(q) || (i.category || "").toLowerCase().includes(q)
    );
    if (!list.length) { toast("No restock items to export."); return; }
    if (asPrint) {
      printReport({
        title: "Restock Budget Report",
        subtitle: sub,
        chartImage: chartImg,
        chartTitle,
        summary: [
          { label: "Total Capital Needed", value: peso(sum.total_capital) },
          { label: "Critical", value: String(sum.critical_count || 0) },
          { label: "High Urgency", value: String(sum.high_count || 0) },
          { label: "Products Listed", value: String(list.length) },
        ],
        columns: [
          { label: "Product" }, { label: "Stock", align: "end" }, { label: "Predicted", align: "end" },
          { label: "Runs Out", align: "end" }, { label: "Urgency", align: "center" },
          { label: "Order Qty", align: "end" }, { label: "Capital", align: "end" },
        ],
        rows: list.map((i) => [
          i.name, i.stock, i.predicted_demand,
          i.days_until_stockout === null ? "—" : `${i.days_until_stockout} d`,
          i.urgency, i.suggested_quantity, peso(i.capital_needed),
        ]),
      });
      return;
    }
    downloadCsv(
      `sarisense-restock-budget-${horizon}d-${phIsoToday()}.csv`,
      ["Product", "Category", "Stock", "Predicted Demand", "Days Until Stockout", "Urgency", "Order Qty", "Capital Needed (PHP)"],
      list.map((i) => [
        i.name, i.category || "General", i.stock, i.predicted_demand,
        i.days_until_stockout === null ? "N/A" : i.days_until_stockout,
        i.urgency, i.suggested_quantity, Number(i.capital_needed || 0).toFixed(2),
      ])
    );
    toast(`Exported ${list.length} restock budget row(s) to CSV.`, "success");
  }

  document.querySelectorAll("[data-rep-tab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      activeTab = btn.dataset.repTab;
      paintControls();
      renderActiveReport();
    });
  });

  document.querySelectorAll("[data-rep-days]").forEach((btn) => {
    btn.addEventListener("click", () => {
      daysMode = btn.dataset.repDays;
      if (daysMode === "custom" && !$("repStart").value) {
        $("repStart").value = phIsoDaysAgo(30);
        $("repEnd").value = phIsoToday();
      }
      paintControls();
      if (daysMode !== "custom") loadReport();
    });
  });

  document.querySelectorAll("[data-rep-horizon]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = Number(btn.dataset.repHorizon);
      if (next === horizon) return;
      horizon = next;
      paintControls();
      loadReport();
    });
  });

  $("repApplyBtn")?.addEventListener("click", loadReport);
  $("repSearch")?.addEventListener("input", (e) => {
    searchTerm = e.target.value;
    renderActiveReport();
  });
  $("printReportBtn")?.addEventListener("click", () => exportActiveReport(true));
  $("exportReportBtn")?.addEventListener("click", () => exportActiveReport(false));
  $("refreshReportBtn")?.addEventListener("click", loadReport);

  $("repStart").value = phIsoDaysAgo(30);
  $("repEnd").value = phIsoToday();
  paintControls();
  loadReport();
})();
