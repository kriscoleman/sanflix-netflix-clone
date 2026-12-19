/* Share one muted preview between the featured area, cards, and title details. */
(function (root) {
  "use strict";

  function create(hero, toggle) {
    const motion = root.matchMedia("(prefers-reduced-motion: reduce)");
    const hover = root.matchMedia("(any-hover: hover) and (any-pointer: fine)");
    const preference = "sanflix_autoplay_previews";
    const video = document.createElement("video");
    video.className = "browse-preview";
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.loop = true;
    video.preload = "none";
    video.setAttribute("aria-hidden", "true");
    video.tabIndex = -1;

    let heroItem = null;
    let detail = null;
    let hovered = null;
    let current = null;
    let timer;
    let heroVisible = false;
    let detailVisible = false;
    let paused = false;
    const unavailable = new Set();

    function enabled() {
      const setting = root.Sanflix.readStore(preference, {});
      return typeof setting.enabled === "boolean" ? setting.enabled : !motion.matches;
    }

    function stop() {
      clearTimeout(timer);
      if (!current) return;
      current = null;
      video.pause();
      video.removeAttribute("src");
      video.load();
      video.classList.remove("is-playing");
      video.remove();
    }

    function update() {
      const candidate = detail ? (detailVisible ? detail : null) : (hovered?.target.isConnected && hover.matches ? hovered
        : heroVisible && !hero.closest(".hidden, [hidden]") && heroItem ? { target: hero, item: heroItem } : null);
      if (paused || !enabled() || document.hidden || !candidate?.item || unavailable.has(candidate.item.id)) {
        stop();
        return;
      }
      if (current?.target === candidate.target && current.item.id === candidate.item.id) return;
      stop();
      current = candidate;
      timer = setTimeout(() => {
        candidate.target.append(video);
        video.src = `/preview/${encodeURIComponent(candidate.item.id)}`;
        video.play().catch(() => {
          if (current === candidate) stop();
        });
      }, candidate === detail ? 180 : candidate.target === hero ? 650 : 400);
    }

    function syncPreference() {
      toggle.setAttribute("aria-pressed", String(enabled()));
      update();
    }

    video.addEventListener("playing", () => video.classList.add("is-playing"));
    video.addEventListener("error", () => {
      if (!current) return;
      unavailable.add(current.item.id);
      stop();
    });
    toggle.addEventListener("click", () => {
      root.Sanflix.writeStore(preference, { enabled: !enabled() });
      syncPreference();
    });
    motion.addEventListener("change", syncPreference);
    hover.addEventListener("change", update);
    document.addEventListener("visibilitychange", update);
    root.addEventListener("pagehide", stop);
    root.addEventListener("pageshow", update);
    root.addEventListener("storage", event => {
      if (event.key === preference || event.key === null) syncPreference();
    });
    let observer;
    if ("IntersectionObserver" in root) {
      observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          const visible = entry.isIntersecting && entry.intersectionRatio >= 0.4;
          if (entry.target === hero) heroVisible = visible;
          else if (entry.target === detail?.target) detailVisible = visible;
        }
        update();
      }, { threshold: [0, 0.4] });
      observer.observe(hero);
    } else {
      heroVisible = true;
    }
    syncPreference();

    return {
      feature(item) {
        heroItem = root.SanflixQueue.isVideo(item) ? item : null;
        if (!hovered?.target.isConnected) hovered = null;
        update();
      },
      detail(target, item) {
        hovered = null;
        if (target !== detail?.target) {
          if (detail) observer?.unobserve(detail.target);
          if (target) observer?.observe(target);
          detailVisible = Boolean(target);
        }
        detail = target ? { target, item: root.SanflixQueue.isVideo(item) ? item : null } : null;
        update();
      },
      card(target, item) {
        if (!root.SanflixQueue.isVideo(item)) return;
        target.addEventListener("pointerenter", event => {
          if (event.pointerType !== "mouse" || !hover.matches) return;
          hovered = { target, item };
          update();
        });
        target.addEventListener("pointerleave", () => {
          if (hovered?.target !== target) return;
          hovered = null;
          update();
        });
      },
      suspend(value) {
        paused = value;
        update();
      },
    };
  }

  root.SanflixPreviews = { create };
})(window);
