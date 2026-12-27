(() => {
  const languageToggle = document.querySelector("#language-toggle");
  const menuToggle = document.querySelector(".menu-toggle");
  const navigation = document.querySelector("#primary-nav");
  const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!reduceMotion && "IntersectionObserver" in window) {
    const revealSelector = ".section-heading, .card-grid > *, .event-photo-album > *, .work-project-grid > *, .social-cards > *";
    const revealObserver = new IntersectionObserver((entries) => {
      entries.forEach((entry) => {
        if (!entry.isIntersecting) return;
        entry.target.classList.add("is-visible");
        revealObserver.unobserve(entry.target);
      });
    }, { threshold: 0.12, rootMargin: "0px 0px -24px 0px" });

    const observeReveals = (node) => {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      const targets = [];
      if (node.matches(revealSelector)) targets.push(node);
      targets.push(...node.querySelectorAll(revealSelector));
      targets.forEach((target) => {
        if (target.classList.contains("motion-reveal")) return;
        const siblingIndex = [...target.parentElement.children].indexOf(target);
        target.style.setProperty("--motion-order", String(Math.min(siblingIndex, 4)));
        target.classList.add("motion-reveal");
        revealObserver.observe(target);
      });
    };

    observeReveals(document.body);
    new MutationObserver((records) => {
      records.forEach((record) => record.addedNodes.forEach(observeReveals));
    }).observe(document.body, { childList: true, subtree: true });
  }

  let language = "pa";
  try {
    const savedLanguage = window.localStorage.getItem("site-language");
    if (savedLanguage === "en" || savedLanguage === "pa") {
      language = savedLanguage;
    }
  } catch (_) {
    // The site still works with the Punjabi default when browser storage is unavailable.
  }
  let selectedWork = window.homeWorks?.[0]?.id || "education";

  const text = (value) => {
    const content = typeof value === "string" ? value : value[language] || value.en;
    return content.replace(/[&<>"']/g, (character) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    })[character]);
  };

  function applyLanguage() {
    document.documentElement.lang = language;
    document.body.lang = language;
    document.querySelectorAll("[data-en][data-pa]").forEach((element) => {
      element.textContent = element.dataset[language];
    });
    languageToggle.textContent = language === "pa" ? "EN" : "ਪੰ";
    languageToggle.setAttribute("aria-label", language === "pa" ? "Switch to English" : "ਪੰਜਾਬੀ ਵਿੱਚ ਬਦਲੋ");
    renderEvents();
    renderWorks();
    renderLeaders();
    renderReels();
  }

  function renderEvents() {
    const grid = document.querySelector("#event-grid");
    if (!grid) return;
    const events = window.homeEvents || [];
    if (events.length === 0) {
      grid.innerHTML = `<div class="empty-state event-grid-message">${language === "pa" ? "ਇਸ ਵੇਲੇ ਕੋਈ ਸਮਾਗਮ ਸੂਚੀਬੱਧ ਨਹੀਂ ਹੈ।" : "No events are currently listed."}</div>`;
      return;
    }

    grid.innerHTML = events.map((event) => `
      <article class="event-card">
        <div class="event-visual" role="img" aria-label="${language === "pa" ? "ਸਮਾਗਮ ਦੀ ਤਸਵੀਰ" : "Event photo"}">
          <span class="photo-placeholder-icon" aria-hidden="true">＋</span>
          <span class="event-date">${text(event.date)}</span>
        </div>
        <div class="event-copy"><h3>${text(event.title)}</h3><p>${text(event.summary)}</p></div>
      </article>
    `).join("");
  }

  function renderWorks() {
    const tabs = document.querySelector("#work-tabs");
    if (!tabs) return;
    tabs.innerHTML = window.homeWorks.map((work) => `
      <button class="tab-button" type="button" role="tab" id="tab-${work.id}" aria-controls="work-panel" aria-selected="${work.id === selectedWork}" tabindex="${work.id === selectedWork ? "0" : "-1"}" data-work="${work.id}">
        <span class="tab-icon" aria-hidden="true">${work.icon}</span><span>${text(work.title)}</span>
      </button>
    `).join("");
    const work = window.homeWorks.find((item) => item.id === selectedWork);
    document.querySelector("#work-panel").setAttribute("aria-labelledby", `tab-${work.id}`);
    document.querySelector("#work-panel").innerHTML = `
      <div class="work-project-grid">
        ${work.projects.map((project) => `
          <article class="home-work-card">
            <h3>${text(project.title)}</h3>
            <p>${text(project.description)}</p>
          </article>
        `).join("")}
      </div>
    `;
  }

  function renderLeaders() {
    const grid = document.querySelector("#leader-grid");
    if (!grid) return;
    grid.innerHTML = window.homeLeaders.map((leader) => `
      <article class="leader-card">
        <div class="leader-visual"><img src="${text({ en: leader.photo, pa: leader.photo })}" alt="${text(leader.name)}" loading="lazy"></div>
        <div class="leader-copy"><h3>${text(leader.name)}</h3><p>${text(leader.role)}</p></div>
      </article>
    `).join("");
  }

  function renderReels() {
    const grid = document.querySelector("#reel-grid");
    if (!grid || !window.instagramReels) return;
    grid.innerHTML = window.instagramReels.map((reel, reelIndex) => {
      let reelUrl = "";
      try {
        const parsedUrl = new URL(reel.url);
        if (parsedUrl.protocol === "https:" && ["instagram.com", "www.instagram.com"].includes(parsedUrl.hostname)) {
          reelUrl = parsedUrl.href;
        }
      } catch (_) {
        reelUrl = "";
      }
      const thumbnail = reel.thumbnail
        ? `<img loading="lazy" src="${text({ en: reel.thumbnail, pa: reel.thumbnail })}" alt="">`
        : "";
      const reelId = reelUrl.match(/\/reel\/([^/?]+)\//)?.[1];
      return `
        <article class="reel-card">
          <a class="reel-frame" href="${reelUrl}" target="_blank" rel="noopener noreferrer" data-reel-index="${reelIndex}" aria-label="${language === "pa" ? "ਇੰਸਟਾਗ੍ਰਾਮ 'ਤੇ ਰੀਲ ਵੇਖੋ" : "View reel on Instagram"}">
            ${thumbnail}
            <span class="reel-mark" aria-hidden="true">▶</span>
          </a>
        </article>
      `;
    }).join("");
    const reelSection = document.querySelector("#reels");
    if (reelSection) {
      const startReels = () => {
        reelSection.querySelectorAll("[data-reel-index]").forEach((frame, reelIndex) => {
          const reelId = frame.getAttribute("href")?.match(/\/reel\/([^/?]+)\//)?.[1];
          if (!reelId) return;
          const embedUrl = new URL(`https://www.instagram.com/reel/${reelId}/embed/`);
          embedUrl.searchParams.set("autoplay", "1");
          embedUrl.searchParams.set("enable_video_autoplay", "1");
          embedUrl.searchParams.set("mute", "1");
          embedUrl.searchParams.set("muted", "1");
          embedUrl.searchParams.set("playsinline", "1");
          embedUrl.searchParams.set("hidecaption", "true");
          frame.removeAttribute("href");
          frame.innerHTML = `<iframe class="reel-embed" src="${text({ en: embedUrl.href, pa: embedUrl.href })}" title="${language === "pa" ? `ਇੰਸਟਾਗ੍ਰਾਮ ਰੀਲ ${reelIndex + 1}` : `Instagram Reel ${reelIndex + 1}`}" loading="eager" scrolling="no" allow="autoplay; encrypted-media; picture-in-picture" allowtransparency="true" allowfullscreen></iframe>`;
        });
      };
      if ("IntersectionObserver" in window) {
        let firstReelStarted = false;
        const observer = new IntersectionObserver((entries) => {
          if (!entries.some((entry) => entry.isIntersecting) || firstReelStarted) return;
          firstReelStarted = true;
          startReels();
          observer.disconnect();
        }, { threshold: 0.35 });
        observer.observe(reelSection);
      } else {
        startReels();
      }
    }
  }

  languageToggle.addEventListener("click", () => {
    language = language === "pa" ? "en" : "pa";
    try {
      window.localStorage.setItem("site-language", language);
    } catch (_) {
      // Language switching remains active for the current page session.
    }
    applyLanguage();
  });

  menuToggle.addEventListener("click", () => {
    const isOpen = menuToggle.getAttribute("aria-expanded") === "true";
    menuToggle.setAttribute("aria-expanded", String(!isOpen));
    navigation.classList.toggle("is-open", !isOpen);
  });

  navigation.querySelectorAll("a").forEach((link) => {
    link.addEventListener("click", () => {
      menuToggle.setAttribute("aria-expanded", "false");
      navigation.classList.remove("is-open");
    });
  });

  const workTabs = document.querySelector("#work-tabs");
  workTabs?.addEventListener("click", (event) => {
    const tab = event.target.closest("[data-work]");
    if (!tab) return;
    selectedWork = tab.dataset.work;
    renderWorks();
  });

  workTabs?.addEventListener("keydown", (event) => {
    const tabs = [...document.querySelectorAll(".tab-button")];
    const currentIndex = tabs.indexOf(document.activeElement);
    if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
    event.preventDefault();
    const direction = event.key === "ArrowRight" ? 1 : -1;
    const nextTab = tabs[(currentIndex + direction + tabs.length) % tabs.length];
    selectedWork = nextTab.dataset.work;
    renderWorks();
    document.querySelector(`#tab-${selectedWork}`).focus();
  });

  document.querySelector("#current-year").textContent = new Date().getFullYear();
  applyLanguage();
})();
