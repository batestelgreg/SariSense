/* ==================================================================
   Forecasts page: per-product 7/14/30-day demand chart + confidence band
   ================================================================== */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  const cache = new Map();
  let chart = null;
  let products = [];
  let selectedId = "";
  let horizon = 7;
  let requestSeq = 0;

  const params = new URLSearchParams(location.search);
  const urlProduct = params.get("product");
  const urlDays = parseInt(params.get("days") || "7", 10);
  if ([7, 14, 30].includes(urlDays)) horizon = urlDays;

  function syncUrl() {
    if (!selectedId) return;
    const next = new URLSearchParams({ product: selectedId, days: String(horizon) });
    history.replaceState(null, "", `?${next.toString()}`);
  }

  function paintHorizonButtons() {
    document.querySelectorAll("[data-horizon]").forEach((btn) => {
      btn.classList.toggle("active", Number(btn.dataset.horizon) === horizon);
    });
  }

  async function init() {
    paintHorizonButtons();
    try {
      const res = await api("/api/products");
      products = res.products || [];
    } catch (e) {
      toast(e.message);
      return;
    }

    if (!products.length) {
      $("forecastContent").style.display = "none";
      $("emptyState").style.display = "block";
      $("productSelect").innerHTML = `<option value="">No products</option>`;
      return;
    }

    const select = $("productSelect");
    select.innerHTML = products
      .map((p) => `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (Stock: ${p.stock})</option>`)
      .join("");

    const match = products.find((p) => String(p.id) === String(urlProduct));
    selectedId = match ? String(match.id) : String(products[0].id);
    select.value = selectedId;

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
      $("modelInfo").textContent = "Naive fallback (run python -m ml.train)";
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
    const labels = [
      ...history.map((h) => prettyDate(h.date)),
      ...forecast.map((f) => prettyDate(f.date)),
    ];

    // Connect forecast line smoothly from the last historical actual point.
    const actualData = [
      ...history.map((h) => h.quantity),
      ...forecast.map(() => null),
    ];

    const lastHist = histLen ? history[histLen - 1].quantity : null;
    const padPrefix = (arr) => [
      ...Array(Math.max(0, histLen - 1)).fill(null),
      ...(histLen ? [lastHist] : []),
      ...arr,
    ];

    const predictedData = padPrefix(forecast.map((f) => f.predicted));
    const upperData = padPrefix(forecast.map((f) => f.upper));
    const lowerData = padPrefix(forecast.map((f) => f.lower));

    if (chart) chart.destroy();

    chart = new Chart(ctx, {
      type: "line",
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
            pointRadius: 2.5,
            pointBackgroundColor: "#1F3864",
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
                return `${c.dataset.label}: ${Number(c.parsed.y).toFixed(1)} units`;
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
  }

  function renderTable(forecast, sellPrice) {
    const body = $("forecastBody");
    if (!forecast.length) {
      body.innerHTML = `<tr><td colspan="5"><div class="empty">No forecast data.</div></td></tr>`;
      return;
    }

    body.innerHTML = forecast
      .map((f) => {
        const dt = new Date(f.date + "T00:00:00");
        const dayName = dt.toLocaleDateString("en-PH", { weekday: "short" });
        const estRev = f.predicted * sellPrice;
        return `
        <tr>
          <td><strong>${prettyDate(f.date)}</strong></td>
          <td style="color:var(--muted)">${dayName}</td>
          <td class="num text-end"><strong>${f.predicted.toFixed(1)}</strong></td>
          <td class="num text-end" style="color:var(--muted)">${f.lower.toFixed(1)} – ${f.upper.toFixed(1)}</td>
          <td class="num text-end">${peso(estRev)}</td>
        </tr>`;
      })
      .join("");
  }

  $("productSelect").addEventListener("change", (e) => {
    selectedId = e.target.value;
    loadForecast();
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
