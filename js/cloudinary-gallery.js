(() => {
  const CLOUD_NAME = "enhi8bhv";
  const TAG = "gallery-photos";

  const mediaContent = document.querySelector("#media-content");
  if (!mediaContent) return;

  let state = "idle";
  let photos = [];

  const language = () => document.documentElement.lang === "en" ? "en" : "pa";
  const labels = {
    loading: { en: "Loading photos…", pa: "ਤਸਵੀਰਾਂ ਲੋਡ ਹੋ ਰਹੀਆਂ ਹਨ…" },
    empty: { en: "No photos were found.", pa: "ਕੋਈ ਤਸਵੀਰ ਨਹੀਂ ਮਿਲੀ।" },
    error: { en: "Photos could not be loaded. Please try again.", pa: "ਤਸਵੀਰਾਂ ਲੋਡ ਨਹੀਂ ਹੋ ਸਕੀਆਂ। ਕਿਰਪਾ ਕਰਕੇ ਦੁਬਾਰਾ ਕੋਸ਼ਿਸ਼ ਕਰੋ।" },
    retry: { en: "Try again", pa: "ਦੁਬਾਰਾ ਕੋਸ਼ਿਸ਼ ਕਰੋ" },
    view: { en: "Open full-size photo", pa: "ਪੂਰੇ ਆਕਾਰ ਦੀ ਤਸਵੀਰ ਖੋਲ੍ਹੋ" },
    download: { en: "Download photo", pa: "ਤਸਵੀਰ ਡਾਊਨਲੋਡ ਕਰੋ" },
    close: { en: "Close photo", pa: "ਤਸਵੀਰ ਬੰਦ ਕਰੋ" },
    lightbox: { en: "Photo viewer", pa: "ਤਸਵੀਰ ਵੇਖੋ" }
  };
  const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (character) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  })[character]);

  function showMessage(message, action) {
    mediaContent.className = "empty-state";
    mediaContent.innerHTML = `<span>${labels[message][language()]}</span>${
      action ? `<button class="button button-outline works-full-link" type="button" data-gallery-retry>${labels[action][language()]}</button>` : ""
    }`;
  }

  function imageUrl(photo, width, attachment = false) {
    const publicId = encodeURIComponent(photo.public_id).replace(/%2F/g, "/");
    const transformations = ["f_auto", "q_auto", `w_${width}`];
    if (attachment) transformations.push("fl_attachment");
    return `https://res.cloudinary.com/${encodeURIComponent(CLOUD_NAME)}/image/upload/${transformations.join(",")}/v${encodeURIComponent(photo.version)}/${publicId}.${encodeURIComponent(photo.format)}`;
  }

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

  async function fetchPhotos() {
    if (!CLOUD_NAME || CLOUD_NAME === "YOUR_CLOUD_NAME" || !TAG) {
      throw new Error("Set CLOUD_NAME and the Cloudinary gallery tag in js/cloudinary-gallery.js.");
    }

    const response = await fetch(`https://res.cloudinary.com/${encodeURIComponent(CLOUD_NAME)}/image/list/${encodeURIComponent(TAG)}.json`);
    if (!response.ok) {
      throw new Error(`Cloudinary returned ${response.status} for tag "${TAG}".`);
    }
    const result = await response.json();
    if (!Array.isArray(result.resources)) {
      throw new Error(`Cloudinary returned an invalid image list for tag "${TAG}".`);
    }

    const uniquePhotos = new Map();
    result.resources.forEach((photo) => {
      if (photo.public_id && photo.version && photo.format) {
        uniquePhotos.set(photo.public_id, photo);
      }
    });

    return [...uniquePhotos.values()].sort((first, second) => {
      const firstDate = Date.parse(first.created_at) || 0;
      const secondDate = Date.parse(second.created_at) || 0;
      return secondDate - firstDate || Number(second.version) - Number(first.version);
    });
  }

  function renderPhotos() {
    mediaContent.className = "";
    mediaContent.innerHTML = `
      <div class="card-grid cloudinary-gallery">
        ${photos.map((photo) => {
          const altText = photo.context?.custom?.alt || photo.public_id.split("/").pop().replace(/[-_]/g, " ");
          const fullUrl = imageUrl(photo, 1600);
          return `
            <div class="cloudinary-gallery-photo">
              <a class="cloudinary-gallery-open" href="${escapeHtml(fullUrl)}" data-gallery-open data-full-src="${escapeHtml(fullUrl)}" data-photo-alt="${escapeHtml(altText)}" aria-label="${labels.view[language()]}">
                <img src="${escapeHtml(imageUrl(photo, 600))}" alt="${escapeHtml(altText)}" loading="eager">
              </a>
              <a class="cloudinary-gallery-download" href="${escapeHtml(imageUrl(photo, 1600, true))}" download aria-label="${labels.download[language()]}" title="${labels.download[language()]}">
                <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M12 3v12m0 0 4-4m-4 4-4-4M5 17v4h14v-4"></path></svg>
              </a>
            </div>
          `;
        }).join("")}
      </div>
    `;
  }

  function loadGallery() {
    if (state === "loading") {
      showMessage("loading");
      return;
    }
    if (state === "ready") {
      if (photos.length === 0) showMessage("empty");
      else renderPhotos();
      return;
    }

    state = "loading";
    showMessage("loading");
    fetchPhotos().then((items) => {
      photos = items;
      state = "ready";
      if (photos.length === 0) showMessage("empty");
      else renderPhotos();
    }).catch((error) => {
      console.error("Cloudinary gallery failed to load:", error);
      state = "error";
      showMessage("error", "retry");
    });
  }

  window.renderCloudinaryGallery = loadGallery;

  mediaContent.addEventListener("click", (event) => {
    if (event.target.closest("[data-gallery-retry]")) {
      state = "idle";
      loadGallery();
    } else {
      const photoLink = event.target.closest("[data-gallery-open]");
      if (!photoLink) return;
      event.preventDefault();
      lightbox.setAttribute("aria-label", labels.lightbox[language()]);
      lightbox.querySelector(".gallery-lightbox-close").setAttribute("aria-label", labels.close[language()]);
      lightboxImage.src = photoLink.dataset.fullSrc;
      lightboxImage.alt = photoLink.dataset.photoAlt;
      lightbox.showModal();
    }
  });

  document.querySelector("#language-toggle")?.addEventListener("click", () => {
    window.setTimeout(() => {
      loadGallery();
    }, 0);
  });

  loadGallery();
})();
