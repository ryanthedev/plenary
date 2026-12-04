(() => {
  "use strict";

  const root = document.documentElement;
  const themeToggle = document.getElementById("themeToggle");
  const themeLabel = document.getElementById("themeLabel");
  const themeMeta = document.querySelector('meta[name="theme-color"]');

  function applyTheme(theme) {
    root.setAttribute("data-theme", theme);
    const isDark = theme === "dark";
    if (themeToggle) {
      themeToggle.setAttribute("aria-pressed", String(isDark));
      themeToggle.setAttribute("aria-label", isDark ? "Switch to Warm Studio light theme" : "Switch to Obsidian dark theme");
    }
    if (themeLabel) themeLabel.textContent = isDark ? "Obsidian" : "Warm";
    if (themeMeta) themeMeta.setAttribute("content", isDark ? "#111113" : "#F8F7F4");
    try { localStorage.setItem("plenary-brag-theme", theme); } catch {}
  }

  const savedTheme = (() => {
    try { return localStorage.getItem("plenary-brag-theme"); } catch { return null; }
  })();
  applyTheme(savedTheme === "dark" ? "dark" : "light");

  if (themeToggle) {
    themeToggle.addEventListener("click", () => {
      const next = root.getAttribute("data-theme") === "dark" ? "light" : "dark";
      applyTheme(next);
    });
  }

  // Hero frame switcher
  const heroImg = document.getElementById("heroImg");
  const heroTitle = document.getElementById("heroFrameTitle");
  const heroBtns = document.querySelectorAll("[data-hero-src]");
  heroBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      heroBtns.forEach(b => {
        b.classList.remove("is-active");
        b.setAttribute("aria-selected", "false");
      });
      btn.classList.add("is-active");
      btn.setAttribute("aria-selected", "true");
      if (heroImg) {
        heroImg.src = btn.dataset.heroSrc;
        heroImg.alt = btn.dataset.heroAlt || heroImg.alt;
      }
      if (heroTitle) heroTitle.textContent = btn.dataset.heroTitle || "";
    });
  });

  // 5-capture interactive showcase theatre
  const DEMOS = [
    {
      src: "./assets/collab-live.gif",
      file: "Live Collaboration · Live Capture",
      title: "Real-Time Collaboration",
      desc: "Bo, Cy, and Ed are all on the same board here. You've got labeled cursors, a laser pointer sweep, audience emotes floating up, and Cy dropping a sticky note onto the separate notes layer so the presenter's diagram never moves.",
      alt: "Real-time collaboration in Plenary with live cursors, glowing laser pointer, sticky note annotation, and floating emotes",
      mobile: false,
    },
    {
      src: "./assets/animate-timeline.gif",
      file: "Timeline Animation · Live Capture",
      title: "Multi-Swimlane Timeline Animation",
      desc: "Flip from Draw to Animate and your diagram turns into a 7-track timeline. Shapes pop in, arrows draw along their paths, and clips dissolve or wipe across with a live playhead.",
      alt: "Plenary Animate mode playing a 7-track multi-swimlane animation timeline from 0 to 3 seconds",
      mobile: false,
    },
    {
      src: "./assets/present-walkthrough.gif",
      file: "Present Mode · Live Capture",
      title: "Present Mode & Camera Glides",
      desc: "Hit Present and all the drawing chrome disappears. You step across ordered 16:9 frames with smooth camera glides, saved views, a laser pointer, and Lock Audience so nobody bumps your slide.",
      alt: "Plenary Present mode gliding smoothly across three 16:9 presentation slides",
      mobile: false,
    },
    {
      src: "./assets/draw-and-theme.gif",
      file: "Tour & Theme Flip · Live Capture",
      title: "Interactive Tour & Instant Theme Flip",
      desc: "Zooming smoothly through the built-in 4-frame interactive tour and flipping live between Warm Studio (light) and Obsidian (dark) without losing your place.",
      alt: "Plenary interactive tour zooming into frames and toggling live between Warm Studio light mode and Obsidian dark mode",
      mobile: false,
    },
    {
      src: "./assets/mobile-animate.gif",
      file: "Phone Animate (390×844) · Live Capture",
      title: "Phone Animate (390×844)",
      desc: "Chrome on iOS in dark mode running the stripped-down 1-row 52 px scrubber. Just play, scrub, time, and a Tracks drawer if you actually want more.",
      alt: "Plenary mobile web viewport at 390 by 844 pixels in dark mode playing canvas animations with a 1-row bottom scrubber",
      mobile: true,
    },
  ];

  let activeDemo = 0;
  const demoTabs = document.querySelectorAll("[data-demo]");
  const demoImg = document.getElementById("demoImg");
  const demoMediaBox = document.getElementById("demoMediaBox");
  const demoFile = document.getElementById("demoFile");
  const demoTitle = document.getElementById("demoTitle");
  const demoDesc = document.getElementById("demoDesc");

  function setDemo(idx) {
    activeDemo = (idx + DEMOS.length) % DEMOS.length;
    const item = DEMOS[activeDemo];
    demoTabs.forEach((tab, i) => {
      const on = i === activeDemo;
      tab.classList.toggle("is-active", on);
      tab.setAttribute("aria-selected", String(on));
    });
    if (demoImg) {
      demoImg.src = item.src;
      demoImg.alt = item.alt;
    }
    if (demoMediaBox) demoMediaBox.classList.toggle("is-mobile-capture", item.mobile);
    if (demoFile) demoFile.textContent = item.file;
    if (demoTitle) demoTitle.textContent = item.title;
    if (demoDesc) demoDesc.textContent = item.desc;
  }

  demoTabs.forEach(tab => {
    tab.addEventListener("click", () => setDemo(Number(tab.dataset.demo)));
  });
  const demoPrev = document.getElementById("demoPrev");
  const demoNext = document.getElementById("demoNext");
  if (demoPrev) demoPrev.addEventListener("click", () => setDemo(activeDemo - 1));
  if (demoNext) demoNext.addEventListener("click", () => setDemo(activeDemo + 1));

  // Generic screenshot swap controls inside feature spreads
  const swapButtons = document.querySelectorAll("[data-swap-img]");
  swapButtons.forEach(btn => {
    btn.addEventListener("click", () => {
      const group = btn.closest(".window-switcher");
      if (group) {
        group.querySelectorAll("[data-swap-img]").forEach(b => {
          b.classList.remove("is-active");
          b.setAttribute("aria-selected", "false");
        });
      }
      btn.classList.add("is-active");
      btn.setAttribute("aria-selected", "true");
      const img = document.querySelector(btn.dataset.swapImg);
      const titleEl = document.querySelector(btn.dataset.swapTitle);
      if (img) {
        img.src = btn.dataset.src;
        img.alt = btn.dataset.alt || img.alt;
      }
      if (titleEl) titleEl.textContent = btn.dataset.title || "";
    });
  });

  // Tagline lane selector
  const taglineBtns = document.querySelectorAll("[data-tagline]");
  const taglinePreview = document.getElementById("taglinePreview");
  taglineBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      taglineBtns.forEach(b => b.classList.remove("is-active"));
      btn.classList.add("is-active");
      if (taglinePreview) taglinePreview.textContent = `"${btn.dataset.tagline}"`;
    });
  });

  // Copy CLI snippet
  const copyBtn = document.getElementById("copyCliBtn");
  const copyLabel = document.getElementById("copyCliLabel");
  const cliSnippet = document.getElementById("cliSnippet");
  if (copyBtn && cliSnippet) {
    copyBtn.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(cliSnippet.textContent.trim());
        if (copyLabel) copyLabel.textContent = "Copied";
        setTimeout(() => { if (copyLabel) copyLabel.textContent = "Copy"; }, 1800);
      } catch {
        if (copyLabel) copyLabel.textContent = "Select & copy";
      }
    });
  }

  // Full-size media lightbox (explicit zoom click only)
  const lightbox = document.getElementById("lightbox");
  const lightboxImg = document.getElementById("lightboxImg");
  const lightboxCaption = document.getElementById("lightboxCaption");
  const lightboxClose = document.getElementById("lightboxClose");

  document.querySelectorAll("[data-zoom-target]").forEach(btn => {
    btn.addEventListener("click", () => {
      const targetImg = document.querySelector(btn.dataset.zoomTarget);
      if (!targetImg || !lightbox || !lightboxImg) return;
      lightboxImg.src = targetImg.src;
      lightboxImg.alt = targetImg.alt;
      if (lightboxCaption) lightboxCaption.textContent = targetImg.alt;
      if (typeof lightbox.showModal === "function") lightbox.showModal();
    });
  });

  if (lightboxClose && lightbox) {
    lightboxClose.addEventListener("click", () => lightbox.close());
  }
  if (lightbox) {
    lightbox.addEventListener("click", ev => {
      if (ev.target === lightbox) lightbox.close();
    });
  }
})();
