/* Share one preview player across Featured, cards, and title details. */
(function (root) {
  "use strict";

  function createClip(unavailable, updateSound) {
    const video = document.createElement("video");
    video.className = "browse-preview";
    video.muted = true;
    video.defaultMuted = true;
    video.playsInline = true;
    video.loop = true;
    video.preload = "none";
    video.setAttribute("aria-hidden", "true");
    video.tabIndex = -1;
    let current, timer;
    let preferredMuted = true, playAttempt = 0;

    function mute(value) {
      video.defaultMuted = video.muted = value;
      updateSound(value);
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
      mute(preferredMuted);
    }

    function play(candidate) {
      if (current !== candidate) return;
      if (!video.isConnected) {
        candidate.target.append(video);
        video.src = `/preview/${encodeURIComponent(candidate.item.id)}`;
      }
      const attempt = ++playAttempt;
      video.play().catch(error => {
        if (current !== candidate || attempt !== playAttempt) return;
        if (!video.muted && error.name === "NotAllowedError") {
          mute(true);
          play(candidate);
        } else stop();
      });
    }

    video.addEventListener("playing", () => video.classList.add("is-playing"));
    video.addEventListener("error", () => {
      if (!current) return;
      unavailable.add(current.item.id);
      stop();
    });

    return {
      stop,
      get muted() { return video.muted; },
      setMuted(value, immediate = false) {
        preferredMuted = value;
        mute(value);
        if (current && (immediate || video.isConnected)) {
          clearTimeout(timer);
          play(current);
        }
      },
      show(candidate, delay) {
        if (!candidate?.item || unavailable.has(candidate.item.id)) return stop();
        if (current?.target === candidate.target && current.item.id === candidate.item.id) return;
        stop();
        current = candidate;
        mute(preferredMuted);
        timer = setTimeout(() => play(candidate), delay);
      },
    };
  }

  function create(hero, toggle, heroSound, detailSound) {
    const motion = root.matchMedia("(prefers-reduced-motion: reduce)");
    const preference = "sanflix_autoplay_previews";
    const soundPreference = "sanflix_preview_sound";
    const soundButtons = [heroSound, detailSound];
    const unavailable = new Set();
    const primary = createClip(unavailable, muted => {
      const label = muted ? "Unmute preview" : "Mute preview";
      for (const button of soundButtons) {
        button.dataset.muted = String(muted);
        button.setAttribute("aria-label", label);
        button.title = label;
      }
    });
    let heroItem = null, selected = false, detail = null, thumbnail = null;
    let heroVisible = false, detailVisible = false, paused = false;

    function enabled() {
      const setting = root.Sanflix.readStore(preference, {});
      return typeof setting.enabled === "boolean" ? setting.enabled : !motion.matches;
    }

    function stop() {
      primary.stop();
    }

    function update() {
      const autoplay = enabled();
      heroSound.classList.toggle("hidden", !autoplay || !heroItem);
      detailSound.classList.toggle("hidden", !autoplay || !detail?.item);
      if (paused || !autoplay || document.hidden) return stop();
      const feature = heroVisible && !hero.closest(".hidden, [hidden]") && heroItem
        ? { target: hero, item: heroItem } : null;
      const card = thumbnail?.target.isConnected ? thumbnail : null;
      const candidate = detail ? (detailVisible ? detail : null) : feature || card;
      primary.show(candidate, detail || card || selected ? 180 : 650);
    }

    function syncPreference() {
      toggle.setAttribute("aria-pressed", String(enabled()));
      update();
    }

    function syncSound() {
      primary.setMuted(root.Sanflix.readStore(soundPreference, {}).muted !== false);
    }

    toggle.addEventListener("click", () => {
      root.Sanflix.writeStore(preference, { enabled: !enabled() });
      syncPreference();
    });
    for (const button of soundButtons) {
      button.addEventListener("click", () => {
        const muted = !primary.muted;
        root.Sanflix.writeStore(soundPreference, { muted });
        primary.setMuted(muted, true);
      });
    }
    motion.addEventListener("change", syncPreference);
    document.addEventListener("visibilitychange", update);
    root.addEventListener("pagehide", stop);
    root.addEventListener("pageshow", update);
    root.addEventListener("storage", event => {
      if (event.key === preference || event.key === null) syncPreference();
      if (event.key === soundPreference || event.key === null) syncSound();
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
    syncSound();

    return {
      feature(item, hovered = false) {
        heroItem = root.SanflixQueue.isVideo(item) ? item : null;
        selected = hovered;
        update();
      },
      detail(target, item) {
        if (target !== detail?.target) {
          if (detail) observer?.unobserve(detail.target);
          if (target) observer?.observe(target);
          detailVisible = Boolean(target);
        }
        detail = target ? { target, item: root.SanflixQueue.isVideo(item) ? item : null } : null;
        if (detail) thumbnail = null;
        update();
      },
      thumbnail(target, item) {
        if (root.SanflixQueue.isVideo(item)) thumbnail = { target, item };
        else if (!target || thumbnail?.target === target) thumbnail = null;
        update();
      },
      suspend(value) {
        paused = value;
        if (paused) thumbnail = null;
        update();
      },
    };
  }

  root.SanflixPreviews = { create };
})(window);
