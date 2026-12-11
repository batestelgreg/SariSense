/* Sales page script for tap-to-sell recording, sales history filters, undo, and CSV export. */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  const PROD_PAGE_SIZE = 12;
  let products = [];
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
      const res = await api("/api/products");
      products = res.products || [];
      renderGrid();
      syncSelectedLabel();
    } catch (e) {
      toast(e.message);
    }
  }

  function syncSelectedLabel() {
    const p = products.find((x) => x.id === selectedId);
    if (!p) {
      selectedId = null;
      $("selectedName").textContent = "Select a product";
      $("selectedName").style.color = "#667085";
      return;
    }
    $("selectedName").textContent = `${p.name} (Stock: ${p.stock})`;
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
        const expTag =
          exp.state === "expired"
            ? `<span class="prod-exp-tag is-expired">Expired</span>`
            : exp.state === "soon"
              ? `<span class="prod-exp-tag is-soon">Exp ${escapeHtml(exp.sub)}</span>`
              : "";
        return `
        <button type="button" class="prod-btn ${p.id === selectedId ? "selected" : ""}"
                data-id="${escapeHtml(p.id)}">
          <div class="prod-name">${escapeHtml(p.name)}</div>
          <div class="prod-meta">Stock: ${p.stock}${expTag ? " " + expTag : ""}</div>
          <div class="prod-price">${peso(p.sell_price)}</div>
        </button>`;
      })
      .join("");
  }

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
      }
      if (typeof res?.unverified_alerts === "number") {
        setAlertBadgeCount(res.unverified_alerts);
      }
      if (res?.new_alerts > 0) {
        toast(`Recorded ${qty} item(s) — ${res.new_alerts} unusual sales alert(s) flagged.`, "success");
      } else if (res?.oversold) {
        toast(`Recorded ${qty} item(s). Stock exceeded available count and is now 0.`, "success");
      } else {
        toast(`Recorded ${qty} item(s).`, "success");
      }
      $("sellQty").value = 1;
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
    renderGrid();
    syncSelectedLabel();
  });
  paintRangeButtons();
  loadProducts();
  loadRecent();
})();
