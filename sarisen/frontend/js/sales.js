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
  const cart = new Map();
  let prevCartIds = new Set();
  let searchTerm = "";
  let prodPage = 1;
  let histMode = "7";
  let histQuery = "";
  let histSeq = 0;

  function effectivePrice(p) {
    if (!p) return 0;
    const hasPromo = p.promo_price !== null && p.promo_price !== undefined && Number(p.promo_price) < Number(p.sell_price);
    return hasPromo ? Number(p.promo_price) : Number(p.sell_price || 0);
  }

  function stockOf(p) {
    return Math.max(0, Math.round(Number(p?.stock || 0)));
  }

  function notifyStockLimit(p) {
    const avail = stockOf(p);
    if (avail <= 0) {
      toast(`${p?.name || "Item"} ${t("sales_no_stock_msg")}`);
      return;
    }
    toast(t("sales_max_stock_msg").replace("{stock}", String(avail)).replace("{name}", p?.name || "Item"));
  }

  async function loadProducts() {
    try {
      const [prodRes, promoRes] = await Promise.all([
        api("/api/products"),
        api("/api/promotions").catch(() => ({ active_combos: [] })),
      ]);
      products = prodRes.products || [];
      activeCombos = promoRes.active_combos || [];
      const byId = new Map(products.map((p) => [p.id, p]));
      for (const [pid, qty] of Array.from(cart.entries())) {
        const prod = byId.get(pid);
        const avail = stockOf(prod);
        if (!prod || avail <= 0) cart.delete(pid);
        else if (qty > avail) cart.set(pid, avail);
      }
      renderActiveCombos();
      renderGrid();
      renderCart();
    } catch (e) {
      toast(e.message);
    }
  }

  function renderActiveCombos() {
    const wrap = $("activeCombosWrap");
    const grid = $("comboGrid");
    if (!wrap || !grid) return;
    const liveCombos = activeCombos.filter(
      (c) => Number(c.primary_stock || 0) > 0 && Number(c.secondary_stock || 0) > 0
    );
    if (!liveCombos.length) {
      wrap.style.display = "none";
      grid.innerHTML = "";
      return;
    }
    wrap.style.display = "block";
    const lang = storeLang();
    grid.innerHTML = liveCombos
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

  function renderCart() {
    const listEl = $("cartList");
    const totalEl = $("cartTotal");
    const countEl = $("cartCountHint");
    const clearBtn = $("clearCartBtn");
    const sellBtn = $("sellBtn");
    if (!listEl) return;

    const entries = [];
    for (const [pid, qty] of cart.entries()) {
      const prod = products.find((x) => x.id === pid);
      if (prod && qty > 0) entries.push({ prod, qty });
    }

    if (!entries.length) {
      prevCartIds = new Set();
      listEl.innerHTML = `<div class="empty" style="padding:14px 8px;font-size:13px">${escapeHtml(t("sales_sel_none"))}</div>`;
      if (totalEl) totalEl.textContent = peso(0);
      if (countEl) countEl.textContent = "";
      if (clearBtn) clearBtn.style.display = "none";
      if (sellBtn) sellBtn.disabled = true;
      return;
    }

    let grandTotal = 0;
    let totalUnits = 0;
    const rowsHtml = entries
      .map(({ prod, qty }) => {
        const isNew = !prevCartIds.has(prod.id);
        const unitPrice = effectivePrice(prod);
        const hasPromo = unitPrice < Number(prod.sell_price || 0);
        const avail = stockOf(prod);
        const cappedQty = Math.min(qty, avail);
        const lineTotal = unitPrice * cappedQty;
        grandTotal += lineTotal;
        totalUnits += cappedQty;
        return `
        <div class="cart-row${isNew ? " is-new" : ""}" data-pid="${escapeHtml(prod.id)}">
          <div class="cart-item-info">
            <div class="cart-item-name">${escapeHtml(prod.name)}${hasPromo ? `<span class="prod-promo-badge">${escapeHtml(t("promo_badge"))}</span>` : ""}</div>
            <div class="cart-item-sub">${hasPromo ? `<span class="prod-price-old">${peso(prod.sell_price)}</span>` : ""}${peso(unitPrice)} · Stock: ${avail}</div>
          </div>
          <div class="cart-stepper">
            <button type="button" class="cart-step-btn" data-cart-dec="${escapeHtml(prod.id)}" aria-label="Decrease quantity">&minus;</button>
            <input type="number" class="cart-qty-input" data-cart-qty="${escapeHtml(prod.id)}" value="${cappedQty}" min="1" max="${Math.max(1, avail)}" step="1" aria-label="Quantity" />
            <button type="button" class="cart-step-btn" data-cart-inc="${escapeHtml(prod.id)}" aria-label="Increase quantity" ${cappedQty >= avail ? "disabled" : ""}>+</button>
          </div>
          <div class="cart-line-total">${peso(lineTotal)}</div>
          <button type="button" class="cart-rm-btn" data-cart-rm="${escapeHtml(prod.id)}" title="Remove" aria-label="Remove">&times;</button>
        </div>`;
      })
      .join("");

    listEl.innerHTML = rowsHtml;
    prevCartIds = new Set(entries.map((e) => e.prod.id));
    if (totalEl) totalEl.textContent = peso(grandTotal);
    if (countEl) countEl.textContent = `(${fmtItems(entries.length)} · ${fmtUnits(totalUnits)})`;
    if (clearBtn) clearBtn.style.display = "inline-flex";
    if (sellBtn) sellBtn.disabled = false;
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
        const avail = stockOf(p);
        const isOut = avail <= 0;
        const exp = effectiveExpirationStatus(p);
        const hasPromo = !isOut && p.promo_price !== null && p.promo_price !== undefined && Number(p.promo_price) < Number(p.sell_price);
        const inCartQty = cart.get(p.id) || 0;
        const outTag = isOut ? `<span class="prod-exp-tag is-out">${escapeHtml(t("status_out_stock"))}</span>` : "";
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
        <button type="button" class="prod-btn ${inCartQty > 0 ? "selected" : ""} ${hasPromo ? "is-promo" : ""} ${isOut ? "is-out" : ""}"
                data-id="${escapeHtml(p.id)}" ${isOut ? 'disabled aria-disabled="true"' : ""}>
          ${inCartQty > 0 ? `<span class="prod-qty-pill">&times;${inCartQty}</span>` : ""}
          <div class="prod-name">${escapeHtml(p.name)}${hasPromo ? `<span class="prod-promo-badge">${escapeHtml(t("promo_badge"))}</span>` : ""}</div>
          <div class="prod-meta">Stock: ${avail}${outTag ? " " + outTag : ""}${expTag ? " " + expTag : ""}</div>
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
    if (!btn || btn.disabled) return;
    const pid = btn.dataset.id;
    const prod = products.find((p) => p.id === pid);
    const avail = stockOf(prod);
    if (!prod || avail <= 0) {
      notifyStockLimit(prod);
      return;
    }
    const cur = cart.get(pid) || 0;
    if (cur >= avail) {
      notifyStockLimit(prod);
      return;
    }
    cart.set(pid, cur + 1);
    renderGrid();
    renderCart();
  });

  $("cartList")?.addEventListener("click", (e) => {
    const dec = e.target.closest("[data-cart-dec]");
    const inc = e.target.closest("[data-cart-inc]");
    const rm = e.target.closest("[data-cart-rm]");
    if (dec) {
      const pid = dec.dataset.cartDec;
      const cur = cart.get(pid) || 0;
      if (cur <= 1) cart.delete(pid);
      else cart.set(pid, cur - 1);
      renderGrid();
      renderCart();
    } else if (inc) {
      const pid = inc.dataset.cartInc;
      const prod = products.find((p) => p.id === pid);
      const avail = stockOf(prod);
      const cur = cart.get(pid) || 0;
      if (cur >= avail) {
        notifyStockLimit(prod);
        return;
      }
      cart.set(pid, cur + 1);
      renderGrid();
      renderCart();
    } else if (rm) {
      cart.delete(rm.dataset.cartRm);
      renderGrid();
      renderCart();
    }
  });

  $("cartList")?.addEventListener("change", (e) => {
    const inp = e.target.closest("[data-cart-qty]");
    if (!inp) return;
    const pid = inp.dataset.cartQty;
    const prod = products.find((p) => p.id === pid);
    const avail = stockOf(prod);
    const val = parseInt(inp.value || "0", 10);
    if (!val || val <= 0 || avail <= 0) {
      if (avail <= 0) notifyStockLimit(prod);
      cart.delete(pid);
    } else if (val > avail) {
      notifyStockLimit(prod);
      cart.set(pid, avail);
    } else {
      cart.set(pid, val);
    }
    renderGrid();
    renderCart();
  });

  $("clearCartBtn")?.addEventListener("click", () => {
    cart.clear();
    renderGrid();
    renderCart();
  });

  $("prodSearch").addEventListener("input", (e) => {
    searchTerm = e.target.value;
    prodPage = 1;
    renderGrid();
  });

  $("saleForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const items = [];
    for (const [pid, qty] of cart.entries()) {
      const prod = products.find((p) => p.id === pid);
      const avail = stockOf(prod);
      if (!prod || avail <= 0 || qty > avail) {
        notifyStockLimit(prod);
        if (!prod || avail <= 0) cart.delete(pid);
        else cart.set(pid, avail);
        renderGrid();
        renderCart();
        return;
      }
      if (qty > 0) items.push({ product_id: pid, quantity: qty });
    }
    if (!items.length) {
      toast("Tap at least one product first.");
      return;
    }

    const btn = $("sellBtn");
    btn.disabled = true;
    btn.textContent = "Saving…";
    try {
      const res = await api("/api/sales/batch", {
        method: "POST",
        body: { items },
      });
      const stockMap = res?.stocks || {};
      products.forEach((p) => {
        if (Object.prototype.hasOwnProperty.call(stockMap, p.id)) {
          p.stock = stockMap[p.id];
        }
      });
      activeCombos.forEach((c) => {
        if (Object.prototype.hasOwnProperty.call(stockMap, c.primary_product_id)) {
          c.primary_stock = stockMap[c.primary_product_id];
        }
        if (Object.prototype.hasOwnProperty.call(stockMap, c.secondary_product_id)) {
          c.secondary_stock = stockMap[c.secondary_product_id];
        }
      });
      if (typeof res?.unverified_alerts === "number") {
        setAlertBadgeCount(res.unverified_alerts);
      }

      const promoCount = (res?.applied_promos || []).length;
      const units = Number(res?.total_units || items.reduce((a, x) => a + x.quantity, 0));
      const amt = peso(res?.total_amount || 0);
      const promoNote = promoCount ? ` (${promoCount} promo applied)` : "";
      const alertNote = res?.new_alerts > 0 ? ` · ${res.new_alerts} alert(s) flagged` : "";
      toast(`Recorded ${fmtUnits(units)} (${amt})${promoNote}${alertNote}`, "success");

      cart.clear();
      renderActiveCombos();
      renderGrid();
      renderCart();
      await loadRecent();
    } catch (err) {
      toast(err.message);
    } finally {
      btn.disabled = cart.size === 0;
      btn.innerHTML = `<i class="bi bi-check2-circle"></i> <span data-i18n="sales_btn">${escapeHtml(t("sales_btn"))}</span>`;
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
      if (typeof res?.new_stock === "number" && res?.product_id) {
        const item = products.find((p) => p.id === res.product_id);
        if (item) {
          item.stock = res.new_stock;
        }
        activeCombos.forEach((c) => {
          if (c.primary_product_id === res.product_id) c.primary_stock = res.new_stock;
          if (c.secondary_product_id === res.product_id) c.secondary_stock = res.new_stock;
        });
        renderActiveCombos();
        renderGrid();
        renderCart();
      }
      if (typeof res?.unverified_alerts === "number") {
        setAlertBadgeCount(res.unverified_alerts);
      }
      toast(`Undid sale and restored ${fmtUnits(res?.restored_quantity || 0)} to stock.`, "success");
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
    renderCart();
  });
  paintRangeButtons();
  loadProducts();
  loadRecent();
})();
