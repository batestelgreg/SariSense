/* Sales page script for tap-to-sell recording, sales history filters, undo, and CSV export. */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  const PROD_PAGE_SIZE = 12;
  let products = [];
  let activeCombos = [];
  let salesRows = [];
  let salesSummary = { transactions: 0, total_units: 0, total_revenue: 0 };
  let selectedId = null;
  let searchTerm = "";
  let prodPage = 1;
  let histMode = "7";
  let histQuery = "";
  let histSeq = 0;

  async function loadProducts() {
    try {
      const [prodRes, promoRes] = await Promise.all([
        api("/api/products"),
        api("/api/promotions").catch(() => ({ active_combos: [] })),
      ]);
      products = prodRes.products || [];
      activeCombos = promoRes.active_combos || [];
      renderActiveCombos();
      renderGrid();
      syncSelectedLabel();
    } catch (e) {
      toast(e.message);
    }
  }

  function renderActiveCombos() {
    const wrap = $("activeCombosWrap");
    const grid = $("comboGrid");
    if (!wrap || !grid) return;
    if (!activeCombos.length) {
      wrap.style.display = "none";
      grid.innerHTML = "";
      return;
    }
    wrap.style.display = "block";
    const lang = storeLang();
    grid.innerHTML = activeCombos
      .map((c) => {
        const s1 = Number(c.primary_stock || 0);
        const s2 = Number(c.secondary_stock || 0);
        const out = s1 < 1 || s2 < 1;
        const savings = Math.max(0, Number(c.original_price || 0) - Number(c.promo_price || 0));
        const tapHint = out
          ? (lang === "ceb" ? "Walay stock ang usa" : lang === "tl" ? "Kulang ang stock" : "Out of stock")
          : (lang === "ceb" ? "Pindota para ibaligya" : lang === "tl" ? "I-tap para ibenta" : "Tap to sell 1 combo");
        return `
        <button type="button" class="combo-card" data-promo-id="${escapeHtml(c.id)}" ${out ? "disabled" : ""}>
          <div>
            <div class="combo-card-title">${escapeHtml(c.primary_name || "")} + ${escapeHtml(c.secondary_name || "")}</div>
            <div class="combo-card-meta">${escapeHtml(c.primary_name || "")}: ${s1} · ${escapeHtml(c.secondary_name || "")}: ${s2} · ${Math.max(1, Number(c.days_remaining || 7))}d left</div>
          </div>
          <div class="combo-card-foot">
            <div>
              <span class="prod-price-old">${peso(c.original_price)}</span>
              <span class="combo-card-price">${peso(c.promo_price)}</span>
            </div>
            <span class="badge-x ${out ? "bg-critical" : "bg-low"}">${escapeHtml(tapHint)}${!out && savings >= 1 ? ` (-${peso(savings)})` : ""}</span>
          </div>
        </button>`;
      })
      .join("");
  }

  function syncSelectedLabel() {
    const p = products.find((x) => x.id === selectedId);
    if (!p) {
      selectedId = null;
      $("selectedName").textContent = t("sales_sel_none");
      $("selectedName").style.color = "#667085";
      return;
    }
    const hasPromo = p.promo_price !== null && p.promo_price !== undefined && Number(p.promo_price) < Number(p.sell_price);
    $("selectedName").textContent = hasPromo
      ? `${p.name} (Stock: ${p.stock} · PROMO ${peso(p.promo_price)}, reg ${peso(p.sell_price)})`
      : `${p.name} (Stock: ${p.stock})`;
    $("selectedName").style.color = "var(--ink)";
  }

  function renderGrid() {
    const grid = $("prodGrid");
    const pager = $("prodGridPager");
    const q = searchTerm.trim().toLowerCase();
    const list = q
      ? products.filter((p) =>
          p.name.toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q)
        )
      : products;

    if (!products.length) {
      grid.innerHTML = `<div class="empty">No active products yet. <a href="inventory.html" style="color:var(--accent);font-weight:600">Add products in Inventory</a>.</div>`;
      if (pager) { pager.hidden = true; pager.innerHTML = ""; }
      return;
    }
    if (!list.length) {
      grid.innerHTML = `<div class="empty">No products match "${escapeHtml(searchTerm)}".</div>`;
      if (pager) { pager.hidden = true; pager.innerHTML = ""; }
      return;
    }

    prodPage = renderPagination(pager, list.length, PROD_PAGE_SIZE, prodPage, (nextPage) => {
      prodPage = nextPage;
      renderGrid();
    });
    const startIdx = (prodPage - 1) * PROD_PAGE_SIZE;
    const pageItems = list.slice(startIdx, startIdx + PROD_PAGE_SIZE);

    grid.innerHTML = pageItems
      .map((p) => {
        const exp = getExpirationStatus(p.expiration_date);
        const hasPromo = p.promo_price !== null && p.promo_price !== undefined && Number(p.promo_price) < Number(p.sell_price);
        const expTag =
          exp.state === "expired"
            ? `<span class="prod-exp-tag is-expired">Expired</span>`
            : exp.state === "soon"
              ? `<span class="prod-exp-tag is-soon">Exp ${escapeHtml(exp.sub)}</span>`
              : "";
        const priceHtml = hasPromo
          ? `<span class="prod-price-old">${peso(p.sell_price)}</span>${peso(p.promo_price)}`
          : peso(p.sell_price);
        return `
        <button type="button" class="prod-btn ${p.id === selectedId ? "selected" : ""} ${hasPromo ? "is-promo" : ""}"
                data-id="${escapeHtml(p.id)}">
          <div class="prod-name">${escapeHtml(p.name)}${hasPromo ? `<span class="prod-promo-badge">${escapeHtml(t("promo_badge"))}</span>` : ""}</div>
          <div class="prod-meta">Stock: ${p.stock}${expTag ? " " + expTag : ""}</div>
          <div class="prod-price">${priceHtml}</div>
        </button>`;
      })
      .join("");
  }

  $("comboGrid")?.addEventListener("click", async (e) => {
    const card = e.target.closest(".combo-card[data-promo-id]");
    if (!card || card.disabled) return;
    card.disabled = true;
    try {
      const res = await api("/api/sales/combo", {
        method: "POST",
        body: { promo_id: card.dataset.promoId, quantity: 1 },
      });
      if (typeof res?.unverified_alerts === "number") {
        setAlertBadgeCount(res.unverified_alerts);
      }
      toast(`Combo sold: ${res.title} (${peso(res.total_amount)})`, "success");
      await Promise.all([loadProducts(), loadRecent()]);
    } catch (err) {
      toast(err.message);
      card.disabled = false;
    }
  });

  $("prodGrid").addEventListener("click", (e) => {
    const btn = e.target.closest(".prod-btn[data-id]");
    if (!btn) return;
    selectedId = btn.dataset.id;
    renderGrid();
    syncSelectedLabel();
    $("sellQty").focus();
  });

  $("prodSearch").addEventListener("input", (e) => {
    searchTerm = e.target.value;
    prodPage = 1;
    renderGrid();
  });

  $("saleForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!selectedId) {
      toast("Select a product first.");
      return;
    }
    const qty = parseInt($("sellQty").value || "0", 10);
    if (!qty || qty <= 0) {
      toast("Enter a quantity greater than zero.");
      return;
    }

    const btn = $("sellBtn");
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      const res = await api("/api/sales", {
        method: "POST",
        body: { product_id: selectedId, quantity: qty },
      });
      const item = products.find((p) => p.id === selectedId);
      if (item) {
        item.stock = typeof res?.new_stock === "number" ? res.new_stock : Math.max(0, item.stock - qty);
        activeCombos.forEach((c) => {
          if (c.primary_product_id === item.id) c.primary_stock = item.stock;
          if (c.secondary_product_id === item.id) c.secondary_stock = item.stock;
        });
      }
      if (typeof res?.unverified_alerts === "number") {
        setAlertBadgeCount(res.unverified_alerts);
      }
      if (res?.applied_promo) {
        toast(`Recorded ${qty} item(s) at PROMO price ${peso(res.applied_promo.promo_price)}!`, "success");
      } else if (res?.new_alerts > 0) {
        toast(`Recorded ${qty} item(s) — ${res.new_alerts} unusual sales alert(s) flagged.`, "success");
      } else if (res?.oversold) {
        toast(`Recorded ${qty} item(s). Stock exceeded available count and is now 0.`, "success");
      } else {
        toast(`Recorded ${qty} item(s).`, "success");
      }
      $("sellQty").value = 1;
      renderActiveCombos();
      renderGrid();
      syncSelectedLabel();
      await loadRecent();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = `<i class="bi bi-check2-circle"></i> Record sale`;
    }
  });

  function paintRangeButtons() {
    document.querySelectorAll("[data-hist-days]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.histDays === histMode);
    });
    const wrap = $("customRangeWrap");
    if (wrap) {
      wrap.style.setProperty("display", histMode === "custom" ? "flex" : "none", "important");
    }
  }

  async function loadRecent() {
    const seq = ++histSeq;
    const qs = new URLSearchParams({ limit: "300" });
    if (histMode === "custom") {
      const s = $("histStart").value;
      const e = $("histEnd").value;
      if (s) qs.set("start", s);
      if (e) qs.set("end", e);
    } else {
      qs.set("days", histMode);
    }
    if (histQuery.trim()) qs.set("q", histQuery.trim());

    try {
      const res = await api(`/api/sales?${qs.toString()}`);
      if (seq !== histSeq) return;
      salesRows = res.sales || [];
      const sum = res.summary || {};
      const tx = sum.transactions ?? salesRows.length;
      const units = sum.total_units ?? salesRows.reduce((a, r) => a + Number(r.quantity || 0), 0);
      const rev = sum.total_revenue ?? salesRows.reduce((a, r) => a + Number(r.quantity || 0) * Number(r.unit_price || 0), 0);
      salesSummary = { transactions: tx, total_units: units, total_revenue: rev };
      $("histSummary").textContent = `${tx} sale${tx === 1 ? "" : "s"} · ${units} units · ${peso(rev)}`;

      const body = $("recentBody");
      if (!salesRows.length) {
        body.innerHTML = `<tr><td colspan="5"><div class="empty">No matching sales found in this period.</div></td></tr>`;
        return;
      }
      body.innerHTML = salesRows
        .map(
          (s) => `
          <tr>
            <td style="white-space:nowrap;font-size:12.5px;color:var(--muted)">${escapeHtml(formatSaleDate(s.sold_at, s.created_at))}</td>
            <td>${escapeHtml(s.product_name)}</td>
            <td class="num text-end">${s.quantity}</td>
            <td class="num text-end">${peso(s.quantity * s.unit_price)}</td>
            <td class="text-end" style="white-space:nowrap">
              ${
                s.can_undo !== false
                  ? `<button type="button" class="btn-x btn-ghost-x btn-xs-x" data-undo-sale="${escapeHtml(s.id)}" title="Undo sale and restore stock" aria-label="Undo sale"><i class="bi bi-arrow-counterclockwise"></i></button>`
                  : ""
              }
            </td>
          </tr>`
        )
        .join("");
    } catch (e) {
      if (seq === histSeq) toast(e.message);
    }
  }

  $("recentBody").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-undo-sale]");
    if (!btn) return;
    btn.disabled = true;
    try {
      const res = await api(`/api/sales/${encodeURIComponent(btn.dataset.undoSale)}`, { method: "DELETE" });
      const item = products.find((p) => p.id === res.product_id);
      if (item && typeof res.new_stock === "number") {
        item.stock = res.new_stock;
        renderGrid();
        syncSelectedLabel();
      }
      toast(`Undid sale and restored ${res.restored_quantity} unit(s) to stock.`, "success");
      await loadRecent();
    } catch (err) {
      toast(err.message);
      btn.disabled = false;
    }
  });

  document.querySelectorAll("[data-hist-days]").forEach((btn) => {
    btn.addEventListener("click", () => {
      histMode = btn.dataset.histDays;
      if (histMode === "custom" && !$("histStart").value) {
        $("histStart").value = phIsoDaysAgo(30);
        $("histEnd").value = phIsoToday();
      }
      paintRangeButtons();
      if (histMode !== "custom") loadRecent();
    });
  });

  $("applyRangeBtn")?.addEventListener("click", loadRecent);

  let searchTimer = null;
  $("histSearch")?.addEventListener("input", (e) => {
    histQuery = e.target.value;
    clearTimeout(searchTimer);
    searchTimer = setTimeout(loadRecent, 220);
  });

  function salesPeriodLabel() {
    const base =
      histMode === "custom"
        ? `${prettyDateFull($("histStart").value)} – ${prettyDateFull($("histEnd").value)}`
        : `Last ${histMode} days`;
    const q = histQuery.trim();
    return q ? `${base} · Search: "${q}"` : base;
  }

  $("printSalesBtn")?.addEventListener("click", () => {
    if (!salesRows.length) {
      toast("No sales rows to print.");
      return;
    }
    printReport({
      title: "Sales History Report",
      subtitle: salesPeriodLabel(),
      summary: [
        { label: "Transactions", value: String(salesSummary.transactions) },
        { label: "Total Units Sold", value: String(salesSummary.total_units) },
        { label: "Total Revenue", value: peso(salesSummary.total_revenue) },
      ],
      columns: [
        { label: "Date & Time (PH)" },
        { label: "Product" },
        { label: "Category" },
        { label: "Qty", align: "end" },
        { label: "Unit Price", align: "end" },
        { label: "Amount", align: "end" },
      ],
      rows: salesRows.map((s) => [
        formatSaleDate(s.sold_at, s.created_at),
        s.product_name,
        s.category || "General",
        s.quantity,
        peso(s.unit_price),
        peso(Number(s.quantity || 0) * Number(s.unit_price || 0)),
      ]),
    });
  });

  $("exportSalesBtn")?.addEventListener("click", () => {
    if (!salesRows.length) {
      toast("No sales rows to export.");
      return;
    }
    const headers = ["Date & Time (PH)", "Product", "Category", "Quantity", "Unit Price (PHP)", "Total Amount (PHP)"];
    const rows = salesRows.map((s) => [
      csvSaleDate(s.sold_at, s.created_at),
      s.product_name,
      s.category || "General",
      s.quantity,
      Number(s.unit_price || 0).toFixed(2),
      (Number(s.quantity || 0) * Number(s.unit_price || 0)).toFixed(2),
    ]);
    downloadCsv(`sarisense-sales-${histMode}-${phIsoToday()}.csv`, headers, rows);
    toast(`Exported ${salesRows.length} sale record(s) to CSV.`, "success");
  });

  $("histStart").value = phIsoDaysAgo(30);
  $("histEnd").value = phIsoToday();
  window.addEventListener("sarisen:langchange", () => {
    renderActiveCombos();
    renderGrid();
    syncSelectedLabel();
  });
  paintRangeButtons();
  loadProducts();
  loadRecent();
})();
