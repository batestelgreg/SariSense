/* Sales page script for tap-to-sell recording and recent transactions. */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  let products = [];
  let selectedId = null;
  let searchTerm = "";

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
    const q = searchTerm.trim().toLowerCase();
    const list = q
      ? products.filter((p) =>
          p.name.toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q)
        )
      : products;

    if (!products.length) {
      grid.innerHTML = `<div class="empty">No active products yet. <a href="inventory.html" style="color:var(--accent);font-weight:600">Add products in Inventory</a>.</div>`;
      return;
    }
    if (!list.length) {
      grid.innerHTML = `<div class="empty">No products match "${escapeHtml(searchTerm)}".</div>`;
      return;
    }

    grid.innerHTML = list
      .map(
        (p) => `
        <button type="button" class="prod-btn ${p.id === selectedId ? "selected" : ""}"
                data-id="${escapeHtml(p.id)}">
          <div class="prod-name">${escapeHtml(p.name)}</div>
          <div class="prod-meta">Stock: ${p.stock}</div>
          <div class="prod-price">${peso(p.sell_price)}</div>
        </button>`
      )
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

  async function loadRecent() {
    try {
      const res = await api("/api/sales?days=7");
      const rows = res.sales || [];
      const body = $("recentBody");
      if (!rows.length) {
        body.innerHTML = `<tr><td colspan="5"><div class="empty">No sales in the last 7 days.</div></td></tr>`;
        return;
      }
      body.innerHTML = rows
        .map(
          (s) => `
          <tr>
            <td>${prettyDate(s.sold_at)}</td>
            <td>${escapeHtml(s.product_name)}</td>
            <td class="num text-end">${s.quantity}</td>
            <td class="num text-end">${peso(s.quantity * s.unit_price)}</td>
            <td class="text-end" style="white-space:nowrap">
              <button type="button" class="btn-x btn-ghost-x btn-xs-x" data-undo-sale="${escapeHtml(s.id)}" title="Undo sale and restore stock" aria-label="Undo sale">
                <i class="bi bi-arrow-counterclockwise"></i>
              </button>
            </td>
          </tr>`
        )
        .join("");
    } catch (e) {
      toast(e.message);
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

  loadProducts();
  loadRecent();
})();
