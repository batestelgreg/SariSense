/* Forecasts page script for per-product demand charts and confidence bands. */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  const cache = new Map();
  let chart = null;
  let products = [];
  let filteredProducts = [];
  let selectedId = "";
  let horizon = 7;
  let requestSeq = 0;
  let pickerOpen = false;
  let activeIdx = -1;

  const params = new URLSearchParams(location.search);
  const urlProduct = params.get("product");
  const urlDays = parseInt(params.get("days") || "7", 10);
  if ([7, 14, 30].includes(urlDays)) horizon = urlDays;
  let anomalyDate = params.get("anomaly") || "";
  let anomalyMsg = params.get("msg") || "";
  let anomalySev = params.get("sev") || "high";

  function syncUrl() {
    if (!selectedId) return;
    const next = new URLSearchParams({ product: selectedId, days: String(horizon) });
    if (anomalyDate) {
      next.set("anomaly", anomalyDate);
      if (anomalyMsg) next.set("msg", anomalyMsg);
      if (anomalySev) next.set("sev", anomalySev);
    }
    history.replaceState(null, "", `?${next.toString()}`);
  }

  function paintHorizonButtons() {
    document.querySelectorAll("[data-horizon]").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.horizon) === horizon);
    });
  }

  /* Searchable product picker combobox helpers. */
  function syncPickerLabel() {
    const btn = $("prodPickerBtn");
    const label = $("prodPickerLabel");
    if (!btn || !label) return;
    const cur = products.find((p) => String(p.id) === String(selectedId));
    if (!cur) {
      label.textContent = products.length ? "Select product" : "No products";
      btn.disabled = !products.length;
      return;
    }
    btn.disabled = false;
    label.textContent = `${cur.name} (Stock: ${cur.stock})`;
  }

  function renderPickerList() {
    const list = $("prodPickerList");
    if (!list) return;
    const q = ($("prodPickerSearch")?.value || "").trim().toLowerCase();
    filteredProducts = q ? products.filter((p) => p._search.includes(q)) : products.slice();

    if (!filteredProducts.length) {
      activeIdx = -1;
      list.innerHTML = `<div class="prod-picker-empty">No products match "${escapeHtml(q)}".</div>`;
      return;
    }

    if (activeIdx < 0 || activeIdx >= filteredProducts.length) {
      const selIdx = filteredProducts.findIndex((p) => String(p.id) === String(selectedId));
      activeIdx = selIdx >= 0 ? selIdx : 0;
    }

    list.innerHTML = filteredProducts
      .map((p, idx) => {
        const isSel = String(p.id) === String(selectedId);
        const isAct = idx === activeIdx;
        const stockNum = Number(p.stock || 0);
        const stockCls = stockNum === 0 ? " is-out" : stockNum <= 5 ? " is-low" : "";
        return `
          <button type="button" role="option" aria-selected="${isSel}"
                  class="prod-picker-opt${isSel ? " is-selected" : ""}${isAct ? " is-active" : ""}"
                  data-pid="${escapeHtml(p.id)}" data-idx="${idx}">
            <div class="prod-picker-opt-main">
              <div class="prod-picker-opt-name">${escapeHtml(p.name)}</div>
              <div class="prod-picker-opt-cat">${escapeHtml(p.category || "General")}</div>
            </div>
            <span class="prod-picker-opt-stock${stockCls}">Stock: ${stockNum}</span>
          </button>`;
      })
      .join("");
  }

  function highlightActiveOption() {
    const list = $("prodPickerList");
    if (!list) return;
    const opts = list.querySelectorAll(".prod-picker-opt");
    opts.forEach((el, i) => el.classList.toggle("is-active", i === activeIdx));
    opts[activeIdx]?.scrollIntoView({ block: "nearest" });
  }

  function openPicker() {
    if (!products.length || pickerOpen) return;
    pickerOpen = true;
    $("prodPicker")?.classList.add("is-open");
    $("prodPickerBtn")?.setAttribute("aria-expanded", "true");
    const menu = $("prodPickerMenu");
    if (menu) menu.hidden = false;

    const search = $("prodPickerSearch");
    if (search) search.value = "";
    activeIdx = -1;
    renderPickerList();
    requestAnimationFrame(() => {
      search?.focus();
      $("prodPickerList")?.querySelector(".prod-picker-opt.is-selected")?.scrollIntoView({ block: "nearest" });
    });
  }

  function closePicker(restoreFocus = false) {
    if (!pickerOpen) return;
    pickerOpen = false;
    $("prodPicker")?.classList.remove("is-open");
    $("prodPickerBtn")?.setAttribute("aria-expanded", "false");
    const menu = $("prodPickerMenu");
    if (menu) menu.hidden = true;
    if (restoreFocus) $("prodPickerBtn")?.focus();
  }

  function selectProduct(nextId) {
    const normalized = String(nextId || "");
    if (!normalized) return;
    const changed = normalized !== String(selectedId);
    selectedId = normalized;
    syncPickerLabel();
    closePicker(true);
    if (changed) {
      anomalyDate = "";
      anomalyMsg = "";
      loadForecast();
    }
  }

  async function init() {
    paintHorizonButtons();
    try {
      const res = await api("/api/products");
      products = (res.products || []).map((p) => ({
        ...p,
        _search: `${p.name || ""} ${p.category || ""}`.toLowerCase(),
      }));
    } catch (e) {
      toast(e.message);
      return;
    }

    if (!products.length) {
      $("forecastContent").style.display = "none";
      $("emptyState").style.display = "block";
      syncPickerLabel();
      return;
    }

    const match = products.find((p) => String(p.id) === String(urlProduct));
    if (urlProduct && !match) {
      anomalyDate = "";
      anomalyMsg = "";
      toast("Selected product is inactive or unavailable.");
    }
    selectedId = match ? String(match.id) : String(products[0].id);
    syncPickerLabel();

    await loadForecast();
  }

  async function loadForecast(force = false) {
    if (!selectedId) return;
    syncUrl();

    const key = `${selectedId}:${horizon}`;
    if (!force && cache.has(key)) {
      render(cache.get(key));
      return;
    }

    const seq = ++requestSeq;
    $("forecastBody").innerHTML = `<tr><td colspan="5"><div class="empty">Forecasting ${horizon} days…</div></td></tr>`;

    try {
      const data = await api(`/api/forecast/${encodeURIComponent(selectedId)}?days=${horizon}`);
      cache.set(key, data);
      if (seq === requestSeq) render(data);
    } catch (e) {
      if (seq === requestSeq) toast(e.message);
    }
  }

  function render(data) {
    const { product, history, forecast, total_predicted, restock, model } = data;

    $("chartTitle").textContent = `${product.name} — ${horizon}-day demand forecast`;

    if (model?.loaded) {
      $("modelInfo").textContent = `${model.model} · MAPE ${model.mape}%`;
    } else {
      $("modelInfo").textContent = "Baseline forecast mode";
    }

    // KPIs
    $("kpiDemand").textContent = `${Math.round(total_predicted)} units`;
    $("kpiDemandFoot").textContent = `${restock.avg_daily} / day avg · next ${horizon} days`;

    $("kpiStock").textContent = `${product.stock} units`;
    $("kpiStockFoot").textContent = `${product.category || "General"} · ${product.lead_time_days}d lead time`;

    $("kpiSuggested").textContent = `${restock.suggested_quantity} units`;
    $("kpiSuggestedFoot").textContent = `Capital needed: ${peso(restock.capital_needed)}`;

    const runway = restock.days_until_stockout;
    $("kpiRunway").textContent = runway === null ? "—" : `${runway} days`;
    $("kpiRunwayFoot").innerHTML =
      `<span class="badge-x bg-${escapeHtml(restock.urgency)}">${escapeHtml(restock.urgency)}</span> ` +
      (restock.urgency === "critical" ? "Order immediately" :
       restock.urgency === "high" ? "Restock soon" : "Stock looks healthy");

    renderChart(history, forecast);
    renderTable(forecast, Number(product.sell_price || 0));
  }

  function renderChart(history, forecast) {
    const ctx = $("forecastChart");
    if (!ctx) return;

    const histLen = history.length;
    const anomalyIdx = anomalyDate ? history.findIndex((h) => h.date === anomalyDate) : -1;
    renderAnomalyBanner(anomalyIdx);

    const labels = [
      ...history.map((h) => prettyDate(h.date)),
      ...forecast.map((f) => prettyDate(f.date)),
    ];

    // Connect forecast line smoothly from the last historical actual point.
    const actualData = [
      ...history.map((h) => h.quantity),
      ...forecast.map(() => null),
    ];
    const pointRadii = history.map((_, i) => (i === anomalyIdx ? 8 : 2.5));
    const pointHoverRadii = history.map((_, i) => (i === anomalyIdx ? 10 : 5));
    const pointColors = history.map((_, i) => (i === anomalyIdx ? "#dc2626" : "#1F3864"));
    const pointBorders = history.map((_, i) => (i === anomalyIdx ? "#ffffff" : "#1F3864"));
    const pointBorderWidths = history.map((_, i) => (i === anomalyIdx ? 2.5 : 1));

    const lastHist = histLen ? history[histLen - 1].quantity : null;
    const padPrefix = (arr) => [
      ...Array(Math.max(0, histLen - 1)).fill(null),
      ...(histLen ? [lastHist] : []),
      ...arr,
    ];

    const predictedData = padPrefix(forecast.map((f) => f.predicted));
    const upperData = padPrefix(forecast.map((f) => f.upper));
    const lowerData = padPrefix(forecast.map((f) => f.lower));

    const anomalyHighlightPlugin = {
      id: "anomalyHighlight",
      beforeDatasetsDraw(c) {
        if (anomalyIdx < 0) return;
        const meta = c.getDatasetMeta(2);
        const pt = meta?.data?.[anomalyIdx];
        if (!pt) return;
        const { ctx: g, chartArea } = c;
        g.save();
        g.fillStyle = anomalySev === "medium" ? "rgba(217,119,6,.10)" : "rgba(220,38,38,.10)";
        g.fillRect(pt.x - 14, chartArea.top, 28, chartArea.bottom - chartArea.top);
        g.strokeStyle = anomalySev === "medium" ? "rgba(217,119,6,.65)" : "rgba(220,38,38,.65)";
        g.lineWidth = 1.5;
        g.setLineDash([4, 4]);
        g.beginPath();
        g.moveTo(pt.x, chartArea.top);
        g.lineTo(pt.x, chartArea.bottom);
        g.stroke();
        g.restore();
      },
    };

    if (chart) chart.destroy();

    chart = new Chart(ctx, {
      type: "line",
      plugins: [anomalyHighlightPlugin],
      data: {
        labels,
        datasets: [
          {
            label: "Upper bound (80%)",
            data: upperData,
            borderColor: "rgba(14,159,159,.22)",
            backgroundColor: "rgba(14,159,159,.14)",
            borderWidth: 1,
            borderDash: [3, 3],
            pointRadius: 0,
            tension: 0.3,
            fill: "+1",
          },
          {
            label: "Lower bound (80%)",
            data: lowerData,
            borderColor: "rgba(14,159,159,.22)",
            backgroundColor: "transparent",
            borderWidth: 1,
            borderDash: [3, 3],
            pointRadius: 0,
            tension: 0.3,
            fill: false,
          },
          {
            label: "Actual sales (past 30d)",
            data: actualData,
            borderColor: "#1F3864",
            backgroundColor: "rgba(31,56,100,.08)",
            borderWidth: 2.3,
            pointRadius: pointRadii,
            pointHoverRadius: pointHoverRadii,
            pointBackgroundColor: pointColors,
            pointBorderColor: pointBorders,
            pointBorderWidth: pointBorderWidths,
            tension: 0.25,
            fill: false,
          },
          {
            label: `Forecast (${horizon}d)`,
            data: predictedData,
            borderColor: "#0e9f9f",
            backgroundColor: "#0e9f9f",
            borderWidth: 2.6,
            pointRadius: 3,
            pointBackgroundColor: "#0e9f9f",
            tension: 0.3,
            fill: false,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: {
            position: "bottom",
            labels: {
              boxWidth: 12,
              font: { size: 12 },
              filter: (item) => item.text !== "Lower bound (80%)",
            },
          },
          tooltip: {
            callbacks: {
              label: (c) => {
                if (c.parsed.y === null) return null;
                const tag = c.datasetIndex === 2 && c.dataIndex === anomalyIdx ? " (Flagged anomaly)" : "";
                return `${c.dataset.label}: ${Number(c.parsed.y).toFixed(1)} units${tag}`;
              },
            },
          },
        },
        scales: {
          x: {
            grid: { display: false },
            ticks: { maxRotation: 0, autoSkip: true, maxTicksLimit: 12, font: { size: 11 } },
          },
          y: {
            beginAtZero: true,
            grid: { color: "#eef1f7" },
            ticks: { font: { size: 11 } },
            title: { display: true, text: "Units / day", font: { size: 11 } },
          },
        },
      },
    });

    if (anomalyIdx >= 0) {
      requestAnimationFrame(() => {
        const pt = chart.getDatasetMeta(2)?.data?.[anomalyIdx];
        if (pt) {
          chart.tooltip.setActiveElements([{ datasetIndex: 2, index: anomalyIdx }], { x: pt.x, y: pt.y });
          chart.update("none");
        }
      });
    }
  }

  function renderAnomalyBanner(anomalyIdx) {
    const banner = $("anomalyBanner");
    if (!banner) return;
    if (!anomalyDate) {
      banner.style.display = "none";
      return;
    }
    banner.className = `anomaly-banner${anomalySev === "medium" ? " sev-medium" : ""}`;
    banner.style.display = "flex";
    const icon = anomalySev === "medium" ? "🟠" : "🔴";
    const dateLabel = prettyDateFull(anomalyDate);
    const detail = anomalyMsg ? ` — ${escapeHtml(anomalyMsg)}` : "";
    const outOfRange = anomalyIdx < 0 ? " (outside the 30-day history window)" : "";
    $("anomalyText").innerHTML =
      `${icon} Highlighting flagged anomaly on <strong>${escapeHtml(dateLabel)}</strong>${detail}${outOfRange}`;
  }

  function renderTable(forecast, sellPrice) {
    const body = $("forecastBody");
    if (!forecast.length) {
      body.innerHTML = `<tr><td colspan="5"><div class="empty">No forecast data.</div></td></tr>`;
      return;
    }

    body.innerHTML = forecast
      .map((f) => {
        const dt = parseIsoDate(f.date);
        const dayName = dt ? dt.toLocaleDateString("en-PH", { weekday: "short", timeZone: PH_TZ }) : "—";
        const estRev = f.predicted * sellPrice;
        return `
        <tr>
          <td><strong>${prettyDateFull(f.date)}</strong></td>
          <td style="color:var(--muted)">${dayName}</td>
          <td class="num text-end"><strong>${f.predicted.toFixed(1)}</strong></td>
          <td class="num text-end" style="color:var(--muted)">${f.lower.toFixed(1)} – ${f.upper.toFixed(1)}</td>
          <td class="num text-end">${peso(estRev)}</td>
        </tr>`;
      })
      .join("");
  }

  $("prodPickerBtn")?.addEventListener("click", () => {
    if (pickerOpen) closePicker(false);
    else openPicker();
  });

  $("prodPickerBtn")?.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openPicker();
    }
  });

  $("prodPickerSearch")?.addEventListener("input", () => {
    activeIdx = 0;
    renderPickerList();
  });

  $("prodPickerSearch")?.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      closePicker(true);
    } else if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!filteredProducts.length) return;
      activeIdx = (activeIdx + 1) % filteredProducts.length;
      highlightActiveOption();
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      if (!filteredProducts.length) return;
      activeIdx = (activeIdx - 1 + filteredProducts.length) % filteredProducts.length;
      highlightActiveOption();
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = filteredProducts[activeIdx] || filteredProducts[0];
      if (target) selectProduct(target.id);
    }
  });

  $("prodPickerList")?.addEventListener("mousemove", (e) => {
    const opt = e.target.closest(".prod-picker-opt[data-idx]");
    if (!opt) return;
    const idx = Number(opt.dataset.idx);
    if (!Number.isNaN(idx) && idx !== activeIdx) {
      activeIdx = idx;
      highlightActiveOption();
    }
  });

  $("prodPickerList")?.addEventListener("click", (e) => {
    const opt = e.target.closest(".prod-picker-opt[data-pid]");
    if (opt) selectProduct(opt.dataset.pid);
  });

  document.addEventListener("click", (e) => {
    if (pickerOpen && !$("prodPicker")?.contains(e.target)) {
      closePicker(false);
    }
  });

  $("clearAnomalyBtn")?.addEventListener("click", () => {
    anomalyDate = "";
    anomalyMsg = "";
    syncUrl();
    const cached = cache.get(`${selectedId}:${horizon}`);
    if (cached) render(cached);
  });

  document.querySelectorAll("[data-horizon]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const next = Number(btn.dataset.horizon);
      if (next === horizon) return;
      horizon = next;
      paintHorizonButtons();
      loadForecast();
    });
  });

  $("refreshBtn").addEventListener("click", () => loadForecast(true));

  init();
})();
