/* ==================================================================
   Sales & Inventory page: record sales, add/restock/edit/toggle products
   ================================================================== */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  let products = [];
  let selectedId = null;
  let editingId = null;
  let restockingProduct = null;
  let deactivatingId = null;
  let searchTerm = "";

  const productModal = () => bootstrap.Modal.getOrCreateInstance($("productModal"));
  const restockModal = () => bootstrap.Modal.getOrCreateInstance($("restockModal"));
  const statusModal = () => bootstrap.Modal.getOrCreateInstance($("statusModal"));

  function sortProducts() {
    products.sort((a, b) => {
      if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  /* ---------------- products ---------------- */
  async function loadProducts() {
    try {
      const res = await api("/api/products?include_inactive=1");
      products = res.products || [];
      renderProducts();
    } catch (e) {
      toast(e.message);
    }
  }

  function renderProducts() {
    sortProducts();
    renderGrid();
    renderInventory();
    syncSelectedLabel();
  }

  function syncSelectedLabel() {
    const p = products.find((x) => x.id === selectedId && x.is_active);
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
    const active = products.filter((p) => p.is_active);
    const q = searchTerm.trim().toLowerCase();
    const list = q
      ? active.filter((p) =>
          p.name.toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q)
        )
      : active;

    if (!active.length) {
      grid.innerHTML = `<div class="empty">No active products. Add or activate a product below.</div>`;
      return;
    }
    if (!list.length) {
      grid.innerHTML = `<div class="empty">No active products match "${escapeHtml(searchTerm)}".</div>`;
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

  function renderInventory() {
    const body = $("inventoryBody");
    const activeCount = products.filter((p) => p.is_active).length;
    const inactiveCount = products.length - activeCount;
    $("invCount").textContent = inactiveCount
      ? `${activeCount} active · ${inactiveCount} inactive`
      : `${activeCount} active product${activeCount === 1 ? "" : "s"}`;

    if (!products.length) {
      body.innerHTML = `<tr><td colspan="6"><div class="empty">No products yet.</div></td></tr>`;
      return;
    }

    body.innerHTML = products
      .map((p) => {
        const statusBadge = p.is_active
          ? (p.stock <= 5 ? ` <span class="badge-x bg-critical">low</span>` : "")
          : ` <span class="badge-x bg-medium">inactive</span>`;
        const rowStyle = p.is_active ? "" : ' style="opacity:.68"';
        const toggleBtn = p.is_active
          ? `<button type="button" class="btn-x btn-danger-soft-x btn-xs-x" data-action="deactivate" title="Hide from POS">Deactivate</button>`
          : `<button type="button" class="btn-x btn-primary-x btn-xs-x" data-action="activate" title="Restore to POS">Activate</button>`;

        return `
        <tr data-pid="${escapeHtml(p.id)}"${rowStyle}>
          <td>
            <strong>${escapeHtml(p.name)}</strong>${p.is_active ? "" : statusBadge}
            <div class="prod-meta">${escapeHtml(p.category || "General")}</div>
          </td>
          <td class="num text-end">${peso(p.cost_price)}</td>
          <td class="num text-end">${peso(p.sell_price)}</td>
          <td class="num text-end"><strong>${p.stock}</strong>${p.is_active ? statusBadge : ""}</td>
          <td class="num text-end">${p.lead_time_days} d</td>
          <td class="text-end" style="white-space:nowrap">
            <button type="button" class="btn-x btn-accent-x btn-xs-x" data-action="restock" title="Add incoming stock">+ Stock</button>
            <button type="button" class="btn-x btn-ghost-x btn-xs-x" data-action="edit" title="Edit product">Edit</button>
            ${toggleBtn}
          </td>
        </tr>`;
      })
      .join("");
  }

  /* ---------------- record sale ---------------- */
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
      await api("/api/sales", {
        method: "POST",
        body: { product_id: selectedId, quantity: qty },
      });
      const item = products.find((p) => p.id === selectedId);
      if (item) item.stock = Math.max(0, item.stock - qty);
      toast(`Recorded ${qty} item(s).`, "success");
      $("sellQty").value = 1;
      renderProducts();
      await loadRecent();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
      btn.innerHTML = `<i class="bi bi-check2-circle"></i> Record sale`;
    }
  });

  /* ---------------- add / edit product ---------------- */
  function openProductModal(product = null) {
    editingId = product ? product.id : null;
    $("productModalTitle").textContent = product ? "Edit product" : "Add a product";
    $("productSubmitBtn").textContent = product ? "Save changes" : "Save product";

    $("pName").value = product ? product.name : "";
    $("pCategory").value = product ? (product.category || "General") : "";
    $("pStock").value = product ? product.stock : 0;
    $("pCost").value = product ? product.cost_price : 0;
    $("pPrice").value = product ? product.sell_price : 0;
    $("pLead").value = product ? product.lead_time_days : 3;

    productModal().show();
  }

  $("addProductBtn").addEventListener("click", () => openProductModal(null));

  $("productForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const payload = {
      name: $("pName").value.trim(),
      category: $("pCategory").value.trim() || "General",
      cost_price: parseFloat($("pCost").value || "0"),
      sell_price: parseFloat($("pPrice").value || "0"),
      stock: parseInt($("pStock").value || "0", 10),
      lead_time_days: parseInt($("pLead").value || "3", 10),
    };
    if (payload.name.length < 2) {
      toast("Product name must be at least 2 characters.");
      return;
    }

    const btn = $("productSubmitBtn");
    btn.disabled = true;
    try {
      if (editingId) {
        const res = await api(`/api/products/${encodeURIComponent(editingId)}`, {
          method: "PATCH",
          body: payload,
        });
        const idx = products.findIndex((p) => p.id === editingId);
        if (idx !== -1 && res.product) products[idx] = res.product;
        toast("Product updated.", "success");
      } else {
        const res = await api("/api/products", { method: "POST", body: payload });
        if (res.product) products.push(res.product);
        toast("Product added.", "success");
      }
      productModal().hide();
      renderProducts();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  /* ---------------- quick restock ---------------- */
  function updateRestockPreview() {
    if (!restockingProduct) return;
    const add = Math.max(0, parseInt($("rAddQty").value || "0", 10) || 0);
    $("rPreview").textContent = `New stock: ${restockingProduct.stock} + ${add} = ${restockingProduct.stock + add}`;
  }

  function openRestockModal(product) {
    restockingProduct = product;
    $("rProdName").textContent = product.name;
    $("rCurrentStock").textContent = `Current stock: ${product.stock} unit(s)`;
    $("rAddQty").value = 12;
    updateRestockPreview();
    restockModal().show();
  }

  $("rAddQty").addEventListener("input", updateRestockPreview);
  document.querySelectorAll("[data-add-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      $("rAddQty").value = btn.dataset.addPreset;
      updateRestockPreview();
    });
  });

  $("restockForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!restockingProduct) return;
    const addQty = parseInt($("rAddQty").value || "0", 10);
    if (!addQty || addQty <= 0) {
      toast("Enter a restock quantity greater than zero.");
      return;
    }

    const btn = $("restockSubmitBtn");
    btn.disabled = true;
    try {
      const res = await api(`/api/products/${encodeURIComponent(restockingProduct.id)}`, {
        method: "PATCH",
        body: { add_stock: addQty },
      });
      const idx = products.findIndex((p) => p.id === restockingProduct.id);
      if (idx !== -1 && res.product) products[idx] = res.product;
      toast(`Added ${addQty} unit(s) to ${restockingProduct.name}.`, "success");
      restockModal().hide();
      renderProducts();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  /* ---------------- deactivate / activate product ---------------- */
  async function setProductActive(productId, isActive) {
    const res = await api(`/api/products/${encodeURIComponent(productId)}`, {
      method: "PATCH",
      body: { is_active: isActive },
    });
    const idx = products.findIndex((p) => p.id === productId);
    if (idx !== -1 && res.product) products[idx] = res.product;
    if (!isActive && selectedId === productId) selectedId = null;
    renderProducts();
  }

  function openDeactivateModal(product) {
    deactivatingId = product.id;
    $("sProdName").textContent = product.name;
    statusModal().show();
  }

  $("confirmDeactivateBtn").addEventListener("click", async () => {
    if (!deactivatingId) return;
    const btn = $("confirmDeactivateBtn");
    btn.disabled = true;
    try {
      await setProductActive(deactivatingId, false);
      deactivatingId = null;
      statusModal().hide();
      toast("Product deactivated.", "success");
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  /* ---------------- inventory table delegation ---------------- */
  $("inventoryBody").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const row = btn.closest("tr[data-pid]");
    const product = row && products.find((p) => p.id === row.dataset.pid);
    if (!product) return;

    const action = btn.dataset.action;
    if (action === "restock") openRestockModal(product);
    else if (action === "edit") openProductModal(product);
    else if (action === "deactivate") openDeactivateModal(product);
    else if (action === "activate") {
      btn.disabled = true;
      try {
        await setProductActive(product.id, true);
        toast(`${product.name} activated.`, "success");
      } catch (err) {
        toast(err.message);
        btn.disabled = false;
      }
    }
  });

  /* ---------------- recent sales ---------------- */
  async function loadRecent() {
    try {
      const res = await api("/api/sales?days=7");
      const rows = res.sales || [];
      const body = $("recentBody");
      if (!rows.length) {
        body.innerHTML = `<tr><td colspan="4"><div class="empty">No sales in the last 7 days.</div></td></tr>`;
        return;
      }
      body.innerHTML = rows
        .slice(0, 15)
        .map(
          (s) => `
          <tr>
            <td>${prettyDate(s.sold_at)}</td>
            <td>${escapeHtml(s.product_name)}</td>
            <td class="num">${s.quantity}</td>
            <td class="num">${peso(s.quantity * s.unit_price)}</td>
          </tr>`
        )
        .join("");
    } catch (e) {
      toast(e.message);
    }
  }

  loadProducts();
  loadRecent();
})();
