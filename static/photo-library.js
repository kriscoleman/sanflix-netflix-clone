/* Folder browsing, slideshow queues, and photo-only discovery. */
(function (root) {
  "use strict";

  const sizeKey = "sanflix_photo_grid_size";
  const sizes = ["small", "medium", "large", "extra-large"];
  const photoOrder = new Intl.Collator(undefined, { numeric: true });
  const pathParts = item => String(item.relative_path || item.filename || "").split("/").filter(Boolean);
  const folderKey = (library, parts) => JSON.stringify([library, ...parts]);
  const countLabel = count => `${count} ${count === 1 ? "photo" : "photos"}`;
  const photoParams = ["tab", "library", "folder", "tag", "q", "photo"];

  function readRoute(href) {
    const params = new URL(href).searchParams;
    if (params.get("tab") !== "photos") return null;
    const library = params.get("library");
    return {
      folder: library ? folderKey(library, (params.get("folder") || "").split("/").filter(Boolean)) : null,
      tag: params.get("tag") || "",
      search: params.get("q") || "",
      photo: params.get("photo") || "",
    };
  }

  function routeURL(href, route) {
    const url = new URL(href);
    const params = url.searchParams;
    for (const key of photoParams) params.delete(key);
    if (!route) return url;
    url.hash = "";
    params.set("tab", "photos");
    if (route.folder) {
      const [library, ...parts] = JSON.parse(route.folder);
      params.set("library", library);
      if (parts.length) params.set("folder", parts.join("/"));
    }
    if (route.tag) params.set("tag", route.tag);
    if (route.search) params.set("q", route.search);
    if (route.photo) params.set("photo", route.photo);
    return url;
  }

  function catalog(photos) {
    const nodes = new Map();
    const roots = [];
    const ordered = [...photos].sort((a, b) =>
      photoOrder.compare(a.relative_path || a.filename || "", b.relative_path || b.filename || ""));
    for (const photo of ordered) {
      const library = photo.library_id || "managed";
      const parts = pathParts(photo).slice(0, -1);
      let parent = null;
      for (let depth = 0; depth <= parts.length; depth++) {
        const ancestors = parts.slice(0, depth);
        const key = folderKey(library, ancestors);
        let folder = nodes.get(key);
        if (!folder) {
          folder = {
            key, library, parts: ancestors, parent, folders: [], photos: [], items: [],
            name: ancestors.at(-1) || photo.library_name || "Photo library",
          };
          nodes.set(key, folder);
          (parent ? parent.folders : roots).push(folder);
        }
        folder.items.push(photo);
        parent = folder;
      }
      parent.photos.push(photo);
    }
    return { roots, nodes, ordered };
  }

  function queuedPhotos(nodes, keys) {
    return [...new Map([...keys].flatMap(key => (nodes.get(key)?.items || []).map(photo => [photo.id, photo]))).values()];
  }

  function shuffle(photos) {
    const shuffled = [...photos];
    for (let i = shuffled.length - 1; i > 0; i--) {
      const other = Math.floor(Math.random() * (i + 1));
      [shuffled[i], shuffled[other]] = [shuffled[other], shuffled[i]];
    }
    return shuffled;
  }

  if (typeof module === "object" && module.exports) {
    module.exports = { catalog, queuedPhotos, shuffle, readRoute, routeURL };
    return;
  }

  const { displayTitle, escapeHTML: esc, pathURL, streamURL, readStore, writeStore, requestJSON } = root.Sanflix;
  const original = item => streamURL(item.file) + (/\.(tiff?|heic)$/i.test(item.file) ? "?format=display" : "");
  const thumbnail = item => item.thumbnail ? pathURL("/", item.thumbnail) : original(item);
  let tags = null;
  let tagsRequest;
  function loadTags() {
    if (tags) return Promise.resolve(tags);
    tagsRequest ||= requestJSON("/api/tags?scope=photo")
      .then(result => (tags = Array.isArray(result) ? result : []))
      .finally(() => { tagsRequest = null; });
    return tagsRequest;
  }

  function create(host, { onReload, onNavigate }) {
    if (!host) return null;
    const controls = document.getElementById("photo-library-controls").content.cloneNode(true);
    const icons = document.getElementById("photo-card-icons").content;
    host.append(controls);
    const $ = selector => host.querySelector(selector);
    const cardIcon = className => icons.querySelector(`[class~="${className}"]`).outerHTML;
    const breadcrumb = $(".photo-breadcrumb");
    const actions = $(".photo-library-actions");
    const tagsHost = $(".photo-tag-filter");
    const gridHost = $(".photo-grid-groups");
    const manager = $(".photo-management");
    const size = $("#photo-grid-size");
    const status = $(".photo-library-status");
    const galleryQueue = $(".photo-gallery-queue");
    const librarySelect = $("#photo-library-select");
    const moveSelection = new Set();
    const queued = new Set();
    const positions = new Map();
    const openedFrom = new Map();
    const focusAttributes = ["data-photo-folder", "data-photo-item", "data-photo-tag", "data-photo-action"];
    let tree = catalog([]);
    let folderKeyNow = null;
    let tagId = "";
    let photoTags = [];
    let matches = () => true;
    let mode = "";
    let search = "";
    let source = null;
    const storedSize = readStore(sizeKey, {}).size;
    size.value = sizes.includes(storedSize) ? storedSize : "medium";
    host.dataset.photoSize = size.value;

    const positionKey = () => JSON.stringify([folderKeyNow, tagId, search]);
    const route = () => readRoute(root.location.href);
    const locationState = () => ({ folder: folderKeyNow, tag: tagId, search });

    function writeRoute(next, { replace = false, viewer = false } = {}) {
      const url = routeURL(root.location.href, next);
      if (url.href === root.location.href) return;
      const state = replace ? { ...root.history.state } : { photoPrevious: root.location.href };
      state.photoViewer = viewer;
      root.history[replace ? "replaceState" : "pushState"](state, "", url);
      root.history.scrollRestoration = "manual";
    }

    function focusTarget(element) {
      const attribute = focusAttributes.find(name => element?.hasAttribute(name));
      if (!attribute || !host.contains(element)) return;
      const value = element.getAttribute(attribute);
      return () => [...host.querySelectorAll(`[${attribute}]`)].find(node => node.getAttribute(attribute) === value);
    }

    function rememberPosition(trigger = document.activeElement) {
      if (mode !== "browser" || host.closest(".hidden, [hidden]")) return;
      positions.set(positionKey(), { top: root.scrollY, findFocus: focusTarget(trigger) });
    }

    function restorePosition(focus = false) {
      const position = positions.get(positionKey());
      if (focus) {
        const target = position?.findFocus?.() || breadcrumb.querySelector('[aria-current="page"]');
        target?.focus({ preventScroll: true });
      }
      root.scrollTo?.({ top: position?.top || 0, behavior: "instant" });
    }

    function view(folder, nextTag, { trigger, focus = true, replace = false } = {}) {
      rememberPosition(trigger);
      folderKeyNow = folder?.key || null;
      tagId = nextTag || "";
      if (route()) writeRoute(locationState(), { replace });
      paint();
      if (!host.closest(".hidden, [hidden]")) restorePosition(focus);
    }

    function visiblePhotos(folder = tree.nodes.get(folderKeyNow)) {
      return (tagId ? tree.ordered.filter(photo => photo.tags?.some(tag => tag.id === tagId))
        : folder?.items || tree.ordered).filter(matches);
    }

    function updateQueue() {
      const count = queuedPhotos(tree.nodes, queued).length;
      galleryQueue.hidden = !count || mode === "overview";
      $(".photo-queue-status").textContent = `${queued.size} ${queued.size === 1 ? "gallery" : "galleries"} · ${countLabel(count)}`;
    }

    function open(items, id, { autoplay = false, shuffled = false, trigger = document.activeElement, fromURL = false } = {}) {
      if (!items.length) return;
      if (!root.SanflixPhotoViewer) {
        status.textContent = "The photo viewer couldn’t load. Reload the page and try again.";
        return;
      }
      status.textContent = "";
      const sequence = shuffled ? shuffle(items) : items;
      const current = route();
      if (current && !fromURL) {
        rememberPosition(trigger);
        writeRoute({ ...current, photo: id || sequence[0].id }, { viewer: true });
      }
      root.SanflixPhotoViewer.open(sequence, {
        id, autoplay, findReturnFocus: focusTarget(trigger), getTags: () => tags || [], loadTags,
        onSlide(item) {
          const state = route();
          if (current && state?.photo) writeRoute({ ...state, photo: item.id }, { replace: true, viewer: root.history.state?.photoViewer });
        },
        onClose() {
          const state = route();
          if (!current || !state?.photo) return;
          if (root.history.state?.photoViewer) root.history.back();
          else writeRoute({ ...state, photo: "" }, { replace: true });
        },
        onTagsChanged() {
          photoTags = tags || [];
          paintTags();
          // Rebuild a tag gallery if the edit changed its membership.
          if (mode === "browser" && tagId) paintGrid();
        },
      }).catch(() => {
        status.textContent = "The photo viewer couldn’t open. Reload the page and try again.";
      });
    }

    function syncViewer() {
      const state = route();
      if (!state?.photo) {
        root.SanflixPhotoViewer?.close();
        return;
      }
      if (root.SanflixPhotoViewer?.isOpen()) return;
      const item = tree.ordered.find(photo => photo.id === state.photo);
      if (!item) return;
      const folder = tree.nodes.get(folderKeyNow);
      const album = folder || tree.nodes.get(folderKey(item.library_id || "managed", pathParts(item).slice(0, -1)));
      const candidates = tagId ? visiblePhotos() : album?.photos.filter(matches) || [];
      const items = candidates.some(photo => photo.id === item.id) ? candidates : [item];
      const trigger = [...host.querySelectorAll("[data-photo-item]")].find(button => button.dataset.photoItem === item.id);
      open(items, item.id, { trigger, fromURL: true });
    }

    function paintTags() {
      tagsHost.hidden = mode !== "browser" || !photoTags.length;
      if (tagsHost.hidden) return;
      tagsHost.innerHTML = '<span>Tags</span><div class="photo-tag-options"></div>';
      $(".photo-tag-options").innerHTML = photoTags.map(tag =>
        `<button type="button" data-photo-tag="${esc(tag.id)}" aria-pressed="${tagId === tag.id}"><i style="--tag-color:${esc(tag.color || "#8b7cff")}"></i>${esc(tag.name)}</button>`).join("");
    }

    function paintBreadcrumb(folder) {
      const group = [];
      for (let node = folder; node; node = node.parent) {
        if (node.parent || tree.roots.length > 1) group.unshift(node);
      }
      breadcrumb.innerHTML = [
        { name: "All photos", key: "" },
        ...group,
        ...(tagId ? [{ name: photoTags.find(tag => tag.id === tagId)?.name || "Tag", key: "" }] : []),
      ].map(({ name, key }, i, entries) => {
        const current = i === entries.length - 1;
        const label = esc(name);
        return current
          ? `<span tabindex="-1" aria-current="page">${label}</span>`
          : `<button type="button" data-photo-folder="${esc(key)}">${label}</button><span aria-hidden="true">/</span>`;
      }).join("");
    }

    function tile(item, folder, shownCount) {
      const name = folder?.name || displayTitle(item);
      const art = folder ? folder.items[0] : item;
      const cover = thumbnail(art);
      const action = folder ? `data-photo-folder="${esc(folder.key)}"` : `data-photo-item="${esc(item.id)}"`;
      const kind = folder ? "gallery" : "photo";
      const queuedButton = folder && mode === "browser" ? `<button type="button" class="photo-queue-toggle" data-queue-folder="${esc(folder.key)}"
        aria-label="Queue ${esc(name)}" aria-pressed="${queued.has(folder.key)}" title="Queue gallery">${cardIcon("photo-queue-add")}${cardIcon("photo-queue-check")}</button>` : "";
      const select = !folder && mode === "browser" ? `<label class="photo-tile-select"><input type="checkbox" class="photo-select" value="${esc(item.id)}"
        aria-label="Select ${esc(name)} for moving" ${moveSelection.has(item.id) ? "checked" : ""}></label>` : "";
      return `<article class="photo-tile photo-tile--${kind}">
        <button type="button" class="photo-tile-open" ${action} aria-label="${folder ? "Open gallery" : "Open photo"} ${esc(name)}">
          <span class="photo-tile-art">${cardIcon(folder ? "photo-folder-icon" : "photo-image-icon")}<img src="${esc(cover)}" alt="" loading="lazy" decoding="async"></span>
          <span class="photo-tile-meta"><strong>${esc(name)}</strong>${folder ? `<span>${countLabel(shownCount)}</span>` : ""}</span>
        </button>${queuedButton}${select}</article>`;
    }

    function paintGrid() {
      const folder = mode === "overview" ? null : tree.nodes.get(folderKeyNow);
      const group = (node, showHeading) => {
        const albums = node.folders.map(child => [child, child.items.filter(matches).length]).filter(([, count]) => count);
        const photos = node.photos.filter(matches);
        const shownAlbums = mode === "overview" ? albums.slice(0, 6) : albums;
        const shownPhotos = mode === "overview" ? photos.slice(0, 6 - shownAlbums.length) : photos;
        const entries = [...shownAlbums.map(([child, count]) => tile(null, child, count)),
          ...shownPhotos.map(photo => tile(photo))];
        if (!entries.length) return "";
        return `<section class="photo-grid-group">${showHeading ? `<h3>${esc(node.name)}</h3>` : ""}
          <div class="photo-grid-cards">${entries.join("")}</div></section>`;
      };
      gridHost.innerHTML = mode === "browser" && tagId
        ? `<div class="photo-grid-cards">${visiblePhotos().map(photo => tile(photo)).join("")}</div>`
        : folder ? group(folder, false) : tree.roots.map(node => group(node, tree.roots.length > 1)).join("");
      const hasPhotos = visiblePhotos().length > 0;
      if (mode === "browser" && !hasPhotos) {
        gridHost.innerHTML = `<p class="photo-empty muted">${tree.ordered.length ? "No photos found." : "Add a Photos library or put images in your media folder and scan it."}</p>`;
      }
      for (const button of actions.querySelectorAll("button")) button.disabled = !hasPhotos;
    }

    function paint() {
      const folder = tree.nodes.get(folderKeyNow);
      const overview = mode === "overview";
      breadcrumb.hidden = actions.hidden = manager.hidden = overview;
      paintBreadcrumb(folder);
      paintTags();
      paintGrid();
      updateQueue();
      if (folder) librarySelect.value = folder.library;
    }

    function render(photos, options) {
      if (source !== photos) {
        source = photos;
        tree = catalog(photos);
        for (const key of queued) if (!tree.nodes.has(key)) queued.delete(key);
        const previousLibrary = librarySelect.value;
        librarySelect.replaceChildren(...tree.roots.map(node => new Option(node.name, node.library)));
        if (tree.roots.some(node => node.library === previousLibrary)) librarySelect.value = previousLibrary;
        if (!tree.nodes.has(folderKeyNow)) folderKeyNow = null;
      }
      mode = options.overview ? "overview" : "browser";
      search = options.search || "";
      if (options.route) {
        folderKeyNow = tree.nodes.has(options.route.folder) ? options.route.folder : null;
        tagId = options.route.tag;
      }
      matches = options.matches || (() => true);
      if (!options.overview) {
        loadTags().then(result => {
          if (photoTags === result) return;
          photoTags = result;
          if (tagId && !result.some(tag => tag.id === tagId) && !route()?.photo) {
            return view(null, null, { focus: false, replace: true });
          }
          paintTags();
          if (tagId) paintBreadcrumb(tree.nodes.get(folderKeyNow));
        }).catch(() => {});
      }
      paint();
    }

    size.onchange = () => {
      host.dataset.photoSize = size.value;
      writeStore(sizeKey, { size: size.value });
    };
    $(".photo-management").addEventListener("toggle", () => host.classList.toggle("photo-managing", manager.open));
    host.addEventListener("change", event => {
      if (!event.target.matches(".photo-select")) return;
      const { checked, value } = event.target;
      if (checked) moveSelection.add(value);
      else moveSelection.delete(value);
    });
    host.addEventListener("click", event => {
      const button = event.target.closest("button");
      if (!button) return;
      const { photoAction, photoFolder, photoTag, queueFolder, photoItem } = button.dataset;
      if (queueFolder) {
        if (queued.has(queueFolder)) queued.delete(queueFolder);
        else queued.add(queueFolder);
        button.setAttribute("aria-pressed", String(queued.has(queueFolder)));
        updateQueue();
      } else if (photoFolder !== undefined) {
        if (gridHost.contains(button)) openedFrom.set(photoFolder, mode === "overview" ? null : folderKeyNow);
        if (mode === "overview") {
          folderKeyNow = photoFolder;
          tagId = "";
          onNavigate(locationState());
          breadcrumb.querySelector('[aria-current="page"]')?.focus({ preventScroll: true });
        } else view(tree.nodes.get(photoFolder), null, { trigger: button });
      } else if (photoTag) {
        view(null, tagId === photoTag ? "" : photoTag, { trigger: button });
      } else if (photoItem) {
        const folder = tree.nodes.get(folderKeyNow);
        const item = tree.ordered.find(photo => photo.id === photoItem);
        const parent = folder || tree.nodes.get(folderKey(item.library_id || "managed", pathParts(item).slice(0, -1)));
        open(tagId && mode !== "overview" ? visiblePhotos() : parent?.photos.filter(matches) || [item], photoItem, { trigger: button });
      } else if (photoAction === "play") {
        open(visiblePhotos(), null, { autoplay: true, trigger: button });
      } else if (photoAction === "shuffle") {
        open(visiblePhotos(), null, { autoplay: true, shuffled: true, trigger: button });
      } else if (photoAction === "queue") {
        open(queuedPhotos(tree.nodes, queued), null, { autoplay: true, trigger: button });
      } else if (photoAction === "clear-queue") {
        queued.clear();
        paintGrid();
        updateQueue();
        $('[data-photo-action="play"]').focus({ preventScroll: true });
      }
    });
    $("#photo-create-folder").onclick = async () => {
      const input = $("#photo-folder-name");
      const name = input.value.trim();
      if (!librarySelect.value || !name) return;
      const folder = tree.nodes.get(folderKeyNow);
      const parent = folder?.library === librarySelect.value ? folder.parts.join("/") : "";
      try {
        await requestJSON(`/api/admin/libraries/${encodeURIComponent(librarySelect.value)}/create-directory`, { method: "POST", body: { name, parent } });
        input.value = "";
        $("#photo-manage-status").textContent = `Created ${name}. Add photos to the folder and scan it to see it here.`;
      } catch (error) { $("#photo-manage-status").textContent = error.message; }
    };
    $("#photo-move-selected").onclick = async () => {
      const message = $("#photo-manage-status");
      const selected = tree.ordered.filter(photo => moveSelection.has(photo.id));
      if (!selected.length || selected.some(photo => photo.library_id !== librarySelect.value)) {
        message.textContent = selected.length ? "Select photos from the chosen library." : "Select photos to move.";
        return;
      }
      const directory = $("#photo-destination").value.trim();
      let moved = 0;
      try {
        for (const photo of selected) {
          await requestJSON(`/api/admin/media/${encodeURIComponent(photo.id)}/move`, { method: "POST", body: { directory } });
          moveSelection.delete(photo.id);
          moved++;
        }
        message.textContent = `Moved ${countLabel(moved)}.`;
      } catch (error) { message.textContent = error.message; }
      if (moved) await onReload();
    };

    return {
      render,
      open,
      route,
      routeURL,
      locationState,
      writeRoute,
      syncViewer,
      rememberPosition,
      restorePosition,
      back() {
        if (mode !== "browser" || (!folderKeyNow && !tagId)) return false;
        const previous = root.history.state?.photoPrevious;
        if (route() && previous && readRoute(previous)) {
          root.history.back();
          return true;
        }
        const origin = openedFrom.get(folderKeyNow);
        const parent = origin === undefined ? tree.nodes.get(folderKeyNow)?.parent : tree.nodes.get(origin);
        view(parent, null, { replace: true });
        return true;
      },
      invalidateTags() {
        tags = null;
        photoTags = [];
      },
    };
  }

  root.SanflixPhotos = { create, original, thumbnail, loadTags, getTags: () => tags || [] };
})(typeof window !== "undefined" ? window : globalThis);
