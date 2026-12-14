/* Public welcome landing page script: trilingual switcher, auth-aware CTA, and back-to-top button. */
(function () {
  const COPY = {
    en: {
      nav_features: "Features",
      nav_howto: "How to Use",
      nav_why: "Why SariSense",
      nav_login: "Log in",
      nav_start: "Create store",
      nav_open_dash: "Open Dashboard",
      hero_eyebrow: "Built for Philippine Sari-Sari Stores",
      hero_title: "Know what to restock, sell before it expires, and grow your sari-sari store.",
      hero_lead:
        "SariSense replaces guesswork and paper notebooks with daily sales tracking, Philippine seasonal demand forecasts, one-click profitable promos, and a store-aware AI Assistant in English, Tagalog, or Cebuano.",
      btn_create: "Create Free Store",
      btn_login: "Log in",
      btn_demo: "Try Demo Store",
      pill_lang: "English · Tagalog · Cebuano",
      pill_no_api: "Self-Hosted ML (No Paid LLM API)",
      pill_mobile: "Mobile & Desktop POS Ready",
      mini_1_k: "Smart Restock",
      mini_1_v: "Exact Qty & Budget",
      mini_2_k: "Closed-Loop Promos",
      mini_2_v: "Live Cash Recovery",
      mini_3_k: "PH Seasons",
      mini_3_v: "12 Local Occasions",
      sec_about_title: "All About SariSense",
      sec_about_sub: "Everything a sari-sari store owner needs in one simple screen — no confusing retail jargon.",
      photo_1_tag: "Fast Tap-to-Sell POS",
      photo_1_title: "Record multi-item sales in seconds",
      photo_1_desc:
        "Tap products or active combo bundles, adjust quantities, and save in one checkout. Stock updates automatically, out-of-stock items lock cleanly, and mistakes can be undone in one tap.",
      photo_2_tag: "Inventory & Expiry Control",
      photo_2_title: "Spot fast movers, slow items, and expiry dates",
      photo_2_desc:
        "Track cost price, selling price, shelf stock, Fast/Slow speed tags, and expiration alerts. Full Stock-In, Stock-Out, and edit history logs keep every unit accounted for.",
      photo_3_tag: "Growth & Philippine Seasons",
      photo_3_title: "Prepare early for fiestas, rainy days, and payday spikes",
      photo_3_desc:
        "Built around 12 Philippine seasonal occasions and local buying patterns, plus a Store Growth & Recovery Plan that turns slow or expiring goods back into cash.",
      f1_title: "Smart Restock List",
      f1_desc:
        "Shows what is running out first, how many days of stock remain, exact units to buy, and the peso capital budget you need — never negative numbers.",
      f2_title: "Seasonal & Product Forecasts",
      f2_desc:
        "Gradient Boosting ML predicts 7d, 14d, and 30d demand per item and recommends profitable new sari-sari products you do not sell yet.",
      f3_title: "1-Click Safe Promos & Combos",
      f3_desc:
        "Pairs slow or expiring items with best-sellers at whole-peso bundle prices that stay profitable, activates live in POS, and auto-ends once stock sells out.",
      f4_title: "Multi-Item POS & Undo Guard",
      f4_desc:
        "Customers buying several items? Add them all into one basket, apply active promo prices automatically, prevent zero-stock sales, or undo any entry safely.",
      f5_title: "Clean Reports & Quiet-Day Alerts",
      f5_desc:
        "View profit summaries, expired/damaged losses, and Print/PDF or CSV exports. Anomaly alerts group closed days calmly instead of spamming.",
      f6_title: "Trilingual AI Store Assistant",
      f6_desc:
        "Ask about restock budgets, top flavors, seasonal prep, or alerts in Bisaya, Tagalog, or English. Every answer matches your live store database.",
      sec_how_title: "How to Use SariSense",
      sec_how_sub: "Four easy daily steps designed for non-technical sari-sari store owners.",
      step1_num: "Step 1",
      step1_title: "Create your store & list products",
      step1_desc:
        "Sign up in Create Store (or click Try Demo Store to explore right away). Add your items with cost price, sell price, starting stock, and optional expiry date.",
      step1_where: "Inventory Page",
      step2_num: "Step 2",
      step2_title: "Tap products every time you sell",
      step2_desc:
        "Open Record Sales, tap the items your customer buys, and tap Record Sale. Your stock deducts automatically and active promos apply on their own.",
      step2_where: "Record Sales POS",
      step3_num: "Step 3",
      step3_title: "Check what to buy next",
      step3_desc:
        "Visit Dashboard and Forecasts to see Critical restock items, capital needed, 7/14/30-day charts with plain-language trend reasons, and new seasonal product ideas.",
      step3_where: "Dashboard & Forecasts",
      step4_num: "Step 4",
      step4_title: "Recover tied-up cash & ask AI",
      step4_desc:
        "Activate suggested safe discounts or Fast + Slow combos in one click, check Reports for profit/losses, or ask the AI Assistant any store question.",
      step4_where: "Recovery Plan & AI",
      sec_why_title: "Why SariSense Stands Out",
      sec_why_sub: "More than a passive POS or notebook — an active ML decision helper built for local retail.",
      why1_t: "Self-Hosted ML Models",
      why1_d: "Powered by Gradient Boosting, Isolation Forest, FSN analysis, and TF-IDF NLP — zero external LLM API fees.",
      why2_t: "Zero Contradictory Advice",
      why2_d: "Unified decision gate keeps restock priorities and pause-to-clear warnings 100% consistent.",
      why3_t: "Live Store-Driven Numbers",
      why3_d: "Zero hardcoded predictions: forecasts, top flavors, combos, and AI replies recompute from your real store data.",
      why4_t: "100% Owner-Friendly UX",
      why4_d: "Whole-number units, plain words, and technical ML details neatly tucked inside (i) info tooltips.",
      cta_title: "Ready to manage your sari-sari store with less guesswork?",
      cta_sub: "Start with your own store account or explore the live demo store right away.",
    },
    tl: {
      nav_features: "Mga Tampok",
      nav_howto: "Paano Gamitin",
      nav_why: "Bakit SariSense",
      nav_login: "Mag-login",
      nav_start: "Gumawa ng tindahan",
      nav_open_dash: "Buksan ang Dashboard",
      hero_eyebrow: "Ginawa Para sa mga Sari-Sari Store sa Pilipinas",
      hero_title: "Alamin kung ano ang ire-restock, ibenta bago mag-expire, at palaguin ang tindahan.",
      hero_lead:
        "Pinapalitan ng SariSense ang hula-hula at listahang papel gamit ang araw-araw na pagtala ng benta, hulang pana-panahon sa Pilipinas, isang pindot na promo, at AI Assistant sa Tagalog, Cebuano, o English.",
      btn_create: "Gumawa ng Libreng Tindahan",
      btn_login: "Mag-login",
      btn_demo: "Subukan ang Demo Store",
      pill_lang: "English · Tagalog · Cebuano",
      pill_no_api: "Self-Hosted ML (Walang Bayad na AI API)",
      pill_mobile: "Pwedeng-pwede sa Cellphone at PC",
      mini_1_k: "Smart Restock",
      mini_1_v: "Tamang Dami at Puhunan",
      mini_2_k: "Aktibong Promo",
      mini_2_v: "Nabawing Puhunan Live",
      mini_3_k: "Panahon sa PH",
      mini_3_v: "12 Lokal na Okasyon",
      sec_about_title: "Lahat Tungkol sa SariSense",
      sec_about_sub: "Lahat ng kailangan ng may-ari ng sari-sari store sa isang malinaw na sistema — walang nakakalitong salita.",
      photo_1_tag: "Mabilis na Tap-to-Sell POS",
      photo_1_title: "Magtala ng maraming paninda sa isang pindot",
      photo_1_desc:
        "I-tap ang mga produkto o aktibong combo, itama ang dami, at i-save agad. Kusang nababawasan ang stock, naka-lock ang ubos na item, at pwedeng i-undo kung nagkamali.",
      photo_2_tag: "Stock at Expiration Control",
      photo_2_title: "Makita ang mabilis, mabagal, at malapit nang ma-expire",
      photo_2_desc:
        "Bantayan ang puhunan, presyong benta, natitirang stock, bilis ng benta, at expiration date. May kumpletong history logs sa bawat dagdag o bawas.",
      photo_3_tag: "Paglago at Panahon sa Pilipinas",
      photo_3_title: "Maghanda nang maaga sa piyesta, tag-ulan, at petsa de peligro/sweldo",
      photo_3_desc:
        "May 12 buwanang gabay sa okasyon sa Pilipinas at Recovery Plan na ginagawang pera muli ang mabagal o malapit ma-expire na paninda.",
      f1_title: "Listahan ng Unang Bibilhin",
      f1_desc:
        "Ipinapakita kung alin ang mauubos, ilang araw na lang natitira, eksaktong dami na bibilhin, at puhunang kailangan.",
      f2_title: "Hula sa Benta at Bagong Ideya",
      f2_desc:
        "Ginagamit ang Gradient Boosting ML para sa 7d, 14d, at 30d na hula at nagmumungkahi ng mga bagong mabentang produkto.",
      f3_title: "1-Click Safe Promo at Combo",
      f3_desc:
        "Pinapares ang mabagal o pa-expire na stock sa mabentang produkto sa buong pisong presyong may kita pa rin, at kusang hihinto pag ubos na.",
      f4_title: "Maramihang Benta at Stock Guard",
      f4_desc:
        "Maraming binibili ang suki? Pagsamahin sa isang listahan, awtomatikong may promo price, at hindi makakabenta pag 0 na ang stock.",
      f5_title: "Malinaw na Ulat at Alerto",
      f5_desc:
        "Tingnan ang kita, lugi sa expired/nasira, at mag-print o mag-export ng CSV. Pinagsasama ang saradong araw para walang spam na alerto.",
      f6_title: "Trilingual AI Store Assistant",
      f6_desc:
        "Magtanong tungkol sa puhunan, mabentang flavor, o lagay ng tindahan sa Tagalog, Bisaya, o English — laging tugma sa live database mo.",
      sec_how_title: "Paano Gamitin ang SariSense",
      sec_how_sub: "Apat na simpleng hakbang araw-araw na madaling sundan ng kahit sinong tindera.",
      step1_num: "Hakbang 1",
      step1_title: "Gumawa ng tindahan at maglista ng paninda",
      step1_desc:
        "Mag-register sa Create Store (o subukan agad ang Demo Store). Ilagay ang mga produkto, puhunan, presyo, bilang ng stock, at expiration kung meron.",
      step1_where: "Pahina ng Inventory",
      step2_num: "Hakbang 2",
      step2_title: "I-tap ang benta sa tuwing may bibili",
      step2_desc:
        "Buksan ang Record Sales, i-tap ang mga biniling produkto, at i-save. Kusang mababawasan ang stock at papasok ang aktibong promo.",
      step2_where: "Record Sales POS",
      step3_num: "Hakbang 3",
      step3_title: "Tingnan kung ano ang bibilhin sunod",
      step3_desc:
        "Buksan ang Dashboard at Forecasts para makita ang Critical restock items, puhunang kailangan, at simpleng dahilan kung bakit tumaas o bumaba ang benta.",
      step3_where: "Dashboard at Forecasts",
      step4_num: "Hakbang 4",
      step4_title: "Mag-promo ng stock at magtanong sa AI",
      step4_desc:
        "I-activate ang mungkahing discount o combo sa isang click, suriin ang Reports, o magtanong sa AI Assistant kahit anong oras.",
      step4_where: "Recovery Plan at AI",
      sec_why_title: "Bakit Kakaiba ang SariSense",
      sec_why_sub: "Hindi lang simpleng listahan ng benta — aktibong katulong sa pagdedesisyon ng tindahan.",
      why1_t: "Sariling ML Models",
      why1_d: "May Gradient Boosting, Isolation Forest, FSN analysis, at TF-IDF NLP — walang bayad na AI API.",
      why2_t: "Walang Magkasalungat na Payo",
      why2_d: "Magkasundo ang listahan ng bibilhin at listahan ng ihihinto muna para ibenta ang lumang stock.",
      why3_t: "Totoo at Live na Numero",
      why3_d: "Walang nakapirming hula: lahat ng datos ay kusang nag-a-update base sa totoong benta ng tindahan mo.",
      why4_t: "Madaling Intindihin",
      why4_d: "Buong bilang sa stock, simpleng paliwanag sa bawat chart, at nakatago ang teknikal na formula sa (i) icon.",
      cta_title: "Handa na bang pamahalaan ang tindahan nang walang hula-hula?",
      cta_sub: "Gumawa ng sariling tindahan o subukan muna ang live demo account ngayon.",
    },
    ceb: {
      nav_features: "Mga Feature",
      nav_howto: "Unsaon Paggamit",
      nav_why: "Ngano SariSense",
      nav_login: "Log in",
      nav_start: "Paghimo og tindahan",
      nav_open_dash: "Ablihi ang Dashboard",
      hero_eyebrow: "Gihimo Para sa mga Sari-Sari Store sa Pilipinas",
      hero_title: "Hibaw-i unsay paliton sunod, ibaligya sa dili pa ma-expire, ug padak-a ang tindahan.",
      hero_lead:
        "Gipulihan sa SariSense ang tagna-tagna ug notebook gamit ang paspas nga pag-record sa halin, seasonal demand forecast sa Pilipinas, 1-click promo ug combo, ug AI Assistant sa Bisaya, Tagalog, o English.",
      btn_create: "Paghimo og Libreng Tindahan",
      btn_login: "Log in",
      btn_demo: "Sulayi ang Demo Store",
      pill_lang: "Bisaya · Tagalog · English",
      pill_no_api: "Self-Hosted ML (Walay Bayad nga AI API)",
      pill_mobile: "Sayon Gamiton sa Cellphone ug PC",
      mini_1_k: "Smart Restock",
      mini_1_v: "Sakto nga Gidaghanon ug Puhunan",
      mini_2_k: "Active Promos",
      mini_2_v: "Live nga Nabawi nga Cash",
      mini_3_k: "Seasons sa PH",
      mini_3_v: "12 ka Lokal nga Okasyon",
      sec_about_title: "Tanan Bahin sa SariSense",
      sec_about_sub: "Tanan nga gikinahanglan sa tag-iya og sari-sari store sa usa ka sayon nga website — walay libog nga terms.",
      photo_1_tag: "Paspas nga Tap-to-Sell POS",
      photo_1_title: "Pag-record og daghang halin sa pipila ka segundo",
      photo_1_desc:
        "Pindota lang ang mga produkto o aktibong combo, usba ang kadaghanon, ug i-save dungan. Awtomatik makuhaan ang stock, ma-lock ang hurot na, ug pwede ma-undo kung nasayop.",
      photo_2_tag: "Inventory ug Expiration Control",
      photo_2_title: "Makita dayon ang kusog, hinay, ug hapit na ma-expire",
      photo_2_desc:
        "Bantayi ang puhunan, presyo sa baligya, nahibilin nga stock, paspas o hinay nga halin, ug expiration date. Kompleto ang history logs sa sulod ug gawas sa stock.",
      photo_3_tag: "Pagtubo ug Pinoy Seasons",
      photo_3_title: "Pangandam og sayo para sa piyesta, ting-uwan, ug sweldo",
      photo_3_desc:
        "Gibase sa 12 ka buwanang okasyon sa Pilipinas plus Store Growth & Recovery Plan aron mahimong cash balik ang hinay o hapit ma-expire nga stocks.",
      f1_title: "Listahan sa Unahon og Palit",
      f1_desc:
        "Magpakita unsay hapit mahurot, pila ka adlaw na lang nahibilin, eksaktong buok nga paliton, ug pila ka peso nga puhunan ang andamon.",
      f2_title: "Seasonal ug Product Forecasts",
      f2_desc:
        "Ang Gradient Boosting ML motagna sa 7d, 14d, ug 30d nga panginahanglan ug mosugyot og bag-ong halinon nga paninda.",
      f3_title: "1-Click Safe Promos ug Combos",
      f3_desc:
        "Ipares ang hinay o hapit ma-expire sa kusog nga paninda sa whole-peso bundle nga may ginansya gihapon, ug awtomatik mo-stop inig hurot sa stock.",
      f4_title: "Multi-Item POS ug Zero-Stock Lock",
      f4_desc:
        "Daghang gipalit ang suki? Isulod tanan sa usa ka basket, awtomatik ang promo price, ug dili makabaligya kung 0 na ang stock.",
      f5_title: "Limpyo nga Reports ug Alerts",
      f5_desc:
        "Tan-awa ang ginansya, alkansi sa expired/guba, ug i-print o i-export sa CSV. Gi-grupo ang sirado nga mga adlaw aron dili samok ang alerts.",
      f6_title: "Trilingual AI Store Assistant",
      f6_desc:
        "Pangutana bahin sa puhunan, sikat nga flavor, o alerto sa Bisaya, Tagalog, o English — tanang tubag gikan sa tinuod nga database sa imong tindahan.",
      sec_how_title: "Unsaon Paggamit ang SariSense",
      sec_how_sub: "Upat ka sayon nga lakang adlaw-adlaw nga masabtan dayon bisan dili techy ang tag-iya.",
      step1_num: "Lakang 1",
      step1_title: "Paghimo og tindahan ug lista sa produkto",
      step1_desc:
        "Pag-sign up sa Create Store (o pindota ang Sulayi ang Demo Store). Ibutang ang imong mga paninda, puhunan, presyo, stock, ug expiration kung naa.",
      step1_where: "Inventory Page",
      step2_num: "Lakang 2",
      step2_title: "I-tap ang halin matag palit sa kustomer",
      step2_desc:
        "Ablihi ang Record Sales, pindota ang gipalit sa suki, ug i-save. Awtomatik makuhaan ang imong stock ug mogana dayon ang active promos.",
      step2_where: "Record Sales POS",
      step3_num: "Lakang 3",
      step3_title: "Susiha unsay paliton sunod",
      step3_desc:
        "Tan-awa ang Dashboard ug Forecasts aron makita ang Critical nga palitunon, budget nga andamon, ug klarong rason nganong nisaka o niubos ang halin.",
      step3_where: "Dashboard ug Forecasts",
      step4_num: "Lakang 4",
      step4_title: "Bawia ang cash ug pangutana sa AI",
      step4_desc:
        "Pindota ang Apply Promo o Activate Combo sa Recovery Plan, tan-awa ang Reports, o pangutana sa AI Assistant gamit ang Bisaya, Tagalog, o English.",
      step4_where: "Recovery Plan ug AI",
      sec_why_title: "Ngano Lahi ang SariSense",
      sec_why_sub: "Dili lang ordinaryo nga lista-lista — aktibong katabang nga modesisyon para sa imong tindahan.",
      why1_t: "Self-Hosted ML Models",
      why1_d: "Naggamit og Gradient Boosting, Isolation Forest, FSN analysis, ug TF-IDF NLP — walay bayad nga AI API.",
      why2_t: "Walay Nagkasumpaki nga Tambag",
      why2_d: "Nagkasinabot ang Smart Restock ug Recovery Plan aron dili ka libogon unsay paliton ug unsay i-promo.",
      why3_t: "Live ug Dili Hardcoded",
      why3_d: "Tanang forecast, sikat nga flavor, combo, ug tubag sa AI mag-usab-usab base sa tinuod nga halin sa imong tindahan.",
      why4_t: "Sayon Sabton sa Tindahan",
      why4_d: "Whole numbers lang sa stock/buok, klaro nga Bisaya/Tagalog/English, ug gitago ang formulas sa (i) tooltips.",
      cta_title: "Andam na ba ka magdumala sa imong sari-sari store nga walay tagna-tagna?",
      cta_sub: "Paghimo og kaugalingong store account o sulayi una ang live demo karon dayon.",
    },
  };

  function initialLang() {
    const saved = (localStorage.getItem("sarisen_landing_lang") || "").toLowerCase();
    if (COPY[saved]) return saved;
    try {
      const st = JSON.parse(localStorage.getItem("sarisen_store") || "null");
      const sl = String(st?.language || "").toLowerCase();
      if (COPY[sl]) return sl;
    } catch { /* ignore */ }
    return "en";
  }

  let lang = initialLang();

  function applyLang(next) {
    lang = COPY[next] ? next : "en";
    localStorage.setItem("sarisen_landing_lang", lang);
    document.documentElement.lang = lang === "en" ? "en" : "fil";
    const dict = COPY[lang];
    document.querySelectorAll("[data-l18n]").forEach((el) => {
      const key = el.getAttribute("data-l18n");
      if (key && dict[key] !== undefined) el.textContent = dict[key];
    });
    document.querySelectorAll("[data-landing-lang]").forEach((btn) => {
      const isAct = btn.dataset.landingLang === lang;
      btn.classList.toggle("active", isAct);
      btn.setAttribute("aria-pressed", String(isAct));
    });
  }

  document.querySelectorAll("[data-landing-lang]").forEach((btn) => {
    btn.addEventListener("click", () => applyLang(btn.dataset.landingLang));
  });

  // Update CTAs when user is already logged in so they can jump straight to Dashboard.
  const hasToken = Boolean(localStorage.getItem("sarisen_token"));
  if (hasToken) {
    const navLogin = document.getElementById("navLoginBtn");
    const navStart = document.getElementById("navStartBtn");
    const heroPrimary = document.getElementById("heroCreateBtn");
    const heroLogin = document.getElementById("heroLoginBtn");
    const ctaPrimary = document.getElementById("ctaStartBtn");
    if (navLogin) navLogin.style.display = "none";
    if (navStart) {
      navStart.href = "dashboard.html";
      navStart.setAttribute("data-l18n", "nav_open_dash");
    }
    if (heroPrimary) {
      heroPrimary.href = "dashboard.html";
      heroPrimary.setAttribute("data-l18n", "nav_open_dash");
    }
    if (heroLogin) heroLogin.style.display = "none";
    if (ctaPrimary) {
      ctaPrimary.href = "dashboard.html";
      ctaPrimary.setAttribute("data-l18n", "nav_open_dash");
    }
  }

  applyLang(lang);

  // Floating scroll-to-top button matching post-login pages.
  const topBtn = document.createElement("button");
  topBtn.type = "button";
  topBtn.className = "back-to-top-btn";
  topBtn.setAttribute("aria-label", "Back to top");
  topBtn.setAttribute("title", "Back to top");
  topBtn.innerHTML = '<i class="bi bi-arrow-up"></i>';
  document.body.appendChild(topBtn);

  const toggleTopBtn = () => topBtn.classList.toggle("is-visible", window.scrollY > 360);
  window.addEventListener("scroll", toggleTopBtn, { passive: true });
  topBtn.addEventListener("click", () => window.scrollTo({ top: 0, behavior: "smooth" }));
  toggleTopBtn();
})();
