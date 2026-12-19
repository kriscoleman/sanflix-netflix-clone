import "photoswipe/style.css";

const durationKey = "sanflix_photo_slide_seconds";
const shortcuts = {
  ArrowLeft: "previous", ArrowRight: "next", p: "autoplay", " ": "autoplay", 0: "fit", 1: "actual",
  "-": "out", "+": "in", "=": "in", t: "tags", f: "fullscreen", "?": "help", d: "duration",
  Escape: "close", BrowserBack: "close", GoBack: "close", Backspace: "close",
};
const dragStep = {
  ArrowLeft: [110, 0], ArrowRight: [-110, 0], ArrowUp: [0, 110], ArrowDown: [0, -110],
};
let active;
let openRequest = 0;
let closingFromURL = false;

async function open(items, options = {}) {
  if (!items.length || active) return;
  const request = ++openRequest;
  const scrollTop = window.scrollY;
  const { default: PhotoSwipe } = await import("photoswipe");
  if (request === openRequest && !active) show(PhotoSwipe, items, options, scrollTop);
}

function show(PhotoSwipe, items, { id, autoplay, findReturnFocus, getTags, loadTags, onTagsChanged, onSlide, onClose }, scrollTop) {
  const { displayTitle, readStore, writeStore } = window.Sanflix;
  const { original } = window.SanflixPhotos;
  const titleActions = window.SanflixTitleActions;
  const media = items.map(item => ({
    src: original(item), width: Number(item.width) || 1, height: Number(item.height) || 1,
    alt: displayTitle(item),
  }));
  const chrome = document.getElementById("photo-viewer-controls").content.firstElementChild.cloneNode(true);
  const $ = selector => chrome.querySelector(selector);
  const header = $(".photo-viewer-header");
  const toolbar = $(".photo-viewer-toolbar");
  const player = $('[data-viewer-action="autoplay"]');
  const tagButton = $('[data-viewer-action="tags"]');
  const fullscreen = $('[data-viewer-action="fullscreen"]');
  const duration = $(".photo-slide-duration select");
  const help = $(".photo-shortcuts");
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const interval = String(readStore(durationKey, {}).seconds);
  duration.value = [...duration.options].some(option => option.value === interval) ? interval : "3.5";
  let timer;
  let displayedIndex;
  let playing = Boolean(autoplay && items.length > 1);
  let disposed = false;
  const initialFocus = document.activeElement;

  const pswp = new PhotoSwipe({
    dataSource: media,
    index: Math.max(0, items.findIndex(item => item.id === id)),
    mainClass: "sanflix-photo-viewer",
    bgOpacity: 1,
    paddingFn: () => ({
      top: header.offsetHeight + 4,
      bottom: toolbar.offsetHeight + 14,
      left: 4,
      right: 4,
    }),
    initialZoomLevel: "fit",
    secondaryZoomLevel: "fill",
    maxZoomLevel: 4,
    loop: true,
    wheelToZoom: false,
    pinchToClose: false,
    closeOnVerticalDrag: false,
    clickToCloseNonZoomable: false,
    imageClickAction: false,
    bgClickAction: false,
    tapAction: false,
    doubleTapAction: "zoom",
    arrowKeys: false,
    escKey: false,
    arrowPrev: false,
    arrowNext: false,
    zoom: false,
    close: false,
    counter: false,
    showHideAnimationType: "none",
    returnFocus: false,
    errorMsg: "This photo couldn’t load.",
  });

  function step(offset) {
    if (items.length > 1) pswp.goTo((pswp.currIndex + offset + items.length) % items.length);
  }

  function schedule() {
    clearTimeout(timer);
    const content = pswp.currSlide?.content;
    if (playing && content && !content.isLoading()) {
      timer = setTimeout(() => step(1), Number(duration.value) * 1000);
    }
  }

  function setPlaying(value) {
    playing = Boolean(value && items.length > 1);
    player.setAttribute("aria-label", playing ? "Pause slideshow" : "Play slideshow");
    player.title = `${player.getAttribute("aria-label")} (P / Space)`;
    player.dataset.playing = String(playing);
    schedule();
  }

  function zoom(level) {
    const slide = pswp.currSlide;
    if (slide?.isZoomable()) {
      pswp.zoomTo(Math.max(slide.zoomLevels.fit, Math.min(slide.zoomLevels.max, level)), undefined, reducedMotion ? 0 : 160);
    }
  }

  function showTags(item) {
    $("[data-photo-assigned]").textContent = (item.tags || []).map(tag => tag.name).join(" · ");
  }

  function toggleTags() {
    if (titleActions.isOpen(tagButton)) {
      titleActions.close();
      return;
    }
    titleActions.openTags(tagButton, items[pswp.currIndex], {
      container: pswp.element, tagScope: "photo", getTags, loadTags,
      onChanged(item) {
        if (items[pswp.currIndex].id === item.id) showTags(item);
        onTagsChanged?.(item);
      },
    });
  }

  function toggleHelp() {
    help.hidden = !help.hidden;
    $('[data-viewer-action="help"]').setAttribute("aria-expanded", String(!help.hidden));
  }

  async function toggleFullscreen() {
    const message = $("[data-photo-viewer-status]");
    try {
      if (document.fullscreenElement === pswp.element) await document.exitFullscreen();
      else await pswp.element.requestFullscreen();
    } catch {
      message.textContent = "Full screen is unavailable in this browser.";
    }
  }

  const actions = {
    previous: () => step(-1), next: () => step(1),
    autoplay: () => setPlaying(!playing),
    fit: () => zoom(pswp.currSlide.zoomLevels.fit),
    actual: () => zoom(1),
    out: () => zoom(pswp.currSlide.currZoomLevel / 1.25),
    in: () => zoom(pswp.currSlide.currZoomLevel * 1.25),
    tags: toggleTags, fullscreen: toggleFullscreen, help: toggleHelp,
    duration: () => {
      duration.focus({ preventScroll: true });
      try { duration.showPicker?.(); } catch { /* native keyboard selection still works */ }
    },
    close: () => pswp.close(),
  };
  function run(action) {
    if (action !== "autoplay") setPlaying(false);
    actions[action]();
  }

  function keys(event) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
    const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
    if (titleActions.isOpen(tagButton)) {
      if (key === "t" && !event.target.matches("input, textarea, [contenteditable]")) {
        event.preventDefault();
        titleActions.close();
      }
      return;
    }
    if (event.target.matches("input, textarea, select, [contenteditable]") && key !== "Escape") return;
    if ((key === " " || key === "Enter") && event.target.closest("button")) return;
    const movement = event.shiftKey && dragStep[key];
    if (movement) {
      event.preventDefault();
      setPlaying(false);
      pswp.animations.stopAllPan();
      const slide = pswp.currSlide;
      slide.panTo(slide.pan.x + movement[0], slide.pan.y + movement[1]);
    } else if (Object.hasOwn(shortcuts, key)) {
      event.preventDefault();
      if (key === "Escape" && !help.hidden) run("help");
      else if (shortcuts[key] !== "autoplay" || !event.repeat) run(shortcuts[key]);
    } else if (key === "Tab" || key.startsWith("Arrow")) setPlaying(false);
  }

  function pauseForPointer(event) {
    if (!event.target.closest('[data-viewer-action="autoplay"]')) setPlaying(false);
  }

  function onVisibility() {
    if (document.hidden) setPlaying(false);
  }

  function fullscreenChanged() {
    const enabled = document.fullscreenElement === pswp.element;
    fullscreen.setAttribute("aria-label", enabled ? "Exit full screen" : "Full screen");
    fullscreen.title = `${fullscreen.getAttribute("aria-label")} (F)`;
    setPlaying(false);
  }

  // Legacy scans lack dimensions and older probes can miss EXIF orientation.
  // Accept the browser's oriented dimensions only after the full image has loaded.
  function correctSize(slide) {
    const image = slide?.content.element;
    if (!image?.naturalWidth || !image.naturalHeight || disposed) return;
    const data = media[slide.index];
    if (data.width === image.naturalWidth && data.height === image.naturalHeight) return;
    data.width = image.naturalWidth;
    data.height = image.naturalHeight;
    pswp.refreshSlideContent(slide.index);
  }

  function updateSlide() {
    const item = items[pswp.currIndex];
    $("[data-photo-caption]").textContent = displayTitle(item);
    $("[data-photo-count]").textContent = `${pswp.currIndex + 1} / ${items.length}`;
    showTags(item);
    const changed = displayedIndex !== pswp.currIndex;
    displayedIndex = pswp.currIndex;
    if (changed) onSlide?.(item);
    if (changed && titleActions.isOpen(tagButton)) titleActions.close();
    const slide = pswp.currSlide;
    requestAnimationFrame(() => {
      if (pswp.currSlide === slide) correctSize(slide);
    });
    if (changed) schedule();
  }

  const browse = document.getElementById("browse-surface");
  const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => pswp.updateSize(true)) : null;
  pswp.on("initialLayout", () => {
    pswp.element.setAttribute("aria-modal", "true");
    pswp.element.setAttribute("aria-label", "Photo gallery");
    pswp.element.append(chrome);
    pswp.element.focus({ preventScroll: true });
    for (const action of ["previous", "autoplay", "next"]) {
      $(`[data-viewer-action="${action}"]`).disabled = items.length < 2;
    }
    fullscreen.hidden = !pswp.element.requestFullscreen;
    setPlaying(playing);
    observer?.observe(header);
    observer?.observe(toolbar);
    document.body.classList.add("photo-viewer-open");
    browse?.setAttribute("inert", "");
    // Browsers with an older inert implementation still honor this for accessibility.
    browse?.setAttribute("aria-hidden", "true");
    window.dispatchEvent(new Event("sanflix:photo-viewer-open"));
  });
  pswp.on("keydown", event => event.preventDefault());
  pswp.on("bindEvents", () => {
    pswp.element.addEventListener("pointerdown", pauseForPointer, true);
    pswp.element.addEventListener("wheel", pauseForPointer, { capture: true, passive: true });
    document.addEventListener("keydown", keys, true);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("fullscreenchange", fullscreenChanged);
  });
  pswp.on("change", updateSlide);
  pswp.on("loadComplete", ({ slide }) => {
    requestAnimationFrame(() => {
      correctSize(slide);
      if (!disposed && slide.index === pswp.currIndex) schedule();
    });
  });
  pswp.on("close", () => {
    disposed = true;
    clearTimeout(timer);
    if (titleActions.isOpen(tagButton)) titleActions.close(false);
    if (document.fullscreenElement === pswp.element) document.exitFullscreen().catch(() => {});
    document.removeEventListener("keydown", keys, true);
    document.removeEventListener("visibilitychange", onVisibility);
    document.removeEventListener("fullscreenchange", fullscreenChanged);
    observer?.disconnect();
  });
  pswp.on("destroy", () => {
    active = null;
    document.body.classList.remove("photo-viewer-open");
    browse?.removeAttribute("inert");
    browse?.removeAttribute("aria-hidden");
    const target = findReturnFocus?.() || (initialFocus?.isConnected ? initialFocus
      : document.querySelector(".photo-breadcrumb [aria-current='page']"));
    target?.focus({ preventScroll: true });
    window.scrollTo({ top: scrollTop, behavior: "instant" });
    window.dispatchEvent(new Event("sanflix:photo-viewer-close"));
    const shouldUpdateURL = !closingFromURL;
    closingFromURL = false;
    if (shouldUpdateURL) onClose?.();
  });

  chrome.addEventListener("click", event => {
    const action = event.target.closest("[data-viewer-action]")?.dataset.viewerAction;
    if (action) run(action);
  });
  duration.addEventListener("focus", () => setPlaying(false));
  duration.addEventListener("change", () => {
    setPlaying(false);
    writeStore(durationKey, { seconds: Number(duration.value) });
  });

  active = pswp;
  titleActions.close(false);
  pswp.init();
}

window.SanflixPhotoViewer = {
  open,
  isOpen: () => Boolean(active),
  close() {
    ++openRequest;
    if (active) {
      closingFromURL = true;
      active.close();
    }
  },
};
