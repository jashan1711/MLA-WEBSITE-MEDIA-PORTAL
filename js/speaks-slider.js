(() => {
  const track = document.querySelector("#speaks-videos");
  if (!track) return;

  const videos = window.speaksVideos;
  if (!Array.isArray(videos)) {
    throw new Error("MLA Speaks video list is unavailable.");
  }

  track.innerHTML = videos.map((videoId, index) => `
    <article class="speaks-video-card" role="group" aria-roledescription="slide" aria-label="Video ${index + 1} of ${videos.length}">
      <iframe
        class="speaks-video"
        src="https://www.youtube-nocookie.com/embed/${encodeURIComponent(videoId)}"
        title="MLA Speaks video ${index + 1}"
        loading="lazy"
        referrerpolicy="strict-origin-when-cross-origin"
        allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
        allowfullscreen
      ></iframe>
    </article>
  `).join("");

  const slides = [...track.querySelectorAll(".speaks-video-card")];
  const arrows = [...document.querySelectorAll("[data-speaks-direction]")];
  const pagination = document.querySelector("#speaks-pagination");
  if (!pagination) {
    throw new Error("MLA Speaks pagination controls are unavailable.");
  }

  pagination.innerHTML = slides.map((_, index) => `
    <button class="speaks-pagination-dot" type="button" data-speaks-page="${index}" aria-label="Go to video ${index + 1} of ${slides.length}"></button>
  `).join("");

  let selectedDot = null;
  const updateControls = () => {
    const maxScroll = track.scrollWidth - track.clientWidth;
    const firstSlide = track.querySelector(".speaks-video-card");
    const gap = Number.parseFloat(getComputedStyle(track).columnGap) || 0;
    const step = firstSlide.getBoundingClientRect().width + gap;
    const activeVideo = selectedDot ?? (maxScroll <= 1
      ? 0
      : Math.min(slides.length - 1, Math.round(track.scrollLeft / step)));
    pagination.querySelectorAll("[data-speaks-page]").forEach((dot) => {
      if (Number(dot.dataset.speaksPage) === activeVideo) {
        dot.setAttribute("aria-current", "page");
      } else {
        dot.removeAttribute("aria-current");
      }
    });

  };

  arrows.forEach((arrow) => {
    arrow.addEventListener("click", () => {
      const firstSlide = track.querySelector(".speaks-video-card");
      if (!firstSlide) return;
      const direction = Math.sign(Number(arrow.dataset.speaksDirection));
      const maxScroll = track.scrollWidth - track.clientWidth;
      selectedDot = null;
      if (direction > 0 && track.scrollLeft >= maxScroll - 1) {
        track.scrollTo({ left: 0, behavior: "smooth" });
        return;
      }
      if (direction < 0 && track.scrollLeft <= 1) {
        track.scrollTo({ left: maxScroll, behavior: "smooth" });
        return;
      }

      const gap = Number.parseFloat(getComputedStyle(track).columnGap) || 0;
      track.scrollBy({
        left: (firstSlide.getBoundingClientRect().width + gap) * direction,
        behavior: "smooth"
      });
    });
  });

  pagination.addEventListener("click", (event) => {
    const dot = event.target.closest("[data-speaks-page]");
    if (!dot) return;
    const page = Number(dot.dataset.speaksPage);
    const targetSlide = slides[Math.min(page, slides.length - 1)];
    selectedDot = page;
    updateControls();
    track.scrollTo({
      left: targetSlide.getBoundingClientRect().left - track.getBoundingClientRect().left + track.scrollLeft,
      behavior: "smooth"
    });
  });

  track.addEventListener("scroll", updateControls, { passive: true });
  ["pointerdown", "touchstart", "wheel"].forEach((eventName) => {
    track.addEventListener(eventName, () => {
      selectedDot = null;
    }, { passive: true });
  });
  window.addEventListener("resize", () => {
    selectedDot = null;
    updateControls();
  });
  updateControls();
})();
