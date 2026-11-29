/* ==================================================================
   Inventory page: add, restock, edit, and deactivate/activate products
   ================================================================== */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  let products = [];
  let editingId = null;
  let restockingProduct = null;
  let deactivatingId = null;
  let filterMode = "all";
  let searchTerm = "";

  const productModal = () => bootstrap.Modal.getOrCreateInstance($("productModal"));
  const restockModal = () => bootstrap.Modal.getOrCreateInstance($("restockModal"));
  const statusModal = () => bootstrap.Modal.getOrCreateInstance($("statusModal"));

  const DEFAULT_CATEGORIES = [
    "Beverages", "Condiments", "Fresh", "General",
    "Household", "Noodles", "Personal Care", "Snacks", "Staples",
  ];
  const CAT_STORAGE_KEY = `sarisen_categories_${Store.get()?.id || "default"}`;
  const NEW_CAT_VALUE = "__new__";

  function loadStoredCategories() {
    try {
      const parsed = JSON.parse(localStorage.getItem(CAT_STORAGE_KEY) || "[]");
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  function saveStoredCategory(name) {
    const list = loadStoredCategories();
    if (!list.some((c) => c.toLowerCase() === name.toLowerCase())) {
      list.push(name);
      localStorage.setItem(CAT_STORAGE_KEY, JSON.stringify(list));
    }
  }

  function normalizeCategory(raw) {
    return String(raw || "")
      .trim()
      .replace(/\s+/g, " ")
      .replace(/\b\w/g, (ch) => ch.toUpperCase());
  }

  function allCategories(extra = "") {
    const byLower = new Map();
    [...DEFAULT_CATEGORIES, ...loadStoredCategories(), ...products.map((p) => p.category), extra]
      .map(normalizeCategory)
      .filter(Boolean)
      .forEach((cat) => {
        const key = cat.toLowerCase();
        if (!byLower.has(key)) byLower.set(key, cat);
      });
    return Array.from(byLower.values()).sort((a, b) => a.localeCompare(b));
  }

  function renderCategoryOptions(selected = "General") {
    const target = normalizeCategory(selected) || "General";
    const cats = allCategories(target);
    const select = $("pCategory");
    select.innerHTML =
      cats.map((c) => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join("") +
      `<option value="${NEW_CAT_VALUE}">+ Add new category…</option>`;
    const exact = cats.find((c) => c.toLowerCase() === target.toLowerCase()) || "General";
    select.value = exact;
  }

  function toggleNewCategory(show, restoreValue = "General") {
    $("newCatWrap").style.display = show ? "block" : "none";
    if (show) {
      $("pCategory").value = NEW_CAT_VALUE;
      $("pCategoryCustom").value = "";
      $("pCategoryCustom").focus();
    } else if ($("pCategory").value === NEW_CAT_VALUE) {
      $("pCategory").value = restoreValue;
    }
  }

  function commitCustomCategory() {
    const custom = normalizeCategory($("pCategoryCustom").value);
    if (!custom) {
      toast("Enter a category name.");
      $("pCategoryCustom").focus();
      return null;
    }
    saveStoredCategory(custom);
    renderCategoryOptions(custom);
    $("newCatWrap").style.display = "none";
    $("pCategoryCustom").value = "";
    return $("pCategory").value;
  }

  function sortProducts() {
    products.sort((a, b) => {
      if (a.is_active !== b.is_active) return a.is_active ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
  }

  async function loadProducts() {
    try {
      const res = await api("/api/products?include_inactive=1");
      products = res.products || [];
      renderInventory();
    } catch (e) {
      toast(e.message);
    }
  }

  function filteredProducts() {
    const q = searchTerm.trim().toLowerCase();
    return products.filter((p) => {
      if (filterMode === "active" && !p.is_active) return false;
      if (filterMode === "inactive" && p.is_active) return false;
      if (filterMode === "low" && (!p.is_active || p.stock > 5)) return false;
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q);
    });
  }

  function statusBadge(p) {
    if (!p.is_active) return `<span class="badge-x bg-medium">Inactive</span>`;
    if (p.stock === 0) return `<span class="badge-x bg-critical">Out of stock</span>`;
    if (p.stock <= 5) return `<span class="badge-x bg-high">Low stock</span>`;
    return `<span class="badge-x bg-low">In stock</span>`;
  }

  function renderInventory() {
    sortProducts();
    const body = $("inventoryBody");
    const activeCount = products.filter((p) => p.is_active).length;
    const inactiveCount = products.length - activeCount;
    $("invCount").textContent = inactiveCount
      ? `${activeCount} active · ${inactiveCount} inactive`
      : `${activeCount} active product${activeCount === 1 ? "" : "s"}`;

    const list = filteredProducts();
    if (!products.length) {
      body.innerHTML = `<tr><td colspan="7"><div class="empty">No products yet. Click "Add product" to add your first item.</div></td></tr>`;
      return;
    }
    if (!list.length) {
      body.innerHTML = `<tr><td colspan="7"><div class="empty">No matching products found.</div></td></tr>`;
      return;
    }

    body.innerHTML = list
      .map((p) => {
        const rowStyle = p.is_active ? "" : ' style="opacity:.68"';
        const toggleBtn = p.is_active
          ? `<button type="button" class="btn-x btn-danger-soft-x btn-xs-x" data-action="deactivate" title="Hide from POS">Deactivate</button>`
          : `<button type="button" class="btn-x btn-primary-x btn-xs-x" data-action="activate" title="Restore to POS">Activate</button>`;

        return `
        <tr data-pid="${escapeHtml(p.id)}"${rowStyle}>
          <td>
            <strong>${escapeHtml(p.name)}</strong>
            <div class="prod-meta">${escapeHtml(p.category || "General")}</div>
          </td>
          <td class="num text-end">${peso(p.cost_price)}</td>
          <td class="num text-end">${peso(p.sell_price)}</td>
          <td class="num text-end"><strong>${p.stock}</strong></td>
          <td class="num text-end">${p.lead_time_days} d</td>
          <td class="text-center" style="white-space:nowrap;padding-left:20px;padding-right:20px">${statusBadge(p)}</td>
          <td class="text-end" style="white-space:nowrap">
            <button type="button" class="btn-x btn-accent-x btn-xs-x" data-action="restock" title="Add incoming stock">+ Stock</button>
            <button type="button" class="btn-x btn-ghost-x btn-xs-x" data-action="edit" title="Edit product">Edit</button>
            ${toggleBtn}
          </td>
        </tr>`;
      })
      .join("");
  }

  /* ---------------- add / edit product ---------------- */
  let prevCategory = "General";

  function openProductModal(product = null) {
    editingId = product ? product.id : null;
    $("productModalTitle").textContent = product ? "Edit product" : "Add a product";
    $("productSubmitBtn").textContent = product ? "Save changes" : "Save product";

    $("pName").value = product ? product.name : "";
    const initialCat = product ? (product.category || "General") : "General";
    prevCategory = initialCat;
    renderCategoryOptions(initialCat);
    toggleNewCategory(false, initialCat);

    $("pStock").value = product ? product.stock : 0;
    $("pCost").value = product ? product.cost_price : 0;
    $("pPrice").value = product ? product.sell_price : 0;
    $("pLead").value = product ? product.lead_time_days : 3;

    productModal().show();
  }

  $("pCategory").addEventListener("change", () => {
    if ($("pCategory").value === NEW_CAT_VALUE) {
      toggleNewCategory(true);
    } else {
      prevCategory = $("pCategory").value;
      $("newCatWrap").style.display = "none";
    }
  });

  $("newCatBtn").addEventListener("click", () => toggleNewCategory(true));
  $("cancelCatBtn").addEventListener("click", () => toggleNewCategory(false, prevCategory));
  $("saveCatBtn").addEventListener("click", commitCustomCategory);
  $("pCategoryCustom").addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      commitCustomCategory();
    }
  });

  $("addProductBtn").addEventListener("click", () => openProductModal(null));

  $("productForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    let category = $("pCategory").value;
    if (category === NEW_CAT_VALUE) {
      category = commitCustomCategory();
      if (!category) return;
    }

    const payload = {
      name: $("pName").value.trim(),
      category: category || "General",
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
      renderInventory();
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
      renderInventory();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  /* ---------------- deactivate / activate ---------------- */
  async function setProductActive(productId, isActive) {
    const res = await api(`/api/products/${encodeURIComponent(productId)}`, {
      method: "PATCH",
      body: { is_active: isActive },
    });
    const idx = products.findIndex((p) => p.id === productId);
    if (idx !== -1 && res.product) products[idx] = res.product;
    renderInventory();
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

  $("inventoryBody").addEventListener("click", async (e) => {
    const btn = e.target.closest("button[data-action]");
    if (!btn) return;
    const row = btn.closest("tr[data-pid]");
    const product = row && products.find((p) => p.id === row.dataset.pid);
    if (!product) return;

    const action = btn.dataset.action;
    if (action === "restock") openRestockModal(product);
    else if (action === "edit") openProductModal(product);
    else if (action === "deactivate") {
      deactivatingId = product.id;
      $("sProdName").textContent = product.name;
      statusModal().show();
    } else if (action === "activate") {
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

  $("invSearch").addEventListener("input", (e) => {
    searchTerm = e.target.value;
    renderInventory();
  });

  document.querySelectorAll("[data-filter]").forEach((btn) => {
    btn.addEventListener("click", () => {
      filterMode = btn.dataset.filter;
      document.querySelectorAll("[data-filter]").forEach((b) =>
        b.classList.toggle("active", b === btn)
      );
      renderInventory();
    });
  });

  loadProducts();
})();
