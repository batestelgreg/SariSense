/* Forecasts page script for per-product demand charts and confidence bands. */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  const cache = new Map();
  const overviewCache = new Map();
  let chart = null;
  let overviewChart = null;
  let products = [];
  let filteredProducts = [];
  let selectedId = "";
  let selectedMonth = 0;
  let seasonalFilter = "all";
  let quickAddModal = null;
  let latestOverview = null;
  let horizon = 7;
  let requestSeq = 0;
  let overviewSeq = 0;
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

    await Promise.all([loadOverview(), loadForecast()]);
  }

  async function loadOverview(force = false) {
    const key = `${selectedMonth || "next"}:${horizon}`;
    if (!force && overviewCache.has(key)) {
      renderOverview(overviewCache.get(key));
      return;
    }

    const seq = ++overviewSeq;
    const monthParam = selectedMonth ? `&month=${encodeURIComponent(selectedMonth)}` : "";
    try {
      const data = await api(`/api/forecast/overview?days=${horizon}${monthParam}`);
      overviewCache.set(key, data);
      if (seq === overviewSeq) renderOverview(data);
    } catch (e) {
      if (seq === overviewSeq) {
        const body = $("seasonalBody");
        if (body) body.innerHTML = `<tr><td colspan="8"><div class="empty">${escapeHtml(e.message)}</div></td></tr>`;
      }
    }
  }

  function renderOverview(data) {
    latestOverview = data;
    const seasonal = data.seasonal || {};
    const occ = seasonal.occasion || {};
    const sum = seasonal.summary || {};
    const trend = data.trend_state || {};

    if (!selectedMonth && seasonal.target_month) {
      selectedMonth = Number(seasonal.target_month);
    }

    const sel = $("occasionSelect");
    const avail = seasonal.available_occasions || [];
    if (sel && avail.length && !sel.options.length) {
      sel.innerHTML = avail
        .map((o) => `<option value="${o.month}">${escapeHtml(o.month_name)} — ${escapeHtml(o.occasion_name)}</option>`)
        .join("");
    }
    if (sel && seasonal.target_month) {
      sel.value = String(seasonal.target_month);
    }

    const lang = storeLang();
    const occText =
      (lang === "tl" && occ.summary_tl) ||
      (lang === "ceb" && occ.summary_ceb) ||
      occ.summary_en ||
      "Seasonal category multipliers loaded from Philippine store calendar.";
    const strip = $("occasionSummaryStrip");
    if (strip) {
      strip.className = "chart-note-strip mb-3";
      strip.innerHTML =
        `<strong>${escapeHtml(occ.month_name || "Next Month")} (${escapeHtml(occ.occasion_name || "Regular Month")}):</strong> ` +
        escapeHtml(occText);
    }

    const ovBadge = $("ovTrendBadge");
    if (ovBadge) {
      ovBadge.innerHTML = trendBadgeHtml(trend.rev_change_pct, false, {
        recentRev: trend.recent_rev ?? 0,
        priorRev: trend.prior_rev ?? 0,
        mode: "store",
      });
    }

    const withSales = Math.round(sum.products_needed || 0);
    const inStore = Math.round(sum.existing_count || withSales);
    const newCount = Math.round(sum.new_suggestion_count || 0);
    const invSpanTxt = withSales === inStore ? fmtItems(inStore) : `${withSales} with sales (of ${inStore} in store)`;
    $("ovUnits").textContent = fmtUnits(sum.total_expected_units || 0);
    $("ovUnitsFoot").textContent =
      lang === "ceb"
        ? `30 ka adlaw para sa ${occ.month_name || "Sunod Buwan"} · ${withSales}/${inStore} naay halin + ${newCount} sugyot (Chart: ${horizon}d)`
        : lang === "tl"
          ? `30 araw para sa ${occ.month_name || "Susunod na Buwan"} · ${withSales}/${inStore} may benta + ${newCount} mungkahi (Chart: ${horizon}d)`
          : `${occ.month_name || "Monthly"} 30d outlook · ${invSpanTxt} + ${newCount} new (Chart: ${horizon}d)`;

    $("ovRevenue").textContent = peso(sum.total_expected_revenue || 0);
    $("ovRevenueFoot").textContent =
      `${lang === "ceb" ? "Gibanabana nga ginansya:" : lang === "tl" ? "Tinatayang kita:" : "Est. profit:"} ${peso(sum.total_expected_profit || 0)}`;

    $("ovCapital").textContent = peso(sum.total_capital_needed || 0);
    $("ovCapitalFoot").textContent =
      lang === "ceb"
        ? "Puhunan para mapuno ang kulang sa stock"
        : lang === "tl"
          ? "Puhunan para punan ang kulang sa stock"
          : "To restock items below forecast need";

    $("ovPeakCat").textContent = sum.peak_category || "General";
    $("ovPeakCatFoot").textContent = occ.occasion_name || (lang === "ceb" ? "Umaabot nga halin" : lang === "tl" ? "Parating na benta" : "Upcoming demand");

    const mSpan = $("seasonalTableMonth");
    if (mSpan) mSpan.textContent = `${occ.month_name || "Next Month"} (${occ.occasion_name || "Seasonal"})`;

    const allRows = seasonal.products || [];
    if ($("sfCountAll")) $("sfCountAll").textContent = String(allRows.length);
    if ($("sfCountExisting")) $("sfCountExisting").textContent = String(allRows.filter((r) => r.in_inventory !== false).length);
    if ($("sfCountSuggested")) $("sfCountSuggested").textContent = String(allRows.filter((r) => r.in_inventory === false).length);

    renderOverviewChart(data.history || [], data.forecast || [], trend, occ);
    renderSeasonalTable(allRows);
  }

  function renderOverviewChart(history, forecast, trend, occ) {
    const ctx = $("overviewChart");
    if (!ctx) return;

    const histLen = history.length;
    const labels = [
      ...history.map((h) => prettyDate(h.date)),
      ...forecast.map((f) => prettyDate(f.date)),
    ];
    const actualData = [...history.map((h) => Number(h.units || 0)), ...forecast.map(() => null)];
    const lastHist = histLen ? Number(history[histLen - 1].units || 0) : null;
    const padPrefix = (arr) => [
      ...Array(Math.max(0, histLen - 1)).fill(null),
      ...(histLen ? [lastHist] : []),
      ...arr,
    ];
    const predictedData = padPrefix(forecast.map((f) => Number(f.predicted_units || 0)));
    const upperData = padPrefix(forecast.map((f) => Number(f.upper_units || 0)));
    const lowerData = padPrefix(forecast.map((f) => Number(f.lower_units || 0)));

    const lang = storeLang();
    const isDeclining = trend.status === "declining" && Number(trend.rev_change_pct || 0) <= -5;
    const absTrendPct = Math.round(Math.abs(Number(trend.rev_change_pct || 0)));
    const ovHead = $("overviewHeadline");
    if (ovHead) {
      ovHead.className = `chart-headline${isDeclining ? " is-decline" : trend.status === "growing" && absTrendPct >= 5 ? " is-growth" : ""}`;
      ovHead.textContent = isDeclining
        ? (lang === "ceb"
            ? `Niubos og ${absTrendPct}% ang halin ning semanaha — unaha pagpuno ang kusog mahalin para sa ${occ.occasion_name || occ.month_name || "sunod buwan"} (${horizon}d chart).`
            : lang === "tl"
              ? `Bumaba ng ${absTrendPct}% ang benta kamakailan — unahin ang mabilis mabenta para sa ${occ.occasion_name || occ.month_name || "susunod na buwan"} (${horizon}d chart).`
              : `Sales dipped ${absTrendPct}% recently — prioritize stocking ${occ.occasion_name || occ.month_name || "upcoming"} essentials over the next ${horizon} days.`)
        : (lang === "ceb"
            ? `Gilauman ang kusog nga halin sa ${occ.occasion_name || occ.month_name || "sunod buwan"} (${horizon} ka adlaw nga giya sa ubos).`
            : lang === "tl"
              ? `Inaasahang lakas ng benta para sa ${occ.occasion_name || occ.month_name || "susunod na buwan"} (${horizon} araw na hula sa ibaba).`
              : `Expected store demand for the next ${horizon} days heading into ${occ.occasion_name || occ.month_name || "next month"}.`);
    }

    const fcColor = isDeclining ? "#dc2626" : "#0e9f9f";
    const bandBg = isDeclining ? "rgba(220,38,38,.12)" : "rgba(14,159,159,.14)";
    const bandBorder = isDeclining ? "rgba(220,38,38,.24)" : "rgba(14,159,159,.22)";

    const lblHigh = lang === "ceb" ? "Posibleng Taas nga Halin" : lang === "tl" ? "Posibleng Mataas na Benta" : "Possible Busy-Day High";
    const lblPast = lang === "ceb" ? "Miaging Halin sa Tindahan (30d)" : lang === "tl" ? "Nakaraang Benta ng Tindahan (30d)" : "Past Store Sales (30d)";
    const lblExp = lang === "ceb" ? `Gilauman nga Halin (${horizon} ka adlaw)` : lang === "tl" ? `Inaasahang Benta (${horizon} araw)` : `Expected Store Sales (${horizon}d)`;
    const axY = lang === "ceb" ? "Kadaghanon Nahalin / Adlaw" : lang === "tl" ? "Kabuuang Nabenta / Araw" : "Total Items Sold / Day";

    if (overviewChart) overviewChart.destroy();
    overviewChart = new Chart(ctx, {
      type: "line",
      data: {
        labels,
        datasets: [
          {
            label: lblHigh,
            data: upperData,
            borderColor: bandBorder,
            backgroundColor: bandBg,
            borderWidth: 1,
            borderDash: [3, 3],
            pointRadius: 0,
            tension: 0.3,
            fill: "+1",
          },
          {
            label: "Lower bound (80%)",
            data: lowerData,
            borderColor: bandBorder,
            backgroundColor: "transparent",
            borderWidth: 1,
            borderDash: [3, 3],
            pointRadius: 0,
            tension: 0.3,
            fill: false,
          },
          {
            label: lblPast,
            data: actualData,
            borderColor: "#1F3864",
            backgroundColor: "rgba(31,56,100,.08)",
            borderWidth: 2.3,
            pointRadius: 2.2,
            pointBackgroundColor: "#1F3864",
            tension: 0.25,
            fill: false,
          },
          {
            label: lblExp,
            data: predictedData,
            borderColor: fcColor,
            backgroundColor: fcColor,
            borderWidth: 2.6,
            pointRadius: 2.8,
            pointBackgroundColor: fcColor,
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
                return `${c.dataset.label}: ${Math.round(Number(c.parsed.y))} pcs`;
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
            ticks: { font: { size: 11 }, precision: 0 },
            title: { display: true, text: axY, font: { size: 11 } },
          },
        },
      },
    });

    const noteEl = $("overviewNote");
    if (noteEl) {
      const pct = Number(trend.rev_change_pct || 0);
      const isGrow = trend.status === "growing" && pct >= 5;
      const recRevTxt = peso(trend.recent_rev ?? 0);
      const priRevTxt = peso(trend.prior_rev ?? 0);
      const absOv = Math.round(Math.abs(pct));
      noteEl.style.display = "block";
      noteEl.className = `chart-note-strip ${isDeclining ? "is-decline" : isGrow ? "is-growth" : ""}`;
      if (isDeclining) {
        noteEl.innerHTML = lang === "ceb"
          ? `<strong>Nganong niubos (-${absOv}% vs. miaging semana):</strong> ${recRevTxt} ra ang halin karong semana kumpara sa ${priRevTxt} sa miaging semana. Unaha ang kusog mahalin ug pag-combo para sa <strong>${escapeHtml(occ.occasion_name || "sunod buwan")}</strong>.`
          : lang === "tl"
            ? `<strong>Bakit bumaba (-${absOv}% vs. nakaraang linggo):</strong> ${recRevTxt} lang ang benta ngayong linggo kumpara sa ${priRevTxt} noong nakaraang linggo. Unahin ang mabilis mabenta para sa <strong>${escapeHtml(occ.occasion_name || "susunod na buwan")}</strong>.`
            : `<strong>Why sales dropped (-${absOv}% vs. last week):</strong> This week's sales (${recRevTxt}) were lower than last week (${priRevTxt}). Focus budget on fast-movers as you prepare for <strong>${escapeHtml(occ.occasion_name || "next month")}</strong>.`;
      } else if (isGrow) {
        noteEl.innerHTML = lang === "ceb"
          ? `<strong>Nganong nisaka (+${absOv}% vs. miaging semana):</strong> Mas dako ang halin karong semana (<strong>${recRevTxt}</strong>) kumpara sa miaging semana (<strong>${priRevTxt}</strong>). Asul = miaging 30d; teal = gilauman sa sunod ${horizon} ka adlaw.`
          : lang === "tl"
            ? `<strong>Bakit tumaas (+${absOv}% vs. nakaraang linggo):</strong> Mas malaki ang benta ngayong linggo (<strong>${recRevTxt}</strong>) kumpara noong nakaraang linggo (<strong>${priRevTxt}</strong>). Asul = nakaraang 30d; teal = inaasahan sa susunod na ${horizon} araw.`
            : `<strong>Why sales went up (+${absOv}% vs. last week):</strong> This week's sales (<strong>${recRevTxt}</strong>) beat last week (<strong>${priRevTxt}</strong>). Navy = last 30d; teal = next ${horizon}d forecast.`;
      } else {
        noteEl.innerHTML = lang === "ceb"
          ? `<strong>Giya:</strong> Asul nga linya = tinuod nga halin sa miaging 30 ka adlaw; berde/teal = gilauman nga halin sa sunod ${horizon} ka adlaw.`
          : lang === "tl"
            ? `<strong>Gabay:</strong> Asul na linya = totoong benta sa nakaraang 30 araw; teal = inaasahang benta sa susunod na ${horizon} araw.`
            : `<strong>Easy Guide:</strong> Navy line = what your store actually sold in the last 30 days; teal line = expected daily sales for the next ${horizon} days; shaded area = possible busy days.`;
      }
    }
  }

  function getFilteredSeasonalItems() {
    const items = latestOverview?.seasonal?.products || [];
    if (seasonalFilter === "existing") return items.filter((r) => r.in_inventory !== false);
    if (seasonalFilter === "suggested") return items.filter((r) => r.in_inventory === false);
    return items;
  }

  function whenToBuyText(item, lang) {
    if (lang === "ceb" && item.when_to_buy_ceb) return item.when_to_buy_ceb;
    if (lang === "tl" && item.when_to_buy_tl) return item.when_to_buy_tl;
    return item.when_to_buy || "";
  }

  function datasetBasisText(item, lang) {
    if (lang === "ceb" && item.dataset_basis_ceb) return item.dataset_basis_ceb;
    if (lang === "tl" && item.dataset_basis_tl) return item.dataset_basis_tl;
    return item.dataset_basis || "";
  }

  function whenToBuyBadgeHtml(item, lang) {
    const txt = whenToBuyText(item, lang);
    if (!txt) return "—";
    const urg = String(item.buy_urgency || "soon").toLowerCase();
    const cls =
      urg === "now" ? "bg-high" :
      urg === "soon" ? "bg-medium" :
      urg === "ok" ? "bg-low" : "";
    const style = cls ? "" : ' style="background:#f1f5f9;color:#475569"';
    return `<span class="badge-x ${cls}"${style}>${escapeHtml(txt)}</span>`;
  }

  function renderSeasonalTable(items) {
    const body = $("seasonalBody");
    if (!body) return;
    const rows = getFilteredSeasonalItems();
    if (!rows.length) {
      const emptyMsg =
        seasonalFilter === "suggested"
          ? "You already carry all top seasonal items for this month!"
          : "No products to show for this occasion filter.";
      body.innerHTML = `<tr><td colspan="10"><div class="empty">${escapeHtml(emptyMsg)}</div></td></tr>`;
      return;
    }

    const lang = storeLang();
    body.innerHTML = rows
      .map((item, idx) => {
        const isNew = item.in_inventory === false;
        const notInTxt = lang === "ceb" ? "Wala sa tindahan" : lang === "tl" ? "Wala sa tindahan" : "Not in store";
        const notYetTxt = lang === "ceb" ? "Wala pa sa imbentaryo" : lang === "tl" ? "Wala pa sa imbentaryo" : "Not yet in inventory";
        const starterLbl = lang === "ceb" ? "Sugod" : lang === "tl" ? "Simula" : "Starter";
        const stockCell = isNew
          ? `<span class="badge-x" style="background:#f1f5f9;color:#475569">${notInTxt}</span>`
          : `<span style="${item.stock === 0 ? "color:#b91c1c;font-weight:700" : item.suggested_order > 0 ? "color:#b45309;font-weight:600" : ""}">${fmtWhole(item.stock)}</span>`;
        const orderCell = isNew
          ? `<span class="badge-x bg-info-x">${starterLbl}: ${fmtWhole(item.suggested_order)}</span>`
          : item.suggested_order > 0
            ? `<span class="badge-x bg-high">+${fmtWhole(item.suggested_order)}</span>`
            : `<span class="badge-x bg-low">${escapeHtml(t("enough_stock"))}</span>`;
        const dsBasis = datasetBasisText(item, lang);
        const basisHtml = dsBasis
          ? `<div style="font-size:11.5px;font-weight:600;color:#0f766e;margin-bottom:2px">${escapeHtml(dsBasis)}</div>`
          : "";
        const actionCell = isNew
          ? `<button type="button" class="btn-x btn-accent-x btn-xs-x" data-sugg-idx="${idx}" title="${escapeHtml(t("fc_add_btn"))}"><i class="bi bi-plus-lg"></i> ${escapeHtml(t("fc_add_btn"))}</button>`
          : `<button type="button" class="btn-x btn-ghost-x btn-xs-x" data-view-pid="${escapeHtml(item.product_id)}">${escapeHtml(t("fc_inspect_btn"))}</button>`;

        return `
        <tr${isNew ? ' style="background:rgba(109,40,217,.03)"' : ""}>
          <td>
            <strong>${escapeHtml(item.name)}</strong>
            ${isNew ? `<div class="prod-meta" style="color:#6d28d9">${notYetTxt}</div>` : ""}
          </td>
          <td style="color:var(--muted)">${escapeHtml(item.category || "General")}</td>
          <td>${fsnBadgeHtml(item.fsn, item.fsn_label)}</td>
          <td class="num text-end">${stockCell}</td>
          <td class="num text-end"><strong>${Math.round(Number(item.expected_units || 0))}</strong></td>
          <td class="num text-end">${peso(item.expected_revenue || 0)}</td>
          <td class="num text-end">${orderCell}</td>
          <td style="white-space:nowrap">${whenToBuyBadgeHtml(item, lang)}</td>
          <td style="font-size:12.5px;color:var(--muted);min-width:210px">${basisHtml}${escapeHtml(item.reason || "")}</td>
          <td class="text-end" style="white-space:nowrap">${actionCell}</td>
        </tr>`;
      })
      .join("");
  }

  function openQuickAddModal(item) {
    const modalEl = $("quickAddModal");
    if (!modalEl || !item) return;
    if (!quickAddModal && window.bootstrap?.Modal) {
      quickAddModal = new window.bootstrap.Modal(modalEl);
    }

    $("qaName").value = item.name || "";
    const catSel = $("qaCategory");
    const catVal = item.category || "General";
    if (catSel && ![...catSel.options].some((o) => o.value === catVal)) {
      const opt = document.createElement("option");
      opt.value = catVal;
      opt.textContent = catVal;
      catSel.appendChild(opt);
    }
    if (catSel) catSel.value = catVal;

    $("qaCost").value = Number(item.suggested_cost || 0).toFixed(2);
    $("qaPrice").value = Number(item.suggested_price || 0).toFixed(2);
    $("qaStock").value = String(item.starter_stock || item.suggested_order || 10);
    $("qaLead").value = "3";
    $("qaExpiration").value = "";

    const rBox = $("qaReasonBox");
    if (rBox) {
      const lang = storeLang();
      const highlight = datasetBasisText(item, lang);
      const wtb = whenToBuyText(item, lang);
      const whyFull = highlight
        ? `${highlight} · ${item.reason || "High seasonal demand"}`
        : (item.reason || "High seasonal demand");
      rBox.innerHTML =
        `<strong>Why suggested:</strong> ${escapeHtml(whyFull)} ` +
        `(Est. <strong>${Number(item.expected_units || 0).toFixed(0)} pcs</strong> demand).` +
        (wtb ? `<div style="margin-top:3px"><strong>When to buy:</strong> ${escapeHtml(wtb)}</div>` : "") +
        `<div style="margin-top:3px;font-size:12px">You can edit any price or qty below.</div>`;
    }

    if (quickAddModal) quickAddModal.show();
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
    const lang = storeLang();

    $("chartTitle").textContent =
      lang === "ceb"
        ? `${product.name} — ${horizon} ka adlaw nga tagna`
        : lang === "tl"
          ? `${product.name} — ${horizon} araw na hula sa benta`
          : `${product.name} — ${horizon}-day demand forecast`;
    const fsnKey = data.fsn?.fsn || product.fsn;
    const fsnLbl = data.fsn?.fsn_label || product.fsn_label;
    const fsnEl = $("prodFsnBadge");
    if (fsnEl) fsnEl.innerHTML = fsnBadgeHtml(fsnKey, fsnLbl);
    const trEl = $("prodTrendBadge");
    if (trEl) {
      trEl.innerHTML = trendBadgeHtml(
        data.fsn?.trend_pct ?? product.trend_pct,
        data.fsn?.is_new_sales ?? product.is_new_sales,
        {
          recentUnits: data.fsn?.recent_14d_units ?? product.recent_14d_units,
          priorUnits: data.fsn?.prior_14d_units ?? product.prior_14d_units,
          mode: "product",
        }
      );
    }

    if (model?.loaded) {
      const acc = Math.max(0, Math.min(99, 100 - Number(model.mape || 0))).toFixed(0);
      const mLabel = lang === "ceb" ? `Mga ~${acc}% tukma` : lang === "tl" ? `Tinatayang ~${acc}% tama` : `Est. ~${acc}% accuracy`;
      $("modelInfo").innerHTML = `${escapeHtml(mLabel)}${infoTipHtml(`ML Model: ${model.model} · Avg error (MAPE): ${model.mape}%`)}`;
    } else {
      $("modelInfo").textContent = lang === "ceb" ? "Simple nga banabana" : lang === "tl" ? "Simpleng pagtataya" : "Simple average mode";
    }

    // KPIs (days & quantities rounded to whole numbers; peso keeps decimals)
    const avgRounded = Math.round(Number(restock.avg_daily || 0));
    $("kpiDemand").textContent = fmtUnits(total_predicted);
    $("kpiDemandFoot").textContent =
      lang === "ceb"
        ? `~${avgRounded} buok/adlaw · sunod ${horizon} ka adlaw`
        : lang === "tl"
          ? `~${avgRounded} piraso/araw · susunod na ${horizon} araw`
          : `~${avgRounded} / day avg · next ${horizon} days`;

    $("kpiStock").textContent = fmtUnits(product.stock);
    $("kpiStockFoot").textContent = `${product.category || "General"} · ${fmtDaysWhole(product.lead_time_days)} lead`;

    const stockWhole = Math.max(0, Math.round(Number(product.stock || 0)));
    const hasStock = stockWhole > 0;
    const buyQty = Math.max(0, Math.round(Number(restock.suggested_quantity || 0)));
    const isPaused = Boolean(restock.restock_paused) || restock.restock_action === "pause_buying";
    $("kpiSuggested").innerHTML = buyQty === 0
      ? (isPaused
          ? pausedBadgeHtml(stockWhole)
          : `<span class="badge-x bg-low">${escapeHtml(t("enough_stock"))}</span>`)
      : fmtUnits(buyQty);
    $("kpiSuggestedFoot").textContent = isPaused && buyQty === 0
      ? (hasStock
          ? (lang === "ceb"
              ? "Ibaligya una pinaagi sa promo o combo"
              : lang === "tl"
                ? "Ibenta muna gamit ang promo o combo"
                : "Clear current stock via promo or combo first")
          : (lang === "ceb"
              ? "Hulata ang halin — 0 na ang stock"
              : lang === "tl"
                ? "Hintayin ang benta — 0 na ang stock"
                : "Wait for demand — 0 stock on shelf"))
      : `${lang === "ceb" ? "Puhunan:" : lang === "tl" ? "Puhunan:" : "Capital needed:"} ${peso(restock.capital_needed)}`;

    const runway = restock.days_until_stockout;
    $("kpiRunway").textContent = fmtRunway(runway, stockWhole);
    const statusTxt = isPaused
      ? (!hasStock
          ? (lang === "ceb" ? "Hinay o walay bag-ong halin" : lang === "tl" ? "Mahina o walang kamakailang benta" : "Low or no recent sales")
          : restock.expiring_soon
            ? (lang === "ceb" ? "Hapit ma-expire · Ibaligya una" : lang === "tl" ? "Malapit ma-expire · Ibenta muna" : "Expiring soon · Clear first")
            : (lang === "ceb" ? "Gipugngan una ang pagpalit" : lang === "tl" ? "Pansamantalang itinigil ang pagbili" : "Reordering paused"))
      : !hasStock
        ? (buyQty > 0
            ? (lang === "ceb" ? "Palit dayon · hurot na ang stock" : lang === "tl" ? "Bilhin agad · ubos na ang stock" : "Order immediately · 0 stock left")
            : t("status_out_stock"))
        : restock.urgency === "critical"
          ? (lang === "ceb" ? "Palit dayon" : lang === "tl" ? "Bilhin agad" : "Order immediately")
          : restock.urgency === "high"
            ? (lang === "ceb" ? "Restock sa dili madugay" : lang === "tl" ? "Mag-restock na malapit" : "Restock soon")
            : (lang === "ceb" ? "Sakto pa ang stock" : lang === "tl" ? "Maayos pa ang stock" : "Stock looks healthy");
    $("kpiRunwayFoot").innerHTML = isPaused
      ? `${pausedBadgeHtml(stockWhole)} ${escapeHtml(statusTxt)}`
      : `<span class="badge-x bg-${escapeHtml(restock.urgency)}">${escapeHtml(urgencyLocalized(restock.urgency))}</span> ${escapeHtml(statusTxt)}`;

    const prodHead = $("prodHeadline");
    if (prodHead) {
      const pDecline = Boolean(product.is_declining) || Number(product.trend_pct || 0) <= -5;
      prodHead.className = `chart-headline${(pDecline || isPaused) ? " is-decline" : ""}`;
      prodHead.textContent = isPaused
        ? (hasStock
            ? (lang === "ceb"
                ? `Gipugngan una ang pag-order sa ${product.name} — ibaligya o i-promo una ang nahibilin nga stock.`
                : lang === "tl"
                  ? `Pansamantalang itinigil ang pag-order ng ${product.name} — ubusin muna gamit ang promo o combo.`
                  : `Hold reordering ${product.name} for now — focus on clearing current stock via promo or combo first.`)
            : (lang === "ceb"
                ? `Gipugngan una ang pag-order sa ${product.name} — hinay pa ang halin ug 0 na ang stock sa estante.`
                : lang === "tl"
                  ? `Pansamantalang itinigil ang pag-order ng ${product.name} — mahina pa ang benta at 0 na ang stock.`
                  : `Hold reordering ${product.name} for now — demand is currently low and shelf stock is 0.`))
        : pDecline
          ? (lang === "ceb"
              ? `Hinay ang halin sa ${product.name} karon — bantayi ang stock ug ayaw palabig order sa sunod ${horizon} ka adlaw.`
              : lang === "tl"
                ? `Humina ang benta ng ${product.name} kamakailan — mag-ingat sa pag-order sa susunod na ${horizon} araw.`
                : `${product.name} slowed down recently — order only what you need for the next ${horizon} days.`)
          : buyQty > 0
            ? (lang === "ceb"
                ? `Gilauman nga mahalin ang ${fmtUnits(total_predicted)} sa sunod ${horizon} ka adlaw — palit og +${buyQty} aron dili mahutdan.`
                : lang === "tl"
                  ? `Inaasahang mabebenta ang ${fmtUnits(total_predicted)} sa susunod na ${horizon} araw — magdagdag ng +${buyQty}.`
                  : `Expect about ${fmtUnits(total_predicted)} to sell over the next ${horizon} days — plan to buy +${buyQty}.`)
            : (lang === "ceb"
                ? `Sakto ang imong stock sa ${product.name} para sa sunod ${horizon} ka adlaw.`
                : lang === "tl"
                  ? `Sapat pa ang stock ng ${product.name} para sa susunod na ${horizon} araw.`
                  : `Your current stock covers expected ${product.name} sales for the next ${horizon} days.`);
    }

    renderChart(history, forecast, product, restock);
    renderTable(forecast, Number(product.sell_price || 0));
  }

  function renderChart(history, forecast, product = {}, restock = {}) {
    const ctx = $("forecastChart");
    if (!ctx) return;

    const trendPct = Number(product.trend_pct || 0);
    const isDeclining = Boolean(product.is_declining) || trendPct <= -5;
    const fcColor = isDeclining ? "#dc2626" : "#0e9f9f";
    const bandBg = isDeclining ? "rgba(220,38,38,.12)" : "rgba(14,159,159,.14)";
    const bandBorder = isDeclining ? "rgba(220,38,38,.24)" : "rgba(14,159,159,.22)";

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
            label: storeLang() === "ceb" ? "Posibleng Taas nga Halin" : storeLang() === "tl" ? "Posibleng Mataas na Benta" : "Possible Busy-Day High",
            data: upperData,
            borderColor: bandBorder,
            backgroundColor: bandBg,
            borderWidth: 1,
            borderDash: [3, 3],
            pointRadius: 0,
            tension: 0.3,
            fill: "+1",
          },
          {
            label: "Lower bound (80%)",
            data: lowerData,
            borderColor: bandBorder,
            backgroundColor: "transparent",
            borderWidth: 1,
            borderDash: [3, 3],
            pointRadius: 0,
            tension: 0.3,
            fill: false,
          },
          {
            label: storeLang() === "ceb" ? "Miaging Halin (30d)" : storeLang() === "tl" ? "Nakaraang Benta (30d)" : "Past Sales (30d)",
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
            label: storeLang() === "ceb" ? `Gilauman (${horizon}d)` : storeLang() === "tl" ? `Inaasahan (${horizon}d)` : `Expected Sales (${horizon}d)`,
            data: predictedData,
            borderColor: fcColor,
            backgroundColor: fcColor,
            borderWidth: 2.6,
            pointRadius: 3,
            pointBackgroundColor: fcColor,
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
                const tag = c.datasetIndex === 2 && c.dataIndex === anomalyIdx ? " (Unusual day)" : "";
                return `${c.dataset.label}: ${Math.round(Number(c.parsed.y))} pcs${tag}`;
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
            ticks: { font: { size: 11 }, precision: 0 },
            title: { display: true, text: storeLang() === "ceb" ? "Piraso Nahalin / Adlaw" : storeLang() === "tl" ? "Piraso Nabenta / Araw" : "Items Sold / Day", font: { size: 11 } },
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

    const noteEl = $("prodChartNote");
    if (noteEl) {
      const l = storeLang();
      const avgR = Math.round(Number(restock.avg_daily || 0));
      const isPaused = Boolean(restock.restock_paused) || restock.restock_action === "pause_buying";
      const dropPct = Math.abs(trendPct).toFixed(0);
      const uRec = Math.round(Number(product.recent_14d_units ?? 0));
      const uPri = Math.round(Number(product.prior_14d_units ?? 0));
      const isGrowProd = !isDeclining && trendPct >= 5;
      noteEl.style.display = "block";
      noteEl.className = `chart-note-strip ${isDeclining ? "is-decline" : isGrowProd ? "is-growth" : ""}`;
      if (isDeclining && isPaused) {
        const hasStockNote = Math.round(Number(product.stock || 0)) > 0;
        noteEl.innerHTML = hasStockNote
          ? (l === "ceb"
              ? `<strong>Nganong niubos (-${dropPct}% sa miaging 2 ka semana):</strong> <strong>${uRec} pcs</strong> na lang ang nahalin kumpara sa <strong>${uPri} pcs</strong> sa naunang 2 ka semana (asul nga linya). Ayaw una pag-order — ibaligya una pinaagi sa promo o combo sa Dashboard.`
              : l === "tl"
                ? `<strong>Bakit bumaba (-${dropPct}% sa nakaraang 2 linggo):</strong> <strong>${uRec} pcs</strong> na lang ang nabenta kumpara sa <strong>${uPri} pcs</strong> sa naunang 2 linggo (asul na linya). Huwag munang mag-order — ibenta muna gamit ang promo o combo sa Dashboard.`
                : `<strong>Why it dropped (-${dropPct}% in past 2 weeks):</strong> Only <strong>${uRec} pcs</strong> sold vs. <strong>${uPri} pcs</strong> in the prior 2 weeks (navy line). Wait before ordering more — clear stock with a promo or combo on the Dashboard first.`)
          : (l === "ceb"
              ? `<strong>Nganong niubos (-${dropPct}% sa miaging 2 ka semana):</strong> <strong>${uRec} pcs</strong> na lang ang nahalin kumpara sa <strong>${uPri} pcs</strong> sa naunang 2 ka semana (asul nga linya). Hurot na ang stock karon — hulata usa kon mobalik ang panginahanglan.`
              : l === "tl"
                ? `<strong>Bakit bumaba (-${dropPct}% sa nakaraang 2 linggo):</strong> <strong>${uRec} pcs</strong> na lang ang nabenta kumpara sa <strong>${uPri} pcs</strong> sa naunang 2 linggo (asul na linya). Ubos na ang stock ngayon — hintayin muna kung babalik ang benta bago umorder.`
                : `<strong>Why it dropped (-${dropPct}% in past 2 weeks):</strong> Only <strong>${uRec} pcs</strong> sold vs. <strong>${uPri} pcs</strong> in the prior 2 weeks (navy line). Shelf stock is 0 — wait for customer demand before ordering again.`);
      } else if (isDeclining) {
        noteEl.innerHTML = l === "ceb"
          ? `<strong>Nganong niubos (-${dropPct}% sa asul nga linya):</strong> <strong>${uRec} pcs</strong> ra ang nahalin sa miaging 2 ka semana vs. <strong>${uPri} pcs</strong> sa una. Ang puwa nga linya mao ang tagna sa sunod ${horizon} ka adlaw (~${avgR} pcs/adlaw) — pag-order lang og sakto.`
          : l === "tl"
            ? `<strong>Bakit bumaba (-${dropPct}% sa asul na linya):</strong> <strong>${uRec} pcs</strong> lang ang nabenta sa nakaraang 2 linggo vs. <strong>${uPri} pcs</strong> dati. Ang pulang linya ay hula para sa susunod na ${horizon} araw (~${avgR} pcs/araw) — mag-order lang ng saktong kailangan.`
            : `<strong>Why it dropped (-${dropPct}% on navy line):</strong> Only <strong>${uRec} pcs</strong> sold in the past 2 weeks vs. <strong>${uPri} pcs</strong> earlier. The red line shows expected demand for the next ${horizon} days (~${avgR} pcs/day) — order only what you need.`;
      } else if (isGrowProd) {
        const upReason = Boolean(product.is_new_sales)
          ? (l === "ceb"
              ? `<strong>Nganong nisaka:</strong> Bag-ong halin — <strong>${uRec} pcs</strong> ang nahalin sa miaging 2 ka semana (gikan 0 sa una).`
              : l === "tl"
                ? `<strong>Bakit tumaas:</strong> Bagong benta — <strong>${uRec} pcs</strong> ang nabenta sa nakaraang 2 linggo (mula 0 dati).`
                : `<strong>Why it went up:</strong> New recent sales — <strong>${uRec} pcs</strong> sold in the past 2 weeks (up from 0 earlier).`)
          : (l === "ceb"
              ? `<strong>Nganong nisaka (+${dropPct}%):</strong> Mas daghan ang nahalin sa miaging 2 ka semana (<strong>${uRec} pcs</strong>) kumpara sa naunang 2 ka semana (<strong>${uPri} pcs</strong>).`
              : l === "tl"
                ? `<strong>Bakit tumaas (+${dropPct}%):</strong> Mas marami ang nabenta sa nakaraang 2 linggo (<strong>${uRec} pcs</strong>) kumpara sa naunang 2 linggo (<strong>${uPri} pcs</strong>).`
                : `<strong>Why it went up (+${dropPct}%):</strong> More pieces sold in the past 2 weeks (<strong>${uRec} pcs</strong>) vs. the prior 2 weeks (<strong>${uPri} pcs</strong>).`);
        noteEl.innerHTML = l === "ceb"
          ? `${upReason} Teal = gilauman (~${avgR} pcs/adlaw).`
          : l === "tl"
            ? `${upReason} Teal = inaasahan (~${avgR} pcs/araw).`
            : `${upReason} Teal line = expected demand (~${avgR} pcs/day).`;
      } else {
        noteEl.innerHTML = l === "ceb"
          ? `<strong>Giya:</strong> Asul = tinuod nga nahalin kada adlaw; teal = gilauman (~${avgR} pcs/adlaw); landong = posibleng kusog nga adlaw.`
          : l === "tl"
            ? `<strong>Gabay:</strong> Asul = totoong nabenta araw-araw; teal = inaasahan (~${avgR} pcs/araw); lilim = posibleng malakas na araw.`
            : `<strong>Easy Guide:</strong> Navy line = actual pieces sold per day; teal line = expected daily sales (~${avgR} pcs/day); shaded area = possible busy days.`;
      }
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
          <td class="num text-end"><strong>${Math.round(f.predicted)}</strong></td>
          <td class="num text-end" style="color:var(--muted)">${Math.round(f.lower)} – ${Math.round(f.upper)}</td>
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
      loadOverview();
      loadForecast();
    });
  });

  $("occasionSelect")?.addEventListener("change", (e) => {
    selectedMonth = Number(e.target.value || 0);
    loadOverview();
  });

  $("seasonalCsvBtn")?.addEventListener("click", () => {
    const items = getFilteredSeasonalItems();
    if (!items.length) return toast("No seasonal products to export.");
    const lang = storeLang();
    const mName = latestOverview?.seasonal?.occasion?.month_name || "NextMonth";
    downloadCsv(
      `seasonal_products_${mName.toLowerCase()}.csv`,
      ["Product", "Category", "Status / Speed", "Stock On Hand", "Expected Units", "Est. Revenue (PHP)", "Suggested Order", "When to Buy", "Why Suggested"],
      items.map((x) => {
        const highlight = datasetBasisText(x, lang);
        const why = highlight ? `${highlight} · ${x.reason || ""}` : (x.reason || "");
        return [
          x.name,
          x.category || "General",
          x.fsn_label || x.fsn,
          x.in_inventory === false ? "Not in store" : x.stock,
          Math.round(Number(x.expected_units || 0)),
          Number(x.expected_revenue || 0).toFixed(2),
          Math.max(0, Math.round(Number(x.suggested_order || 0))),
          whenToBuyText(x, lang),
          why,
        ];
      })
    );
  });

  $("seasonalPrintBtn")?.addEventListener("click", () => {
    const items = getFilteredSeasonalItems();
    if (!items.length) return toast("No seasonal products to print.");
    const lang = storeLang();
    const occ = latestOverview?.seasonal?.occasion || {};
    const sum = latestOverview?.seasonal?.summary || {};
    const chartImg = overviewChart?.toBase64Image ? overviewChart.toBase64Image("image/png", 1.0) : "";
    printReport({
      title: `Seasonal Demand Forecast — ${occ.month_name || "Next Month"} (${occ.occasion_name || ""})`,
      subtitle: `30-Day Seasonal Outlook | Peak Category: ${sum.peak_category || "General"}`,
      summary: [
        { label: "Expected Store Units", value: `${Math.round(Number(sum.total_expected_units || 0)).toLocaleString()} units` },
        { label: "Projected Revenue", value: peso(sum.total_expected_revenue || 0) },
        { label: "Restock Budget Needed", value: peso(sum.total_capital_needed || 0) },
      ],
      chartTitle: "Store-Wide Historical & Expected Daily Demand",
      chartImage: chartImg,
      columns: [
        { label: "Product" },
        { label: "Category" },
        { label: "Status / Speed" },
        { label: "Stock", align: "end" },
        { label: "Exp. Units", align: "end" },
        { label: "Est. Revenue", align: "end" },
        { label: "Order Qty", align: "end" },
        { label: "When to Buy" },
        { label: "Why Suggested" },
      ],
      rows: items.map((x) => {
        const dsB = datasetBasisText(x, lang);
        const why = dsB ? `${dsB} — ${x.reason || ""}` : (x.reason || "");
        return [
          x.name,
          x.category || "General",
          x.fsn_label || x.fsn,
          x.in_inventory === false ? "New" : Math.round(x.stock),
          Math.round(Number(x.expected_units || 0)),
          peso(x.expected_revenue || 0),
          x.suggested_order > 0 ? `+${Math.round(x.suggested_order)}` : "Enough stock",
          whenToBuyText(x, lang),
          why,
        ];
      }),
    });
  });

  document.querySelectorAll("[data-sfilter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      seasonalFilter = btn.dataset.sfilter || "all";
      document.querySelectorAll("[data-sfilter]").forEach((b) => {
        b.classList.toggle("active", b.dataset.sfilter === seasonalFilter);
      });
      renderSeasonalTable(latestOverview?.seasonal?.products || []);
    });
  });

  $("seasonalBody")?.addEventListener("click", (e) => {
    const addBtn = e.target.closest("[data-sugg-idx]");
    if (addBtn) {
      const rows = getFilteredSeasonalItems();
      const item = rows[Number(addBtn.dataset.suggIdx)];
      if (item) openQuickAddModal(item);
      return;
    }
    const viewBtn = e.target.closest("[data-view-pid]");
    if (viewBtn) {
      const pid = viewBtn.dataset.viewPid;
      if (pid) {
        selectProduct(pid);
        $("prodPicker")?.scrollIntoView({ behavior: "smooth", block: "center" });
      }
    }
  });

  $("quickAddForm")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const btn = $("qaSubmitBtn");
    const name = $("qaName").value.trim();
    const category = $("qaCategory").value || "General";
    const cost_price = Number($("qaCost").value || 0);
    const sell_price = Number($("qaPrice").value || 0);
    const stock = Math.max(0, parseInt($("qaStock").value || "0", 10));
    const lead_time_days = Math.max(0, parseInt($("qaLead").value || "3", 10));
    const expiration_date = ($("qaExpiration").value || "").trim() || null;

    if (name.length < 2) return toast("Please enter a valid product name.");
    if (sell_price < 0 || cost_price < 0) return toast("Prices cannot be negative.");

    btn.disabled = true;
    const origHtml = btn.innerHTML;
    btn.innerHTML = "Saving…";
    try {
      const created = await api("/api/products", {
        method: "POST",
        body: { name, category, cost_price, sell_price, stock, lead_time_days, expiration_date },
      });
      if (quickAddModal) quickAddModal.hide();
      toast(`${name} added to your inventory!`, "success");

      // Reload products picker + seasonal recommendations cleanly
      overviewCache.clear();
      cache.clear();
      const prodRes = await api("/api/products");
      products = (prodRes.products || []).map((p) => ({
        ...p,
        _search: `${p.name || ""} ${p.category || ""}`.toLowerCase(),
      }));
      if (created?.product?.id) {
        selectedId = String(created.product.id);
      }
      syncPickerLabel();
      await Promise.all([loadOverview(true), loadForecast(true)]);
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = origHtml;
    }
  });

  $("refreshBtn").addEventListener("click", () => {
    loadOverview(true);
    loadForecast(true);
  });

  window.addEventListener("sarisen:langchange", () => {
    if (latestOverview) renderOverview(latestOverview);
    const cached = cache.get(`${selectedId}:${horizon}`);
    if (cached) render(cached);
  });

  init();
})();
