/* Login, registration, and forgot-password page script. */
(function () {
  if (Token.get()) { location.href = "dashboard.html"; return; }

  const tabs = document.querySelectorAll(".auth-tab");
  const authTabBar = document.getElementById("authTabBar");
  const loginForm = document.getElementById("loginForm");
  const registerForm = document.getElementById("registerForm");
  const forgotForm = document.getElementById("forgotForm");
  const errBox = document.getElementById("authError");
  const okBox = document.getElementById("authSuccess");
  const demoHint = document.getElementById("authDemoHint");

  function clearAlerts() {
    errBox.style.display = "none";
    errBox.textContent = "";
    okBox.style.display = "none";
    okBox.textContent = "";
  }

  function animatePanel(el) {
    if (!el) return;
    el.classList.remove("auth-panel-enter");
    void el.offsetWidth;
    el.classList.add("auth-panel-enter");
  }

  function setButtonLoading(button, busy, labelText) {
    if (!button) return;
    if (busy) {
      button.disabled = true;
      button.classList.add("is-loading");
      button.textContent = "";
      const spin = document.createElement("span");
      spin.className = "btn-spinner";
      spin.setAttribute("aria-hidden", "true");
      const lbl = document.createElement("span");
      lbl.textContent = labelText;
      button.append(spin, lbl);
    } else {
      button.disabled = false;
      button.classList.remove("is-loading");
      button.textContent = labelText;
    }
  }

  function showTab(name) {
    const activeTab = name === "forgot" ? "login" : name;
    tabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === activeTab));
    if (authTabBar) authTabBar.classList.toggle("is-register", name === "register");
    loginForm.style.display = name === "login" ? "block" : "none";
    registerForm.style.display = name === "register" ? "block" : "none";
    forgotForm.style.display = name === "forgot" ? "block" : "none";
    if (demoHint) demoHint.style.display = name === "login" ? "" : "none";
    animatePanel(name === "register" ? registerForm : name === "forgot" ? forgotForm : loginForm);
    clearAlerts();
  }
  tabs.forEach((t) => t.addEventListener("click", () => showTab(t.dataset.tab)));

  function fail(message) {
    okBox.style.display = "none";
    errBox.textContent = message;
    errBox.style.display = "block";
  }

  function succeed(message) {
    errBox.style.display = "none";
    okBox.textContent = message;
    okBox.style.display = "block";
  }

  async function submit(payload, path, button) {
    clearAlerts();
    const original = button.textContent;
    setButtonLoading(button, true, "Please wait…");
    try {
      const res = await api(path, { method: "POST", body: payload });
      Token.set(res.token);
      Store.set(res.store);
      location.href = "dashboard.html";
    } catch (e) {
      fail(e.message);
      setButtonLoading(button, false, original);
    }
  }

  loginForm.addEventListener("submit", (e) => {
    e.preventDefault();
    submit(
      {
        email: document.getElementById("loginEmail").value.trim(),
        password: document.getElementById("loginPassword").value,
      },
      "/api/auth/login",
      loginForm.querySelector("button[type=submit]")
    );
  });

  registerForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const last = document.getElementById("regLastName").value.trim();
    const first = document.getElementById("regFirstName").value.trim();
    const middle = document.getElementById("regMiddleName").value.trim();
    if (!last || !first) {
      fail("Last name and first name are required.");
      return;
    }
    submit(
      {
        store_name: document.getElementById("regStore").value.trim(),
        owner_last_name: last,
        owner_first_name: first,
        owner_middle_name: middle,
        email: document.getElementById("regEmail").value.trim(),
        password: document.getElementById("regPassword").value,
        language: document.getElementById("regLanguage").value,
      },
      "/api/auth/register",
      registerForm.querySelector("button[type=submit]")
    );
  });

  document.getElementById("forgotLink")?.addEventListener("click", () => {
    const typedEmail = document.getElementById("loginEmail").value.trim();
    showTab("forgot");
    if (typedEmail) document.getElementById("fpEmail").value = typedEmail;
    document.getElementById(typedEmail ? "fpStore" : "fpEmail").focus();
  });

  document.getElementById("backToLoginLink")?.addEventListener("click", () => {
    showTab("login");
  });

  forgotForm?.addEventListener("submit", async (e) => {
    e.preventDefault();
    clearAlerts();
    const email = document.getElementById("fpEmail").value.trim();
    const store_name = document.getElementById("fpStore").value.trim();
    const owner_last_name = document.getElementById("fpLastName").value.trim();
    const owner_first_name = document.getElementById("fpFirstName").value.trim();
    const owner_middle_name = document.getElementById("fpMiddleName").value.trim();
    const new_password = document.getElementById("fpNewPassword").value;
    const confirm_password = document.getElementById("fpConfPassword").value;

    if (!owner_last_name || !owner_first_name) {
      fail("Last name and first name are required.");
      return;
    }
    if (new_password !== confirm_password) {
      fail("New passwords do not match.");
      return;
    }

    const btn = forgotForm.querySelector("button[type=submit]");
    const original = btn.textContent;
    setButtonLoading(btn, true, "Verifying…");
    try {
      await api("/api/auth/forgot-password", {
        method: "POST",
        body: {
          email,
          store_name,
          owner_last_name,
          owner_first_name,
          owner_middle_name,
          new_password,
        },
      });
      forgotForm.reset();
      showTab("login");
      document.getElementById("loginEmail").value = email;
      document.getElementById("loginPassword").value = "";
      succeed("Password reset! You can now log in with your new password.");
    } catch (err) {
      fail(err.message);
    } finally {
      setButtonLoading(btn, false, original);
    }
  });

  document.getElementById("useDemo").addEventListener("click", () => {
    showTab("login");
    document.getElementById("loginEmail").value = "demo@sarisen.app";
    document.getElementById("loginPassword").value = "demo1234";
  });

  const params = new URLSearchParams(location.search);
  const initialTab = params.get("tab");
  if (initialTab === "register" || initialTab === "forgot") {
    showTab(initialTab);
  } else if (params.get("demo") === "1") {
    showTab("login");
    document.getElementById("loginEmail").value = "demo@sarisen.app";
    document.getElementById("loginPassword").value = "demo1234";
  }
})();
