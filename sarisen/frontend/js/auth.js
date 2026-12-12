/* Login, registration, and forgot-password page script. */
(function () {
  if (Token.get()) { location.href = "dashboard.html"; return; }

  const tabs = document.querySelectorAll(".auth-tab");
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

  function showTab(name) {
    const activeTab = name === "forgot" ? "login" : name;
    tabs.forEach((t) => t.classList.toggle("active", t.dataset.tab === activeTab));
    loginForm.style.display = name === "login" ? "block" : "none";
    registerForm.style.display = name === "register" ? "block" : "none";
    forgotForm.style.display = name === "forgot" ? "block" : "none";
    if (demoHint) demoHint.style.display = name === "login" ? "" : "none";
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
    button.disabled = true;
    const original = button.textContent;
    button.textContent = "Please wait…";
    try {
      const res = await api(path, { method: "POST", body: payload });
      Token.set(res.token);
      Store.set(res.store);
      location.href = "dashboard.html";
    } catch (e) {
      fail(e.message);
      button.disabled = false;
      button.textContent = original;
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
    btn.disabled = true;
    const original = btn.textContent;
    btn.textContent = "Verifying…";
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
      btn.disabled = false;
      btn.textContent = original;
    }
  });

  document.getElementById("useDemo").addEventListener("click", () => {
    showTab("login");
    document.getElementById("loginEmail").value = "demo@sarisen.app";
    document.getElementById("loginPassword").value = "demo1234";
  });
})();
