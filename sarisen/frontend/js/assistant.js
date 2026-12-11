/* AI Assistant page script for persistent chat sessions and follow-up chat. */
(function () {
  if (!requireLogin()) return;
  paintChrome();

  const $ = (id) => document.getElementById(id);
  const messageCache = new Map();
  let sessions = [];
  let activeSessionId = null;
  let searchTerm = "";
  let loadSeq = 0;

  const urlSession = new URLSearchParams(location.search).get("session");

  function syncUrl(sessionId) {
    const next = sessionId ? `?session=${encodeURIComponent(sessionId)}` : location.pathname;
    history.replaceState(null, "", next);
  }

  function renderWelcome() {
    const lang = storeLang();
    $("activeTitle").textContent = t("asst_new_conv");
    $("sourceBadge").textContent = t("asst_badge");
    const msg =
      lang === "ceb"
        ? "Kumusta! Pangutana sa <strong>Bisaya, Tagalog, o English</strong> bahin sa pag-restock, paborito nga flavor, combo sa hinay mahalin, pagbawi sa halin, ug pang-okasyon nga produkto. Matag tubag gibase direkta sa datos sa imong tindahan."
        : lang === "tl"
          ? "Kumusta! Magtanong sa <strong>Tagalog, Bisaya, o English</strong> tungkol sa pag-restock, paboritong flavor, combo sa mabagal mabenta, pagbawi ng kita, at panindang pang-okasyon. Bawat sagot ay direktang batay sa datos ng iyong tindahan."
          : "Hello! Ask me in <strong>English, Tagalog, or Cebuano</strong> about restocking, customer favorites, slow-moving bundles, decline recovery, FSN rules, or seasonal products. Every answer is computed directly from your store's data.";
    $("chatMessages").innerHTML = `<div class="msg bot">${msg}</div>`;
  }

  function appendBubble(text, role, suggestions = []) {
    const box = $("chatMessages");
    const el = document.createElement("div");
    el.className = "msg " + (role === "user" ? "user" : "bot");
    if (role === "user") {
      el.textContent = text;
    } else {
      el.innerHTML = formatChatMarkdown(text);
      if (Array.isArray(suggestions) && suggestions.length) {
        const row = document.createElement("div");
        row.className = "chat-sugg-row";
        row.innerHTML = suggestions
          .map((s) => `<button type="button" class="chat-sugg-btn" data-sugg="${escapeHtml(s)}">${escapeHtml(s)}</button>`)
          .join("");
        el.appendChild(row);
      }
    }
    box.appendChild(el);
    box.scrollTop = box.scrollHeight;
    return el;
  }

  function renderMessages(session, messages) {
    $("activeTitle").textContent = session?.title || "Conversation";
    $("sourceBadge").textContent = "SariSense ML (Non-Generative)";

    const box = $("chatMessages");
    box.innerHTML = "";
    if (!messages.length) {
      renderWelcome();
      $("activeTitle").textContent = session?.title || "New conversation";
      return;
    }
    messages.forEach((m) => appendBubble(m.content, m.role));
  }

  function renderSessions() {
    const list = $("sessionList");
    const q = searchTerm.trim().toLowerCase();
    const filtered = q
      ? sessions.filter((s) => (s.title || "").toLowerCase().includes(q))
      : sessions;

    if (!sessions.length) {
      list.innerHTML = `<div class="empty" style="padding:22px 6px;font-size:13px">No saved chats yet. Ask a question to start.</div>`;
      return;
    }
    if (!filtered.length) {
      list.innerHTML = `<div class="empty" style="padding:22px 6px;font-size:13px">No matching chats.</div>`;
      return;
    }

    list.innerHTML = filtered
      .map((s) => {
        const active = s.id === activeSessionId ? "active" : "";
        return `
        <div class="chat-hist-item ${active}" data-sid="${escapeHtml(s.id)}">
          <div class="chat-hist-meta">
            <div class="chat-hist-title" title="${escapeHtml(s.title)}">${escapeHtml(s.title)}</div>
            <div class="chat-hist-date">${prettyDateFull(s.updated_at)}</div>
          </div>
          <button type="button" class="chat-hist-del" data-del="${escapeHtml(s.id)}" title="Delete chat" aria-label="Delete chat">
            <i class="bi bi-trash"></i>
          </button>
        </div>`;
      })
      .join("");
  }

  async function selectSession(sessionId, force = false) {
    activeSessionId = sessionId;
    syncUrl(sessionId);
    renderSessions();
    $("historyPane").classList.remove("is-open");

    if (!sessionId) {
      renderWelcome();
      return;
    }

    if (!force && messageCache.has(sessionId)) {
      const cached = messageCache.get(sessionId);
      renderMessages(cached.session, cached.messages);
      return;
    }

    const seq = ++loadSeq;
    $("chatMessages").innerHTML = `<div class="empty">Loading conversation…</div>`;
    try {
      const res = await api(`/api/assistant/sessions/${encodeURIComponent(sessionId)}`);
      messageCache.set(sessionId, res);
      if (seq === loadSeq) renderMessages(res.session, res.messages || []);
    } catch (e) {
      if (seq === loadSeq) {
        toast(e.message);
        selectSession(null);
      }
    }
  }

  async function loadSessions() {
    try {
      const res = await api("/api/assistant/sessions");
      sessions = res.sessions || [];
      renderSessions();

      const target = urlSession && sessions.find((s) => s.id === urlSession);
      if (target) {
        await selectSession(target.id);
      } else if (sessions.length) {
        await selectSession(sessions[0].id);
      } else {
        renderWelcome();
      }
    } catch (e) {
      $("sessionList").innerHTML = `<div class="empty" style="padding:18px 6px;font-size:12.5px">Saved chat history is currently unavailable.</div>`;
      renderWelcome();
    }
  }

  function startNewChat() {
    activeSessionId = null;
    syncUrl(null);
    renderSessions();
    renderWelcome();
    $("historyPane").classList.remove("is-open");
    $("chatInput").focus();
  }

  let isSending = false;

  function setComposerBusy(busy) {
    isSending = busy;
    $("sendBtn").disabled = busy;
    document.querySelectorAll("[data-quick]").forEach((btn) => {
      btn.disabled = busy;
    });
  }

  async function sendQuestion(question) {
    if (isSending) return;
    const q = question.trim();
    if (!q) return;

    if (!activeSessionId && $("chatMessages").querySelector(".msg.bot") && $("chatMessages").children.length === 1) {
      $("chatMessages").innerHTML = "";
    }
    appendBubble(q, "user");

    const typing = document.createElement("div");
    typing.className = "msg bot typing";
    typing.textContent = "SariSense is thinking…";
    $("chatMessages").appendChild(typing);
    $("chatMessages").scrollTop = $("chatMessages").scrollHeight;

    setComposerBusy(true);
    try {
      const body = activeSessionId
        ? { question: q, language: storeLang(), session_id: activeSessionId }
        : { question: q, language: storeLang(), save: true };
      const res = await api("/api/assistant", { method: "POST", body });
      typing.remove();
      appendBubble(res.answer, "assistant", res.suggestions || []);
      $("sourceBadge").textContent = res.intent
        ? `SariSense ML · ${String(res.intent).replace(/_/g, " ")}`
        : "SariSense ML (Non-Generative)";
      if (res.saved === false) {
        toast("Chat reply shown, but chat history could not be saved.");
      }

      if (res.session_id) {
        const nowIso = new Date().toISOString();
        const existingIdx = sessions.findIndex((s) => s.id === res.session_id);
        const sessObj = {
          id: res.session_id,
          title: res.title || q,
          created_at: existingIdx !== -1 ? sessions[existingIdx].created_at : nowIso,
          updated_at: nowIso,
        };
        if (existingIdx !== -1) sessions.splice(existingIdx, 1);
        sessions.unshift(sessObj);

        activeSessionId = res.session_id;
        $("activeTitle").textContent = sessObj.title;
        syncUrl(activeSessionId);
        renderSessions();

        const cached = messageCache.get(activeSessionId) || { session: sessObj, messages: [] };
        cached.session = sessObj;
        cached.messages.push(
          { role: "user", content: q, source: res.source },
          { role: "assistant", content: res.answer, source: res.source }
        );
        messageCache.set(activeSessionId, cached);
      }
    } catch (e) {
      typing.remove();
      appendBubble("Sorry, something went wrong: " + e.message, "assistant");
    } finally {
      setComposerBusy(false);
    }
  }

  $("sessionList").addEventListener("click", async (e) => {
    const delBtn = e.target.closest("button[data-del]");
    if (delBtn) {
      e.stopPropagation();
      const sid = delBtn.dataset.del;
      delBtn.disabled = true;
      try {
        await api(`/api/assistant/sessions/${encodeURIComponent(sid)}`, { method: "DELETE" });
        sessions = sessions.filter((s) => s.id !== sid);
        messageCache.delete(sid);
        if (activeSessionId === sid) {
          await selectSession(sessions[0]?.id || null);
        } else {
          renderSessions();
        }
        toast("Chat deleted.", "success");
      } catch (err) {
        toast(err.message);
        delBtn.disabled = false;
      }
      return;
    }

    const item = e.target.closest(".chat-hist-item[data-sid]");
    if (item && item.dataset.sid !== activeSessionId) {
      selectSession(item.dataset.sid);
    }
  });

  $("chatForm").addEventListener("submit", (e) => {
    e.preventDefault();
    const q = $("chatInput").value.trim();
    if (!q) return;
    $("chatInput").value = "";
    sendQuestion(q);
  });

  document.querySelectorAll("[data-quick]").forEach((btn) => {
    btn.addEventListener("click", () => sendQuestion(btn.dataset.quick));
  });

  $("chatMessages")?.addEventListener("click", (e) => {
    const sBtn = e.target.closest("[data-sugg]");
    if (!sBtn || isSending) return;
    sendQuestion(sBtn.dataset.sugg);
  });

  $("newChatBtn").addEventListener("click", startNewChat);
  $("historyToggleBtn").addEventListener("click", () => {
    $("historyPane").classList.toggle("is-open");
  });
  $("chatSearch").addEventListener("input", (e) => {
    searchTerm = e.target.value;
    renderSessions();
  });

  window.addEventListener("sarisen:langchange", () => {
    if (!activeSessionId) renderWelcome();
    else $("sourceBadge").textContent = t("asst_badge");
  });

  loadSessions();
})();
