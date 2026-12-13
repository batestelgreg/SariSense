/* Inventory page script for products, stock in/out, history logs, and CSV export. */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  let products = [];
  let logs = [];
  let editingId = null;
  let restockingProduct = null;
  let stockMode = "in";
  let deactivatingId = null;
  let activeView = "products";
  let filterMode = "all";
  let searchTerm = "";
  let logsSeq = 0;

  const productModal = () => bootstrap.Modal.getOrCreateInstance($("productModal"));
  const restockModal = () => bootstrap.Modal.getOrCreateInstance($("restockModal"));
  const statusModal = () => bootstrap.Modal.getOrCreateInstance($("statusModal"));

  const DEFAULT_CATEGORIES = [
    "Beverages", "Condiments", "Fresh", "General",
    "Household", "Noodles", "Personal Care", "Snacks", "Staples",
  ];
  const CAT_STORAGE_KEY = `sarisen_categories_${Store.get()?.id || "default"}`;
  const NEW_CAT_VALUE = "__new__";

  const ACTION_META = {
    stock_in: { label: "Stock In", cls: "bg-low" },
    stock_out: { label: "Stock Out", cls: "bg-critical" },
    edit: { label: "Edited", cls: "bg-info-x" },
    created: { label: "Added", cls: "bg-info-x" },
    activated: { label: "Activated", cls: "bg-low" },
    deactivated: { label: "Deactivated", cls: "bg-medium" },
    sale_undo: { label: "Sale Undo", cls: "bg-high" },
  };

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

  function productPriority(p) {
    if (!p.is_active) return 99;
    const stock = Number(p.stock || 0);
    const exp = effectiveExpirationStatus(p);
    if (stock === 0) return 1;
    if (exp.state === "expired") return 2;
    if (stock <= 5 && exp.state === "soon") return 3;
    if (stock <= 5) return 4;
    if (exp.state === "soon") return 5;
    return 6;
  }

  function sortProducts() {
    products.sort((a, b) => {
      if (filterMode === "expiring") {
        const da = effectiveExpirationStatus(a).daysLeft ?? 999999;
        const db = effectiveExpirationStatus(b).daysLeft ?? 999999;
        if (da !== db) return da - db;
        return a.name.localeCompare(b.name);
      }
      const pa = productPriority(a);
      const pb = productPriority(b);
      if (pa !== pb) return pa - pb;
      if (pa === 2 || pa === 5) {
        const da = effectiveExpirationStatus(a).daysLeft ?? 999999;
        const db = effectiveExpirationStatus(b).daysLeft ?? 999999;
        if (da !== db) return da - db;
      }
      if (pa === 4 && Number(a.stock || 0) !== Number(b.stock || 0)) {
        return Number(a.stock || 0) - Number(b.stock || 0);
      }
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
      if (filterMode === "fast" && (!p.is_active || p.fsn !== "fast")) return false;
      if (filterMode === "slow" && (!p.is_active || (p.fsn !== "slow" && p.fsn !== "non_moving"))) return false;
      if (filterMode === "expiring") {
        const exp = effectiveExpirationStatus(p);
        if (!p.is_active || (exp.state !== "expired" && exp.state !== "soon")) return false;
      }
      if (!q) return true;
      return p.name.toLowerCase().includes(q) || (p.category || "").toLowerCase().includes(q);
    });
  }

  function statusBadge(p) {
    if (!p.is_active) return `<span class="badge-x bg-medium">${escapeHtml(t("status_inactive"))}</span>`;
    if (p.stock === 0) return `<span class="badge-x bg-critical">${escapeHtml(t("status_out_stock"))}</span>`;
    if (p.stock <= 5) return `<span class="badge-x bg-high">${escapeHtml(t("status_low_stock"))}</span>`;
    return `<span class="badge-x bg-low">${escapeHtml(t("status_in_stock"))}</span>`;
  }

  function expirationCell(p) {
    const exp = effectiveExpirationStatus(p);
    if (exp.state === "none") return `<span style="color:var(--muted)">—</span>`;
    const sub = exp.state === "soon" ? `${exp.dateText} · ${exp.sub}` : exp.dateText;
    return `<span class="badge-x ${exp.cls}">${escapeHtml(exp.label)}</span>` +
      `<div class="prod-meta">${escapeHtml(sub)}</div>`;
  }

  function renderInventory() {
    sortProducts();
    const body = $("inventoryBody");
    if (activeView === "products") {
      const activeCount = products.filter((p) => p.is_active).length;
      const inactiveCount = products.length - activeCount;
      const expAlertCount = products.filter((p) => {
        if (!p.is_active) return false;
        const st = effectiveExpirationStatus(p).state;
        return st === "expired" || st === "soon";
      }).length;
      const parts = [inactiveCount ? `${fmtItems(activeCount)} · ${inactiveCount} inactive` : `${fmtItems(activeCount)} active`];
      if (expAlertCount) parts.push(`${expAlertCount} expiring/expired`);
      $("invCount").textContent = parts.join(" · ");
    }

    const list = filteredProducts();
    if (!products.length) {
      body.innerHTML = `<tr><td colspan="8"><div class="empty">No products yet. Click "Add product" to add your first item.</div></td></tr>`;
      return;
    }
    if (!list.length) {
      body.innerHTML = `<tr><td colspan="8"><div class="empty">No matching products found.</div></td></tr>`;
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
          <td class="num text-end"><strong>${Math.round(p.stock)}</strong><div class="prod-meta">${escapeHtml(fmtDaysWhole(p.lead_time_days))} lead</div></td>
          <td class="text-center" style="white-space:nowrap">${p.is_active ? `${fsnBadgeHtml(p.fsn, p.fsn_label)}<div class="prod-meta">${Math.round(Number(p.units_30d || 0))} ${storeLang() === "ceb" ? "nahalin (30d)" : storeLang() === "tl" ? "nabenta (30d)" : "sold (30d)"}${infoTipHtml(trendReasonText(p.trend_pct, p.is_new_sales, { recentUnits: p.recent_14d_units, priorUnits: p.prior_14d_units, mode: "product" }))}</div>` : '<span style="color:var(--muted)">—</span>'}</td>
          <td class="text-center" style="white-space:nowrap">${expirationCell(p)}</td>
          <td class="text-center" style="white-space:nowrap;padding-left:20px;padding-right:20px">${statusBadge(p)}</td>
          <td class="text-end" style="white-space:nowrap">
            <button type="button" class="btn-x btn-accent-x btn-xs-x" data-action="restock" title="Stock In or Stock Out">Stock</button>
            <button type="button" class="btn-x btn-ghost-x btn-xs-x" data-action="edit" title="Edit product">Edit</button>
            ${toggleBtn}
          </td>
        </tr>`;
      })
      .join("");
  }

  /* Inventory view switcher and audit history logs. */
  function switchView(view) {
    activeView = view;
    document.querySelectorAll("[data-inv-view]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.invView === view);
    });
    const isLogs = view === "logs";
    $("productsPane").style.display = isLogs ? "none" : "block";
    if ($("prodGuideStrip")) $("prodGuideStrip").style.display = isLogs ? "none" : "block";
    $("logsPane").style.display = isLogs ? "block" : "none";
    const prodPager = $("productsPane")?.nextElementSibling;
    if (prodPager && prodPager.classList.contains("ss-pager")) {
      prodPager.hidden = isLogs;
    }
    const logPager = $("logsPane")?.nextElementSibling;
    if (logPager && logPager.classList.contains("ss-pager") && !isLogs) {
      logPager.hidden = true;
    }
    $("prodControls").style.setProperty("display", isLogs ? "none" : "flex", "important");
    $("logControls").style.setProperty("display", isLogs ? "flex" : "none", "important");
    if ($("printInvBtn")) {
      $("printInvBtn").title = isLogs ? "Print or save history logs as Bond Paper PDF" : "Print or save inventory as Bond Paper PDF";
    }
    if ($("exportInvBtn")) {
      $("exportInvBtn").title = isLogs ? "Export history logs to Excel CSV" : "Export inventory to Excel CSV";
    }

    if (isLogs) {
      window.replayFade?.($("logsPane"));
      loadLogs();
    } else {
      window.replayFade?.($("productsPane"));
      renderInventory();
    }
  }

  function renderLogs(ready = true) {
    const body = $("logsBody");
    $("invCount").textContent = `${logs.length} log${logs.length === 1 ? "" : "s"}`;

    if (!ready) {
      body.innerHTML = `<tr><td colspan="6"><div class="empty">Inventory history logs table is not yet initialized in Supabase.</div></td></tr>`;
      return;
    }
    if (!logs.length) {
      body.innerHTML = `<tr><td colspan="6"><div class="empty">No inventory history logs match the current filter.</div></td></tr>`;
      return;
    }

    body.innerHTML = logs
      .map((l) => {
        const meta = ACTION_META[l.action] || { label: l.action, cls: "bg-info-x" };
        const q = Number(l.qty_change || 0);
        const qText = q > 0 ? `+${q}` : String(q);
        const qColor = q > 0 ? "#15803d" : q < 0 ? "#b91c1c" : "var(--muted)";
        const stockSpan =
          l.stock_before !== null && l.stock_after !== null
            ? `${l.stock_before} &rarr; <strong>${l.stock_after}</strong>`
            : "—";
        const detail = [l.reason, l.note].filter(Boolean).join(" · ") || "—";

        return `
        <tr>
          <td style="white-space:nowrap;font-size:12.5px;color:var(--muted)">${escapeHtml(prettyDateTime(l.created_at))}</td>
          <td><strong>${escapeHtml(l.product_name)}</strong></td>
          <td class="text-center" style="white-space:nowrap"><span class="badge-x ${meta.cls}">${escapeHtml(meta.label)}</span></td>
          <td class="num text-end" style="font-weight:700;color:${qColor}">${escapeHtml(qText)}</td>
          <td class="num text-end">${stockSpan}</td>
          <td style="font-size:13px;color:#475467">${escapeHtml(detail)}</td>
        </tr>`;
      })
      .join("");
  }

  async function loadLogs() {
    const seq = ++logsSeq;
    const qs = new URLSearchParams({
      action: $("logActionFilter")?.value || "all",
      days: $("logDaysFilter")?.value || "90",
    });
    const q = ($("logSearch")?.value || "").trim();
    if (q) qs.set("q", q);

    try {
      const res = await api(`/api/inventory/logs?${qs.toString()}`);
      if (seq !== logsSeq) return;
      logs = res.logs || [];
      renderLogs(res.ready !== false);
    } catch (e) {
      if (seq === logsSeq) toast(e.message);
    }
  }

  function markLogsChanged() {
    if (activeView === "logs") loadLogs();
  }

  /* Add or edit product modal logic. */
  let prevCategory = "General";
  let baseSellPrice = 0;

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
    const priceVal = product ? Number(product.sell_price || 0) : 0;
    baseSellPrice = priceVal;
    $("pPrice").value = priceVal;
    $("pLead").value = product ? product.lead_time_days : 3;
    const hasStockForExp = product && Math.round(Number(product.stock || 0)) > 0;
    $("pExpiration").value = (hasStockForExp && product.expiration_date) ? String(product.expiration_date).slice(0, 10) : "";

    productModal().show();
  }

  $("pPrice")?.addEventListener("input", () => {
    const val = parseFloat($("pPrice").value || "0");
    if (Number.isFinite(val) && val >= 0) baseSellPrice = val;
  });

  $("priceDiscountWrap")?.addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-discount]");
    if (!btn) return;
    const pct = Number(btn.dataset.discount || 0);
    const refPrice = baseSellPrice > 0 ? baseSellPrice : parseFloat($("pPrice").value || "0");
    if (!Number.isFinite(refPrice) || refPrice <= 0) {
      toast("Enter a selling price greater than zero first.");
      return;
    }
    $("pPrice").value = (refPrice * (1 - pct / 100)).toFixed(2);
  });

  $("clearExpBtn")?.addEventListener("click", () => {
    $("pExpiration").value = "";
  });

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
      expiration_date: $("pExpiration").value || "",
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
        if (idx !== -1 && res.product) products[idx] = { ...products[idx], ...res.product };
        toast("Product updated.", "success");
      } else {
        const res = await api("/api/products", { method: "POST", body: payload });
        if (res.product) products.push(res.product);
        toast("Product added.", "success");
      }
      productModal().hide();
      renderInventory();
      markLogsChanged();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  /* Stock In / Stock Out adjustment modal logic. */
  function updateRestockPreview() {
    if (!restockingProduct) return;
    const qty = Math.max(0, parseInt($("rAddQty").value || "0", 10) || 0);
    const preview = $("rPreview");
    if (stockMode === "out") {
      const next = restockingProduct.stock - qty;
      const valid = next >= 0;
      preview.style.background = valid ? "#fff7ed" : "#fef2f2";
      preview.style.color = valid ? "#c2410c" : "#b91c1c";
      preview.textContent = valid
        ? `New stock: ${restockingProduct.stock} − ${qty} = ${next}`
        : `Exceeds current stock (${restockingProduct.stock} available)`;
    } else {
      preview.style.background = "var(--accent-soft)";
      preview.style.color = "#0b7c7c";
      preview.textContent = `New stock: ${restockingProduct.stock} + ${qty} = ${restockingProduct.stock + qty}`;
    }
  }

  function applyStockMode(mode) {
    stockMode = mode;
    document.querySelectorAll("[data-stock-mode]").forEach((tab) => {
      tab.classList.toggle("active", tab.dataset.stockMode === mode);
    });
    const isOut = mode === "out";
    $("rQtyLabel").textContent = isOut ? "Quantity to remove from stock" : "Quantity received from supplier";
    $("rOutReasonWrap").style.display = isOut ? "block" : "none";
    if ($("rInExpWrap")) $("rInExpWrap").style.display = isOut ? "none" : "block";
    $("rAddQty").value = isOut ? 1 : 12;

    const presets = isOut ? [1, 3, 5, 10] : [6, 12, 24, 50];
    const sign = isOut ? "−" : "+";
    $("rPresetWrap").innerHTML = presets
      .map((n) => `<button type="button" class="btn-x btn-ghost-x btn-xs-x" data-add-preset="${n}">${sign}${n}</button>`)
      .join("");

    const submitBtn = $("restockSubmitBtn");
    submitBtn.className = isOut ? "btn-x btn-danger-x" : "btn-x btn-accent-x";
    submitBtn.textContent = isOut ? "Deduct stock" : "Add stock";
    updateRestockPreview();
  }

  function openRestockModal(product) {
    restockingProduct = product;
    $("rProdName").textContent = product.name;
    $("rCurrentStock").textContent = `Current stock: ${product.stock} unit(s)`;
    $("rNote").value = "";
    if ($("rExpiration")) {
      const hasStockForExp = Math.round(Number(product.stock || 0)) > 0;
      $("rExpiration").value = (hasStockForExp && product.expiration_date) ? String(product.expiration_date).slice(0, 10) : "";
    }
    applyStockMode("in");
    restockModal().show();
  }

  $("rClearExpBtn")?.addEventListener("click", () => {
    if ($("rExpiration")) $("rExpiration").value = "";
  });

  document.querySelectorAll("[data-stock-mode]").forEach((tab) => {
    tab.addEventListener("click", () => applyStockMode(tab.dataset.stockMode));
  });

  $("rAddQty").addEventListener("input", updateRestockPreview);
  $("rPresetWrap").addEventListener("click", (e) => {
    const btn = e.target.closest("button[data-add-preset]");
    if (!btn) return;
    $("rAddQty").value = btn.dataset.addPreset;
    updateRestockPreview();
  });

  $("restockForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    if (!restockingProduct) return;
    const qty = parseInt($("rAddQty").value || "0", 10);
    if (!qty || qty <= 0) {
      toast("Enter a quantity greater than zero.");
      return;
    }
    if (stockMode === "out" && qty > restockingProduct.stock) {
      toast(`Cannot deduct ${qty}; only ${restockingProduct.stock} unit(s) in stock.`);
      return;
    }

    const note = $("rNote").value.trim();
    const body =
      stockMode === "out"
        ? { remove_stock: qty, reason: $("rOutReason").value, note }
        : { add_stock: qty, reason: "Supplier delivery", note };

    if (stockMode === "in" && $("rExpiration")) {
      const nextExp = $("rExpiration").value || "";
      const hadStock = Math.round(Number(restockingProduct.stock || 0)) > 0;
      const prevExp = (hadStock && restockingProduct.expiration_date) ? String(restockingProduct.expiration_date).slice(0, 10) : "";
      const rawPrevExp = restockingProduct.expiration_date ? String(restockingProduct.expiration_date).slice(0, 10) : "";
      if (nextExp !== prevExp || (!hadStock && rawPrevExp && !nextExp)) {
        body.expiration_date = nextExp;
      }
    }

    const btn = $("restockSubmitBtn");
    btn.disabled = true;
    try {
      const res = await api(`/api/products/${encodeURIComponent(restockingProduct.id)}`, {
        method: "PATCH",
        body,
      });
      const idx = products.findIndex((p) => p.id === restockingProduct.id);
      if (idx !== -1 && res.product) products[idx] = { ...products[idx], ...res.product };
      toast(
        stockMode === "out"
          ? `Deducted ${qty} unit(s) from ${restockingProduct.name}.`
          : `Added ${qty} unit(s) to ${restockingProduct.name}.`,
        "success"
      );
      restockModal().hide();
      renderInventory();
      markLogsChanged();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = false;
    }
  });

  /* Deactivate or activate product logic. */
  async function setProductActive(productId, isActive) {
    const res = await api(`/api/products/${encodeURIComponent(productId)}`, {
      method: "PATCH",
      body: { is_active: isActive },
    });
    const idx = products.findIndex((p) => p.id === productId);
    if (idx !== -1 && res.product) products[idx] = { ...products[idx], ...res.product };
    renderInventory();
    markLogsChanged();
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

  document.querySelectorAll("[data-inv-view]").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.invView));
  });

  $("logActionFilter")?.addEventListener("change", loadLogs);
  $("logDaysFilter")?.addEventListener("change", loadLogs);
  let logSearchTimer = null;
  $("logSearch")?.addEventListener("input", () => {
    clearTimeout(logSearchTimer);
    logSearchTimer = setTimeout(loadLogs, 220);
  });

  function exportProducts(asPrint) {
    const list = filteredProducts();
    if (!list.length) {
      toast(asPrint ? "No products to print." : "No products to export.");
      return;
    }
    const statusLabel = (p) =>
      !p.is_active ? "Inactive" : p.stock === 0 ? "Out of stock" : p.stock <= 5 ? "Low stock" : "In stock";
    const expLabel = (p) => {
      const exp = effectiveExpirationStatus(p);
      return exp.state === "none" ? "—" : `${exp.dateText} (${exp.label})`;
    };

    if (asPrint) {
      const totalUnits = list.reduce((a, p) => a + Number(p.stock || 0), 0);
      const stockCost = list.reduce((a, p) => a + Number(p.stock || 0) * Number(p.cost_price || 0), 0);
      const needRestock = list.filter((p) => p.is_active && Number(p.stock || 0) <= 5).length;
      const expAlerts = list.filter((p) => {
        if (!p.is_active) return false;
        const st = effectiveExpirationStatus(p).state;
        return st === "expired" || st === "soon";
      }).length;
      const q = searchTerm.trim();
      const subtitle = `View: ${filterMode}${q ? ` · Search: "${q}"` : ""}`;
      printReport({
        title: "Inventory Stock Report",
        subtitle,
        summary: [
          { label: "Products Listed", value: String(list.length) },
          { label: "Total Units", value: String(totalUnits) },
          { label: "Stock Cost Value", value: peso(stockCost) },
          { label: "Low / Out of Stock", value: String(needRestock) },
          { label: "Expired / Expiring", value: String(expAlerts) },
        ],
        columns: [
          { label: "Product" },
          { label: "Category" },
          { label: "Cost", align: "end" },
          { label: "Sell Price", align: "end" },
          { label: "Stock", align: "end" },
          { label: "Sales Speed" },
          { label: "30d Sold", align: "end" },
          { label: "Expiration" },
          { label: "Status", align: "center" },
        ],
        rows: list.map((p) => [
          p.name,
          p.category || "General",
          peso(p.cost_price),
          peso(p.sell_price),
          p.stock,
          p.fsn_label || "Non-Moving",
          Number(p.units_30d || 0),
          expLabel(p),
          statusLabel(p),
        ]),
      });
      return;
    }

    const headers = [
      "Product", "Category", "Cost Price (PHP)", "Selling Price (PHP)",
      "Stock", "Sales Speed", "30d Units Sold", "2-Wk Trend (%)",
      "Lead Time (days)", "Expiration Date", "Expiration Status", "Status",
    ];
    const rows = list.map((p) => {
      const exp = effectiveExpirationStatus(p);
      return [
        p.name,
        p.category || "General",
        Number(p.cost_price || 0).toFixed(2),
        Number(p.sell_price || 0).toFixed(2),
        p.stock,
        p.fsn_label || "Non-Moving",
        Number(p.units_30d || 0),
        Number(p.trend_pct || 0).toFixed(1),
        p.lead_time_days,
        exp.state === "none" ? "" : csvDateText(p.expiration_date),
        exp.state === "none" ? "" : exp.label,
        statusLabel(p),
      ];
    });
    downloadCsv(`sarisense-inventory-${phIsoToday()}.csv`, headers, rows);
    toast(`Exported ${list.length} product(s) to CSV.`, "success");
  }

  function exportLogs(asPrint) {
    if (!logs.length) {
      toast(asPrint ? "No history logs to print." : "No history logs to export.");
      return;
    }
    if (asPrint) {
      const actionSel = $("logActionFilter");
      const actionText = actionSel?.options[actionSel.selectedIndex]?.text || "All actions";
      const daysVal = $("logDaysFilter")?.value || "90";
      const q = ($("logSearch")?.value || "").trim();
      const stockInCount = logs.filter((l) => l.action === "stock_in").length;
      const stockOutCount = logs.filter((l) => l.action === "stock_out").length;
      printReport({
        title: "Inventory History Logs",
        subtitle: `${actionText} · Last ${daysVal} days${q ? ` · Search: "${q}"` : ""}`,
        summary: [
          { label: "Log Entries", value: String(logs.length) },
          { label: "Stock In Events", value: String(stockInCount) },
          { label: "Stock Out Events", value: String(stockOutCount) },
        ],
        columns: [
          { label: "Date & Time (PH)" },
          { label: "Product" },
          { label: "Action", align: "center" },
          { label: "Change", align: "end" },
          { label: "Stock", align: "end" },
          { label: "Reason / Note" },
        ],
        rows: logs.map((l) => {
          const qChange = Number(l.qty_change || 0);
          const stockSpan =
            l.stock_before !== null && l.stock_after !== null
              ? `${l.stock_before} → ${l.stock_after}`
              : "—";
          return [
            prettyDateTime(l.created_at),
            l.product_name,
            ACTION_META[l.action]?.label || l.action,
            qChange > 0 ? `+${qChange}` : String(qChange),
            stockSpan,
            [l.reason, l.note].filter(Boolean).join(" · ") || "—",
          ];
        }),
      });
      return;
    }

    const headers = ["Date & Time (PH)", "Product", "Action", "Qty Change", "Stock Before", "Stock After", "Reason", "Note"];
    const rows = logs.map((l) => [
      csvDateTimeText(l.created_at),
      l.product_name,
      ACTION_META[l.action]?.label || l.action,
      l.qty_change,
      l.stock_before ?? "",
      l.stock_after ?? "",
      l.reason || "",
      l.note || "",
    ]);
    downloadCsv(`sarisense-inventory-logs-${phIsoToday()}.csv`, headers, rows);
    toast(`Exported ${logs.length} log entry(ies) to CSV.`, "success");
  }

  $("printInvBtn")?.addEventListener("click", () => {
    if (activeView === "logs") exportLogs(true);
    else exportProducts(true);
  });

  $("exportInvBtn")?.addEventListener("click", () => {
    if (activeView === "logs") exportLogs(false);
    else exportProducts(false);
  });

  window.addEventListener("sarisen:langchange", () => {
    if (activeView === "logs") renderLogs();
    else renderInventory();
  });

  loadProducts();
})();
