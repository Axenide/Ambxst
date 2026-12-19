const registeredHighlightGroups = new WeakSet();

const registerHighlightGroup = (group) => {
  if (registeredHighlightGroups.has(group)) return;
  registeredHighlightGroups.add(group);
  const surface = document.createElement("span");
  surface.dataset.highlightSurface = "";
  surface.setAttribute("aria-hidden", "true");
  group.prepend(surface);

  let hoveredTarget = null;
  let frame = 0;

  const targets = () => [...group.querySelectorAll("[data-highlight-target]")];
  const selectedTarget = () => targets().find((target) =>
    target.getAttribute("aria-pressed") === "true" ||
    target.getAttribute("aria-expanded") === "true"
  );
  const listSelectedTarget = () => targets().find((target) =>
    target.getAttribute("aria-selected") === "true"
  );
  const isAvailable = (target) => target && target.getClientRects().length > 0;

  const reset = () => {
    hoveredTarget = null;
    surface.classList.remove("is-visible", "is-positioned");
  };

  const update = () => {
    frame = 0;
    if (group.closest("[hidden], [inert]") || !isAvailable(group)) {
      reset();
      return;
    }
    if (hoveredTarget && !isAvailable(hoveredTarget)) hoveredTarget = null;
    if (group.hasAttribute("data-highlight-lock")) return;
    const focused = group.querySelector("[data-highlight-target]:focus-visible");
    const listSelected = listSelectedTarget();
    const target = isAvailable(focused) ? focused
      : isAvailable(listSelected) ? listSelected
        : isAvailable(hoveredTarget) ? hoveredTarget
          : selectedTarget();

    if (!isAvailable(target)) {
      surface.classList.remove("is-visible");
      return;
    }

    const groupRect = group.getBoundingClientRect();
    const rect = target.getBoundingClientRect();
    const style = getComputedStyle(target);
    surface.style.left = `${rect.left - groupRect.left - group.clientLeft + group.scrollLeft}px`;
    surface.style.top = `${rect.top - groupRect.top - group.clientTop + group.scrollTop}px`;
    surface.style.width = `${rect.width}px`;
    surface.style.height = `${rect.height}px`;
    surface.style.borderRadius = style.borderRadius;
    if (!surface.classList.contains("is-positioned")) surface.getBoundingClientRect();
    surface.classList.add("is-positioned", "is-visible");
  };

  const scheduleUpdate = () => {
    if (!frame) frame = requestAnimationFrame(update);
  };

  group.addEventListener("pointerover", (event) => {
    if (event.pointerType === "touch") return;
    const target = event.target.closest("[data-highlight-target]");
    if (target && target.closest("[data-highlight-group]") === group) {
      hoveredTarget = target;
      scheduleUpdate();
    }
  });
  group.addEventListener("pointerout", (event) => {
    if (event.pointerType === "touch") return;
    const target = event.target.closest("[data-highlight-target]");
    if (!target || target.closest("[data-highlight-group]") !== group) return;
    if (event.relatedTarget && target.contains(event.relatedTarget)) return;
    if (hoveredTarget === target) {
      const staysInGroup =
        group.hasAttribute("data-highlight-sticky-hover") &&
        event.relatedTarget &&
        group.contains(event.relatedTarget);
      if (!staysInGroup) hoveredTarget = null;
      scheduleUpdate();
    }
  });
  if (group.hasAttribute("data-highlight-sticky-hover")) {
    group.addEventListener("pointerleave", (event) => {
      if (event.pointerType === "touch") return;
      hoveredTarget = null;
      scheduleUpdate();
    });
  }
  group.addEventListener("focusin", scheduleUpdate);
  group.addEventListener("focusout", scheduleUpdate);
  group.addEventListener("scroll", scheduleUpdate, true);

  const resizeObserver = new ResizeObserver(scheduleUpdate);
  resizeObserver.observe(group);
  targets().forEach((target) => resizeObserver.observe(target));
  const mutationObserver = new MutationObserver((records) => {
    let shouldUpdate = false;
    records.forEach((record) => {
      if (record.target === surface || surface.contains(record.target)) return;
      if (!group.contains(record.target)) reset();
      if (record.type === "childList") {
        record.addedNodes.forEach((node) => {
          if (node.nodeType !== Node.ELEMENT_NODE) return;
          if (node.matches("[data-highlight-target]")) resizeObserver.observe(node);
          node.querySelectorAll("[data-highlight-target]").forEach((target) => resizeObserver.observe(target));
        });
      }
      shouldUpdate = true;
    });
    if (!shouldUpdate) return;
    scheduleUpdate();
  });
  mutationObserver.observe(group, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ["aria-pressed", "aria-expanded", "aria-selected", "hidden", "inert", "style", "class"],
  });
  for (let ancestor = group.parentElement; ancestor; ancestor = ancestor.parentElement) {
    mutationObserver.observe(ancestor, { attributes: true, attributeFilter: ["hidden", "inert"] });
  }
  window.addEventListener("resize", scheduleUpdate);
  scheduleUpdate();
};

document.querySelectorAll("[data-highlight-group]").forEach(registerHighlightGroup);
new MutationObserver((records) => {
  records.forEach((record) => {
    record.addedNodes.forEach((node) => {
      if (node.nodeType !== Node.ELEMENT_NODE) return;
      if (node.matches?.("[data-highlight-group]")) registerHighlightGroup(node);
      node.querySelectorAll?.("[data-highlight-group]").forEach(registerHighlightGroup);
    });
  });
}).observe(document.documentElement, { childList: true, subtree: true });
