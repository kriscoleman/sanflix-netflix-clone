document.querySelectorAll("[data-menu]").forEach((menu) => {
  document.addEventListener("pointerdown", (event) => {
    if (!event.composedPath().includes(menu)) menu.open = false;
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && menu.open) {
      menu.open = false;
      menu.querySelector("summary")?.focus();
    }
  });
  if (menu.dataset.menu !== "filters") {
    menu.addEventListener("click", (event) => {
      const target = event.target;
      if (target.closest("a, button:not([data-transparency-toggle], [data-keep-menu-open])"))
        menu.open = false;
    });
  }
});
