(() => {
  const CLOUD_NAME = "enhi8bhv";
  const GALLERY_TAG = "gallery-event";
  const gallery = document.querySelector("#event-gallery");
  const homeEventGrid = document.querySelector("#event-grid");
  const containers = [gallery, homeEventGrid].filter(Boolean);
  if (containers.length === 0) return;

  let state = "idle";
  let albums = [];
  let zipLibraryPromise = null;

  const language = () => document.documentElement.lang === "en" ? "en" : "pa";
  const labels = {
    loading: { en: "Loading event photos…", pa: "ਸਮਾਗਮਾਂ ਦੀਆਂ ਤਸਵੀਰਾਂ ਲੋਡ ਹੋ ਰਹੀਆਂ ਹਨ…" },
    empty: { en: "No event photos were found.", pa: "ਸਮਾਗਮਾਂ ਦੀਆਂ ਕੋਈ ਤਸਵੀਰਾਂ ਨਹੀਂ ਮਿਲੀਆਂ।" },
    error: { en: "Event photos could not be loaded. Please try again.", pa: "ਸਮਾਗਮਾਂ ਦੀਆਂ ਤਸਵੀਰਾਂ ਲੋਡ ਨਹੀਂ ਹੋ ਸਕੀਆਂ। ਕਿਰਪਾ ਕਰਕੇ ਦੁਬਾਰਾ ਕੋਸ਼ਿਸ਼ ਕਰੋ।" },
    retry: { en: "Try again", pa: "ਦੁਬਾਰਾ ਕੋਸ਼ਿਸ਼ ਕਰੋ" },
    previous: { en: "Previous photo", pa: "ਪਿਛਲੀ ਤਸਵੀਰ" },
    next: { en: "Next photo", pa: "ਅਗਲੀ ਤਸਵੀਰ" },
    view: { en: "Open full-size photo", pa: "ਪੂਰੇ ਆਕਾਰ ਦੀ ਤਸਵੀਰ ਖੋਲ੍ਹੋ" },
    close: { en: "Close photo", pa: "ਤਸਵੀਰ ਬੰਦ ਕਰੋ" },
    lightbox: { en: "Photo viewer", pa: "ਤਸਵੀਰ ਵੇਖੋ" },
    download: { en: "Download all event photos", pa: "ਸਮਾਗਮ ਦੀਆਂ ਸਾਰੀਆਂ ਤਸਵੀਰਾਂ ਡਾਊਨਲੋਡ ਕਰੋ" },
    downloading: { en: "Preparing event photo download…", pa: "ਸਮਾਗਮ ਦੀਆਂ ਤਸਵੀਰਾਂ ਡਾਊਨਲੋਡ ਲਈ ਤਿਆਰ ਹੋ ਰਹੀਆਂ ਹਨ…" },
    downloadComplete: { en: "Download ready.", pa: "ਡਾਊਨਲੋਡ ਤਿਆਰ ਹੈ।" },
    downloadError: { en: "Photos could not be downloaded. Please try again.", pa: "ਤਸਵੀਰਾਂ ਡਾਊਨਲੋਡ ਨਹੀਂ ਹੋ ਸਕੀਆਂ। ਕਿਰਪਾ ਕਰਕੇ ਦੁਬਾਰਾ ਕੋਸ਼ਿਸ਼ ਕਰੋ।" }
  };
  let slideshowStops = [];
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);

  const lightbox = document.createElement("dialog");
  lightbox.className = "gallery-lightbox";
  lightbox.setAttribute("aria-label", labels.lightbox[language()]);
  lightbox.innerHTML = `
    <button class="gallery-lightbox-close" type="button" aria-label="${labels.close[language()]}">×</button>
    <img alt="">
  `;
  document.body.append(lightbox);
  const lightboxImage = lightbox.querySelector("img");
  lightbox.querySelector(".gallery-lightbox-close").addEventListener("click", () => lightbox.close());
  lightbox.addEventListener("click", (event) => {
    if (event.target === lightbox) lightbox.close();
  });

  function showMessage(message, retry = false) {
    const content = `<span>${labels[message][language()]}</span>${
      retry ? `<button class="button button-outline works-full-link" type="button" data-event-gallery-retry>${labels.retry[language()]}</button>` : ""
    }`;
    if (gallery) {
      gallery.className = "empty-state";
      gallery.innerHTML = content;
    }
    if (homeEventGrid) {
      homeEventGrid.innerHTML = `<div class="empty-state event-grid-message">${content}</div>`;
    }
  }

  function eventTagFromName(name) {
    const slug = name.normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "");
    return slug ? `ename-${slug}` : "";
  }

  function eventNameFromTag(tag) {
    return tag.slice("ename-".length).split("-")
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(" ");
  }

  async function fetchTaggedPhotos(tag) {
    const response = await fetch(`https://res.cloudinary.com/${encodeURIComponent(CLOUD_NAME)}/image/list/${encodeURIComponent(tag)}.json`);
    if (!response.ok) {
      throw new Error(`Cloudinary returned ${response.status} for tag "${tag}".`);
    }

    const result = await response.json();
    if (!Array.isArray(result.resources)) {
      throw new Error(`Cloudinary returned an invalid image list for tag "${tag}".`);
    }
    return result.resources;
  }

  function photoKey(photo) {
    return photo.asset_id || `${photo.public_id}:${photo.version}`;
  }

  async function fetchAlbums() {
    const eventPhotos = await fetchTaggedPhotos(GALLERY_TAG);
    const eventPhotoKeys = new Set(eventPhotos.map(photoKey));
    const eventTags = new Set();

    eventPhotos.forEach((photo) => {
      const eventTitle = photo.context?.custom?.event_title?.trim();
      const eventTag = eventTitle ? eventTagFromName(eventTitle) : "";
      if (eventTag) {
        eventTags.add(eventTag);
      } else {
        console.warn("Cloudinary event photo is missing a usable event_title for its ename tag:", photo.public_id);
      }
    });

    const taggedAlbums = await Promise.all([...eventTags].map(async (tag) => {
      const photos = await fetchTaggedPhotos(tag);
      const uniquePhotos = new Map();
      photos.forEach((photo) => {
        if (eventPhotoKeys.has(photoKey(photo)) && photo.public_id && photo.version && photo.format) {
          uniquePhotos.set(photoKey(photo), photo);
        }
      });

      return {
        name: eventNameFromTag(tag),
        photos: [...uniquePhotos.values()].sort((first, second) =>
          (Date.parse(second.created_at) || 0) - (Date.parse(first.created_at) || 0)
        )
      };
    }));

    return taggedAlbums
      .filter((album) => album.photos.length > 0)
      .sort((first, second) => (Date.parse(second.photos[0].created_at) || 0) - (Date.parse(first.photos[0].created_at) || 0));
  }

  function imageUrl(photo, width) {
    const publicId = encodeURIComponent(photo.public_id).replace(/%2F/g, "/");
    return `https://res.cloudinary.com/${encodeURIComponent(CLOUD_NAME)}/image/upload/f_auto,q_auto,w_${width}/v${encodeURIComponent(photo.version)}/${publicId}.${encodeURIComponent(photo.format)}`;
  }

  function downloadUrl(photo) {
    const publicId = encodeURIComponent(photo.public_id).replace(/%2F/g, "/");
    return `https://res.cloudinary.com/${encodeURIComponent(CLOUD_NAME)}/image/upload/q_auto/v${encodeURIComponent(photo.version)}/${publicId}.${encodeURIComponent(photo.format)}`;
  }

  function loadZipLibrary() {
    if (window.JSZip) return Promise.resolve(window.JSZip);
    if (!zipLibraryPromise) {
      zipLibraryPromise = new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://cdnjs.cloudflare.com/ajax/libs/jszip/3.10.1/jszip.min.js";
        script.onload = () => window.JSZip ? resolve(window.JSZip) : reject(new Error("JSZip did not initialize."));
        script.onerror = () => reject(new Error("JSZip could not be loaded."));
        document.head.append(script);
      });
    }
    return zipLibraryPromise;
  }

  async function downloadAlbum(album, button) {
    const status = button.closest(".event-showcase-card").querySelector("[data-event-download-status]");
    button.disabled = true;
    status.hidden = false;
    status.textContent = labels.downloading[language()];
    try {
      const JSZip = await loadZipLibrary();
      const zip = new JSZip();
      await Promise.all(album.photos.map(async (photo, index) => {
        const response = await fetch(downloadUrl(photo));
        if (!response.ok) throw new Error(`Photo download returned ${response.status}.`);
        const photoName = photo.public_id.split("/").pop().replace(/[^a-z0-9._-]/gi, "-");
        zip.file(`${String(index + 1).padStart(3, "0")}-${photoName}.${photo.format}`, await response.blob());
      }));

      const archive = await zip.generateAsync({ type: "blob" });
      const archiveUrl = URL.createObjectURL(archive);
      const link = document.createElement("a");
      const archiveName = album.name.normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "event-photos";
      link.href = archiveUrl;
      link.download = `${archiveName}.zip`;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(archiveUrl), 1000);
      status.textContent = labels.downloadComplete[language()];
    } catch (error) {
      console.error("Event photo download failed:", error);
      status.textContent = labels.downloadError[language()];
    } finally {
      button.disabled = false;
    }
  }

  function showSlide(carousel, nextIndex) {
    const slides = [...carousel.querySelectorAll(".event-showcase-slide")];
    if (slides.length === 0) return;

    const index = (nextIndex + slides.length) % slides.length;
    slides.forEach((slide, slideIndex) => {
      slide.hidden = slideIndex !== index;
    });
    carousel.dataset.activeSlide = String(index);
    carousel.querySelector("[data-event-slide-count]").textContent = `${index + 1} / ${slides.length}`;
  }

  function clearSlideshowTimers() {
    slideshowStops.forEach((stop) => stop());
    slideshowStops = [];
  }

  function startSlideshows() {
    clearSlideshowTimers();
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reducedMotion) return;

    containers.forEach((container) => {
      container.querySelectorAll("[data-event-carousel]").forEach((carousel) => {
        const slides = carousel.querySelectorAll(".event-showcase-slide");
        if (slides.length < 2) return;

        const interval = container === homeEventGrid ? 4000 : 5000;
        let timer = null;
        const start = () => {
          if (timer === null) {
            timer = window.setInterval(() => {
              showSlide(carousel, Number(carousel.dataset.activeSlide) + 1);
            }, interval);
          }
        };
        const stop = () => {
          if (timer !== null) {
            window.clearInterval(timer);
            timer = null;
          }
        };

        carousel.addEventListener("mouseenter", stop);
        carousel.addEventListener("mouseleave", start);
        carousel.addEventListener("focusin", stop);
        carousel.addEventListener("focusout", (event) => {
          if (!carousel.contains(event.relatedTarget)) start();
        });
        slideshowStops.push(stop);
        start();
      });
    });
  }

  function renderAlbum(album, inHomePage = false, albumIndex = 0) {
    return `
      <article class="${inHomePage ? "event-card " : ""}event-showcase-card" data-event-carousel data-active-slide="0">
        <div class="event-showcase-media">
          ${album.photos.map((photo, index) => {
            const altText = photo.context?.custom?.alt || `${album.name} event photo`;
            const fullUrl = imageUrl(photo, 1600);
            return `
              <a class="event-showcase-slide" href="${escapeHtml(fullUrl)}" data-event-photo-open data-full-src="${escapeHtml(fullUrl)}" data-photo-alt="${escapeHtml(altText)}" aria-label="${labels.view[language()]}"${index > 0 ? " hidden" : ""}>
                <img src="${escapeHtml(imageUrl(photo, 600))}" alt="${escapeHtml(altText)}" loading="eager">
              </a>
            `;
          }).join("")}
          ${album.photos.length > 1 && !inHomePage ? `
            <button class="event-showcase-control event-showcase-control-previous" type="button" data-event-slide="-1" aria-label="${labels.previous[language()]}">‹</button>
            <span class="event-showcase-slide-count" data-event-slide-count aria-live="polite">1 / ${album.photos.length}</span>
            <button class="event-showcase-control event-showcase-control-next" type="button" data-event-slide="1" aria-label="${labels.next[language()]}">›</button>
          ` : ""}
          ${!inHomePage ? `
            <button class="event-album-download" type="button" data-event-album-download="${albumIndex}" aria-label="${labels.download[language()]}" title="${labels.download[language()]}">
              <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3v12m0 0 4-4m-4 4-4-4M5 17v4h14v-4"></path></svg>
            </button>
          ` : ""}
        </div>
        <div class="event-showcase-caption"><h3>${escapeHtml(album.name)}</h3><span data-event-download-status role="status" aria-live="polite" hidden></span></div>
      </article>
    `;
  }

  function renderHomeAlbums() {
    if (!homeEventGrid) return;
    const albumLimit = window.matchMedia("(max-width: 900px)").matches ? 3 : 6;
    homeEventGrid.innerHTML = albums.slice(0, albumLimit)
      .map((album, index) => renderAlbum(album, true, index)).join("");
  }

  function renderAlbums() {
    if (albums.length === 0) {
      clearSlideshowTimers();
      showMessage("empty");
      return;
    }

    if (gallery) {
      gallery.className = "event-photo-album";
      gallery.innerHTML = albums.map((album, index) => renderAlbum(album, false, index)).join("");
    }
    renderHomeAlbums();
    startSlideshows();
  }

  const homeEventBreakpoint = window.matchMedia("(max-width: 900px)");
  homeEventBreakpoint.addEventListener("change", () => {
    if (state === "ready") renderAlbums();
  });

  async function loadAlbums() {
    if (state === "loading") {
      showMessage("loading");
      return;
    }
    if (state === "ready") {
      renderAlbums();
      return;
    }

    state = "loading";
    showMessage("loading");
    try {
      albums = await fetchAlbums();
      state = "ready";
      renderAlbums();
    } catch (error) {
      console.error("Cloudinary event galleries failed to load:", error);
      state = "error";
      showMessage("error", true);
    }
  }

  containers.forEach((container) => {
    container.addEventListener("click", (event) => {
      const downloadButton = event.target.closest("[data-event-album-download]");
      const slideControl = event.target.closest("[data-event-slide]");
      if (downloadButton) {
        downloadAlbum(albums[Number(downloadButton.dataset.eventAlbumDownload)], downloadButton);
      } else if (slideControl) {
        const carousel = slideControl.closest("[data-event-carousel]");
        const currentIndex = Number(carousel.dataset.activeSlide);
        showSlide(carousel, currentIndex + Number(slideControl.dataset.eventSlide));
      } else if (event.target.closest("[data-event-gallery-retry]")) {
        state = "idle";
        loadAlbums();
      } else {
        const photoLink = event.target.closest("[data-event-photo-open]");
        if (!photoLink) return;
        event.preventDefault();
        lightbox.setAttribute("aria-label", labels.lightbox[language()]);
        lightbox.querySelector(".gallery-lightbox-close").setAttribute("aria-label", labels.close[language()]);
        lightboxImage.src = photoLink.dataset.fullSrc;
        lightboxImage.alt = photoLink.dataset.photoAlt;
        lightbox.showModal();
      }
    });
  });

  document.querySelector("#language-toggle")?.addEventListener("click", () => {
    window.setTimeout(() => {
      if (state === "ready") renderAlbums();
      else if (state === "error") showMessage("error", true);
      else if (state === "loading") showMessage("loading");
    }, 0);
  });

  loadAlbums();
})();
