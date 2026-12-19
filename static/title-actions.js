/* Shared title organization controls for browsing, details, and playback. */
(function (root) {
  "use strict";

  const { escapeHTML: esc, readStore, requestJSON } = root.Sanflix;
  const listName = () => readStore("sanflix_tab_names_v1", {}).favorites || "My List";
  let popup;

  function isOpen(anchor) {
    return Boolean(popup && (!anchor || popup.anchor === anchor));
  }

  function close(restore = true) {
    popup?.close(restore);
  }

  function mount(anchor, markup, options) {
    const panel = document.createElement("section");
    panel.className = "title-action-popover " + (options.className || "");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", options.label);
    panel.innerHTML = markup;
    (options.container || document.body).appendChild(panel);
    anchor.setAttribute("aria-expanded", "true");

    function position() {
      const rect = anchor.getBoundingClientRect();
      const below = rect.bottom + 8;
      const top = below + panel.offsetHeight <= innerHeight ? below : rect.top - panel.offsetHeight - 8;
      panel.style.left = `${Math.max(8, Math.min(rect.left, innerWidth - panel.offsetWidth - 8))}px`;
      panel.style.top = `${Math.max(8, Math.min(top, innerHeight - panel.offsetHeight - 8))}px`;
    }

    const outside = event => {
      if (!event.composedPath().includes(options.trigger) && !panel.contains(event.target) && !anchor.contains(event.target))
        close(false);
    };

    const keys = event => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        close();
      } else if (event.key === "Tab") {
        const focusable = [...panel.querySelectorAll("button, input")].filter(node =>
          !node.disabled && !node.closest(".hidden, [hidden]"));
        const first = focusable[0], last = focusable.at(-1);
        if (event.shiftKey ? document.activeElement === first : document.activeElement === last) {
          event.preventDefault();
          (event.shiftKey ? last : first)?.focus();
        }
      }
    };

    popup = {
      anchor,
      close(restore) {
        panel.remove();
        anchor.setAttribute("aria-expanded", "false");
        document.removeEventListener("click", outside);
        document.removeEventListener("keydown", keys);
        document.removeEventListener("scroll", position, true);
        window.removeEventListener("resize", position);
        observer?.disconnect();
        popup = null;
        options.onClose?.();
        if (restore) (anchor.isConnected ? anchor : options.fallbackFocus?.())?.focus({ preventScroll: true });
      },
    };
    panel.querySelector(".destination-done").onclick = () => close();
    document.addEventListener("click", outside);
    document.addEventListener("keydown", keys);
    document.addEventListener("scroll", position, true);
    window.addEventListener("resize", position);
    const observer = "ResizeObserver" in root ? new ResizeObserver(position) : null;
    observer?.observe(panel);
    position();
    return { panel, position };
  }

  function openDestinations(anchor, options) {
    const { ids, getChannels, getSaved, setSaved, onChanged, onNotice, loadChannels } = options;
    let dirty = false;
    let loading = Boolean(loadChannels);
    const { panel, position } = mount(anchor, `
      <header><strong>Save to</strong><button class="text-button destination-done" type="button">Done</button></header>
      <input class="form-input destination-search" type="search" placeholder="Find a channel" aria-label="Find a channel">
      <div class="destination-options"></div>
      <button class="destination-create" type="button"><span aria-hidden="true">＋</span> New channel</button>
      <form class="destination-form hidden"><input class="form-input" type="text" aria-label="Channel name" placeholder="Channel name" maxlength="100" required><button class="btn-info" type="submit">Create</button><button type="button" class="text-button destination-cancel">Cancel</button></form>
      <p class="destination-status" role="status"></p>`, {
      ...options, className: "destination-picker", label: "Save to lists and channels",
      onClose() {
        if (dirty) onChanged?.();
        options.onClose?.();
      },
    });
    const search = panel.querySelector(".destination-search");
    const choices = panel.querySelector(".destination-options");
    const form = panel.querySelector(".destination-form");
    const create = panel.querySelector(".destination-create");
    const status = panel.querySelector(".destination-status");
    const pending = new Set();
    const choiceFor = id => [...choices.querySelectorAll("input")].find(input => input.dataset.destination === id);

    function renderChoices() {
      const activeChoice = document.activeElement?.dataset.destination;
      const query = search.value.trim().toLocaleLowerCase();
      const filtered = getChannels().filter(channel => channel.visible && channel.name.toLocaleLowerCase().includes(query));
      choices.innerHTML = `<label><input type="checkbox" data-destination="my-list" ${getSaved() ? "checked" : ""}><span>${esc(listName())}</span><small>Personal</small></label>` +
        filtered.map(channel => `<label><input type="checkbox" data-destination="${esc(channel.id)}"><span>${esc(channel.name)}</span></label>`).join("") +
        (query && !loading && !filtered.length ? '<p class="muted destination-empty">No matching channels.</p>' : "");
      for (const channel of filtered) {
        const input = choiceFor(channel.id);
        const selected = ids.filter(id => channel.items?.includes(id)).length;
        input.checked = selected === ids.length;
        input.indeterminate = selected > 0 && selected < ids.length;
        input.disabled = loading || pending.has(channel.id);
      }
      create.disabled = loading;
      position();
      if (activeChoice) choiceFor(activeChoice)?.focus({ preventScroll: true });
    }

    function changed() {
      if (panel.isConnected) dirty = true;
      else onChanged?.();
    }

    search.oninput = renderChoices;
    choices.onchange = async event => {
      const input = event.target;
      const id = input.dataset.destination;
      if (id === "my-list") {
        setSaved(input.checked);
        changed();
        return;
      }
      if (loading || !getChannels().some(channel => channel.id === id) || pending.has(id)) return;
      pending.add(id);
      input.disabled = true;
      status.textContent = "";
      try {
        const result = await requestJSON(`/api/admin/channels/${encodeURIComponent(id)}/items`, {
          method: "PATCH", body: { item_ids: ids, mode: input.checked ? "add" : "remove" },
        });
        const channel = getChannels().find(entry => entry.id === id);
        if (channel) channel.items = result.items;
        changed();
      } catch (error) {
        status.textContent = error.message;
      } finally {
        pending.delete(id);
        if (panel.isConnected) {
          const focused = document.activeElement;
          renderChoices();
          if (focused === input || focused === document.body) choiceFor(id)?.focus({ preventScroll: true });
        }
      }
    };

    function showCreate(show) {
      create.classList.toggle("hidden", show);
      form.classList.toggle("hidden", !show);
      position();
      (show ? form.elements[0] : create).focus({ preventScroll: true });
    }

    create.onclick = () => {
      form.elements[0].value = search.value.trim();
      showCreate(true);
    };
    panel.querySelector(".destination-cancel").onclick = () => showCreate(false);
    form.onsubmit = async event => {
      event.preventDefault();
      const name = form.elements[0].value.trim();
      const submit = form.querySelector('[type="submit"]');
      if (!name || submit.disabled) return;
      submit.disabled = true;
      status.textContent = "";
      try {
        const channel = await requestJSON("/api/admin/channels", { method: "POST", body: { name, visible: true, item_ids: ids } });
        const channels = getChannels();
        channels.push(channel);
        channels.sort((a, b) => a.name.localeCompare(b.name));
        changed();
        onNotice?.(`Created ${channel.name}`);
        if (panel.isConnected) {
          search.value = "";
          showCreate(false);
          renderChoices();
          choiceFor(channel.id)?.focus({ preventScroll: true });
        }
      } catch (error) {
        status.textContent = error.message;
        position();
      } finally {
        submit.disabled = false;
      }
    };

    renderChoices();
    choiceFor("my-list").focus({ preventScroll: true });
    if (loadChannels) {
      status.textContent = "Loading channels…";
      loadChannels().then(() => {
        status.textContent = "";
      }).catch(error => {
        status.textContent = error.message;
      }).finally(() => {
        loading = false;
        if (panel.isConnected) renderChoices();
      });
    }
  }

  function openChannelFromResults(anchor, { ids, defaultName, onCreated }) {
    const { panel } = mount(anchor, `
      <header><strong>Create channel</strong><button class="text-button destination-done" type="button">Cancel</button></header>
      <p class="muted">${ids.length} matching ${ids.length === 1 ? "item" : "items"} will be added in the current order.</p>
      <form class="destination-form search-channel-form">
        <input class="form-input" type="text" aria-label="Channel name" placeholder="Channel name" maxlength="100" required>
        <button class="btn-play" type="submit">Create</button>
      </form>
      <p class="destination-status" role="status"></p>`, { trigger: anchor, label: "Create channel from results" });
    const form = panel.querySelector("form");
    const input = panel.querySelector("input");
    const submit = form.querySelector('[type="submit"]');
    const status = panel.querySelector(".destination-status");
    input.value = defaultName.slice(0, input.maxLength);
    input.focus({ preventScroll: true });
    input.select();
    form.addEventListener("submit", async event => {
      event.preventDefault();
      const name = input.value.trim();
      if (!name || submit.disabled) return;
      submit.disabled = true;
      status.textContent = "";
      try {
        const channel = await requestJSON("/api/admin/channels", {
          method: "POST", body: { name, visible: true, item_ids: ids },
        });
        if (panel.isConnected) close();
        onCreated(channel);
      } catch (error) {
        status.textContent = error.message;
      } finally {
        submit.disabled = false;
      }
    });
  }

  function bindTags(elements, item, options) {
    const { row, reveal, entry, input, add, suggestions, status } = elements;
    const { getTags, loadTags, onChanged, onPaint, tagScope = "video", active = () => row.isConnected } = options;
    let saving = false;
    let loading = false;

    function chips() {
      const assigned = item.tags || [];
      row.innerHTML = assigned.map(tag => `<span class="label-chip">${esc(tag.name)}<button type="button" data-tag-remove="${esc(tag.id)}" aria-label="Remove tag ${esc(tag.name)}">×</button></span>`).join("");
      onPaint?.(assigned);
    }

    function toggle(show, focus = true) {
      entry.classList.toggle("hidden", !show);
      reveal.setAttribute("aria-expanded", String(show));
      suggestions.classList.add("hidden");
      input.value = "";
      if (focus) (show ? input : reveal).focus({ preventScroll: true });
    }

    function suggest() {
      if (loading) return;
      const query = input.value.trim().toLocaleLowerCase();
      const matches = getTags().filter(tag => tag.name.toLocaleLowerCase().includes(query) &&
        !(item.tags || []).some(assigned => assigned.id === tag.id)).slice(0, 8);
      suggestions.innerHTML = matches.map(tag => `<button type="button" data-tag-add="${esc(tag.id)}">${esc(tag.name)} <small>${esc(tag.category)}</small></button>`).join("");
      suggestions.classList.toggle("hidden", !matches.length);
    }

    async function change(mode, tag, name) {
      if (saving || loading || (!tag && !name)) return;
      saving = true;
      status.textContent = "";
      try {
        if (!tag) {
          tag = await requestJSON("/api/admin/tags", {
            method: "POST", body: { name, category: "Custom", color: "#8b7cff", description: "", ...(tagScope === "photo" ? { scope: tagScope } : {}) },
          });
          getTags().push(tag);
        }
        const current = item.tags || [];
        if (mode === "remove" || !current.some(entry => entry.id === tag.id)) {
          await requestJSON("/api/admin/tags/assign", {
            method: "POST", body: { item_id: item.id, tag_ids: [tag.id], mode },
          });
          item.tags = mode === "add" ? [...current, tag] : current.filter(entry => entry.id !== tag.id);
        }
        onChanged?.(item);
        if (active()) {
          chips();
          toggle(false);
        }
      } catch (error) {
        if (active()) status.textContent = error.message;
      } finally {
        saving = false;
      }
    }

    function addNamedTag() {
      const name = input.value.trim();
      if (name) change("add", getTags().find(tag => tag.name.toLocaleLowerCase() === name.toLocaleLowerCase()), name);
    }

    status.textContent = "";
    input.disabled = add.disabled = false;
    toggle(false, false);
    chips();
    reveal.onclick = async () => {
      const open = entry.classList.contains("hidden");
      toggle(open);
      if (!open) return;
      if (!loadTags || loading) return suggest();
      loading = true;
      add.disabled = true;
      status.textContent = "Loading tags…";
      try {
        await loadTags();
        if (active()) status.textContent = "";
      } catch (error) {
        if (active()) status.textContent = error.message;
      } finally {
        loading = false;
        if (active()) {
          add.disabled = false;
          chips();
          if (!entry.classList.contains("hidden")) suggest();
        }
      }
    };
    input.oninput = suggest;
    entry.onkeydown = event => {
      if (event.key === "Escape") {
        event.preventDefault();
        toggle(false);
      } else if (event.key === "Enter" && event.target === input) {
        event.preventDefault();
        addNamedTag();
      }
    };
    add.onclick = addNamedTag;
    suggestions.onclick = event => {
      const match = event.target.closest("[data-tag-add]");
      if (match) change("add", getTags().find(tag => tag.id === match.dataset.tagAdd));
    };
    row.onclick = event => {
      const button = event.target.closest("[data-tag-remove]");
      if (button) change("remove", (item.tags || []).find(tag => tag.id === button.dataset.tagRemove));
    };
  }

  function openTags(anchor, item, options) {
    const { panel, position } = mount(anchor, `
      <header><strong>Tags</strong><button class="text-button destination-done" type="button">Done</button></header>
      <div class="title-tags">
        <div class="label-chip-row"><div class="label-chip-row" data-tags-assigned></div><button class="label-reveal" type="button"><span aria-hidden="true">＋</span> Add tag</button></div>
        <div class="label-entry hidden"><input class="form-input" aria-label="Search or create a tag" placeholder="Find or create a tag" autocomplete="off"><button class="btn-info" type="button">Add</button><div class="label-suggestions hidden"></div></div>
        <p class="destination-status" role="status"></p>
      </div>`, { ...options, className: "tags-popover", label: "Tags" });
    const reveal = panel.querySelector(".label-reveal");
    bindTags({
      row: panel.querySelector("[data-tags-assigned]"), reveal, entry: panel.querySelector(".label-entry"),
      input: panel.querySelector("input"), add: panel.querySelector(".label-entry button"),
      suggestions: panel.querySelector(".label-suggestions"), status: panel.querySelector(".destination-status"),
    }, item, options);
    position();
    reveal.focus({ preventScroll: true });
  }

  root.SanflixTitleActions = { close, isOpen, listName, openDestinations, openChannelFromResults, bindTags, openTags };
})(window);
