(() => {
  const language = () => document.documentElement.lang === "en" ? "en" : "pa";
  const localText = (value) => typeof value === "object" ? (value[language()] || value.en) : value;
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);

  function renderWorks() {
    const grid = document.querySelector("#works-grid");
    if (!grid || !window.developmentWorks) return;
    const category = document.querySelector("#work-category-filter")?.value || "all";
    const location = document.querySelector("#work-location-filter")?.value || "all";
    const items = window.developmentWorks.filter((item) =>
      (category === "all" || item.category === category) &&
      (location === "all" || item.area === location)
    );
    grid.innerHTML = items.length ? items.map((item) => `
      <article class="work-card">
        <div class="work-card-copy">
          <h3>${escapeHtml(localText(item.title))}</h3>
          <p>${escapeHtml(localText(item.description))}</p>
        </div>
      </article>
    `).join("") : `<div class="empty-state">${language() === "pa" ? "ਚੁਣੇ ਹੋਏ ਫਿਲਟਰ ਨਾਲ ਕੋਈ ਤਸਦੀਕਸ਼ੁਦਾ ਕਾਰਜ ਨਹੀਂ ਮਿਲਿਆ।" : "No verified work matched the selected filters."}</div>`;
  }

  document.querySelector("#work-category-filter")?.addEventListener("change", renderWorks);
  document.querySelector("#work-location-filter")?.addEventListener("change", renderWorks);
  renderWorks();

  const mediaContent = document.querySelector("#media-content");
  function renderMedia(type) {
    if (!mediaContent) return;
    const pa = language() === "pa";
    const labels = {
      news: pa ? "ਇਸ ਵੇਲੇ ਕੋਈ ਤਸਦੀਕਸ਼ੁਦਾ ਖ਼ਬਰ ਜਾਂ ਪ੍ਰੈਸ ਰਿਲੀਜ਼ ਉਪਲਬਧ ਨਹੀਂ ਹੈ।" : "No verified news or press releases are available.",
      photos: pa ? "ਇਸ ਵੇਲੇ ਕੋਈ ਮਨਜ਼ੂਰਸ਼ੁਦਾ ਤਸਵੀਰ ਉਪਲਬਧ ਨਹੀਂ ਹੈ।" : "No approved photos are available.",
      videos: pa ? "ਇਸ ਵੇਲੇ ਕੋਈ ਮਨਜ਼ੂਰਸ਼ੁਦਾ ਵੀਡੀਓ ਲਿੰਕ ਉਪਲਬਧ ਨਹੀਂ ਹੈ।" : "No approved video links are available."
    };
    mediaContent.innerHTML = `<span>${labels[type]}</span>`;
  }
  document.querySelectorAll("[data-media]").forEach((tab) => {
    tab.addEventListener("click", () => {
      document.querySelectorAll("[data-media]").forEach((item) => item.setAttribute("aria-selected", "false"));
      tab.setAttribute("aria-selected", "true");
      renderMedia(tab.dataset.media);
    });
  });
  renderMedia(document.querySelector('[data-media][aria-selected="true"]')?.dataset.media || "photos");

  function renderEmptyEvents() {
    const pa = language() === "pa";
    const upcoming = document.querySelector("#upcoming-events");
    const past = document.querySelector("#past-events");
    if (upcoming) upcoming.textContent = pa ? "ਇਸ ਵੇਲੇ ਕੋਈ ਆਗਾਮੀ ਸਮਾਗਮ ਸੂਚੀਬੱਧ ਨਹੀਂ ਹੈ।" : "No upcoming events are currently listed.";
    if (past) past.textContent = pa ? "ਇਸ ਵੇਲੇ ਕੋਈ ਪਿਛਲਾ ਸਮਾਗਮ ਸੂਚੀਬੱਧ ਨਹੀਂ ਹੈ।" : "No past events are currently listed.";
  }
  renderEmptyEvents();

  document.querySelector("#language-toggle")?.addEventListener("click", () => {
    window.setTimeout(() => {
      renderWorks();
      renderMedia(document.querySelector('[data-media][aria-selected="true"]')?.dataset.media || "news");
      renderEmptyEvents();
    }, 0);
  });
})();
