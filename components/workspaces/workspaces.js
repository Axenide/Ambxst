(() => {
  const root = document.querySelector('[data-workspaces-widget]');
  if (!root) return;
  const rangesEl = root.querySelector('[data-workspaces-ranges]');
  const highlightEl = root.querySelector('[data-workspaces-highlight]');
  const slotsEl = root.querySelector('[data-workspaces-slots]');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const SHOWN = 10;
  let slotSize = 28;
  let activeNumber = null;
  let displayedFast = -1;
  let displayedSlow = -1;
  let highlightFrame = 0;
  const lastFocusedByWorkspace = new Map();
  const iconPathCache = new Map();
  const slotButtons = [];

  const parseNumber = (value) => Number.parseInt(String(value ?? '').split(':').pop(), 10);

  const switchTo = async (number) => {
    try {
      await window.axctlRequest('Workspace.Switch', { id: String(number) });
    } catch {
      try {
        await window.axtml?.call('execRun', { cmd: ['axctl', 'workspace', 'switch', String(number)] });
      } catch {}
    }
  };

  function setSlotDot(button) {
    const dot = document.createElement('span');
    dot.className = 'workspaces-dot';
    dot.setAttribute('aria-hidden', 'true');
    button.replaceChildren(dot);
  }

  async function updateSlotIcon(button, appId) {
    const token = (button._iconToken = (button._iconToken || 0) + 1);
    let path = iconPathCache.get(appId);
    if (!path) {
      try {
        const resolved = await window.axctlRequest('Icon.ResolveMany', { names: [appId], size: 48, scale: 1 });
        path = resolved?.[appId] || '';
        if (path) iconPathCache.set(appId, path);
      } catch {
        path = '';
      }
    }
    if (token !== button._iconToken) return;
    if (!path) {
      setSlotDot(button);
      return;
    }
    const img = document.createElement('img');
    img.className = 'workspaces-icon';
    img.dataset.iconPath = path;
    img.alt = '';
    button.replaceChildren(img);
    if (window.loadAppIcon) window.loadAppIcon(img);
    else img.src = `file://${path}`;
  }

  for (let index = 0; index < SHOWN; index += 1) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'workspaces-slot';
    button.addEventListener('click', () => {
      const number = Number(button.dataset.workspace);
      if (Number.isFinite(number)) switchTo(number);
    });
    new MutationObserver(() => {
      if (!button.childElementCount) setSlotDot(button);
    }).observe(button, { childList: true });
    setSlotDot(button);
    slotsEl.append(button);
    slotButtons.push(button);
  }

  function renderHighlight(occupiedActive) {
    if (displayedFast < 0 || displayedSlow < 0) {
      highlightEl.style.opacity = '0';
      return;
    }
    const low = Math.min(displayedFast, displayedSlow);
    const high = Math.max(displayedFast, displayedSlow);
    highlightEl.style.opacity = '1';
    highlightEl.style.left = `${8 + low * slotSize}px`;
    highlightEl.style.width = `${(high - low) * slotSize + slotSize - 8}px`;
    highlightEl.style.borderRadius = occupiedActive ? '12px' : '10px';
  }

  function animateHighlight(target, occupiedActive) {
    cancelAnimationFrame(highlightFrame);
    if (displayedFast < 0 || reduceMotion.matches) {
      displayedFast = target;
      displayedSlow = target;
      renderHighlight(occupiedActive);
      return;
    }
    const startFast = displayedFast;
    const startSlow = displayedSlow;
    const startedAt = performance.now();
    const easeOutSine = (t) => Math.sin((t * Math.PI) / 2);
    const step = (now) => {
      const fastProgress = easeOutSine(Math.min(1, (now - startedAt) / 100));
      const slowProgress = easeOutSine(Math.min(1, (now - startedAt) / 300));
      displayedFast = startFast + (target - startFast) * fastProgress;
      displayedSlow = startSlow + (target - startSlow) * slowProgress;
      renderHighlight(occupiedActive);
      if (fastProgress < 1 || slowProgress < 1) highlightFrame = requestAnimationFrame(step);
      else {
        displayedFast = target;
        displayedSlow = target;
        renderHighlight(occupiedActive);
      }
    };
    highlightFrame = requestAnimationFrame(step);
  }

  function renderRanges(ranges) {
    while (rangesEl.childElementCount < ranges.length) {
      const range = document.createElement('div');
      range.className = 'workspaces-range';
      rangesEl.append(range);
    }
    [...rangesEl.children].forEach((element, index) => {
      const range = ranges[index];
      if (!range) {
        element.style.display = 'none';
        return;
      }
      element.style.display = '';
      element.style.left = `${range.start * slotSize}px`;
      element.style.width = `${(range.end - range.start + 1) * slotSize}px`;
    });
  }

  function render(state) {
    const workspaces = Array.isArray(state?.workspaces) ? state.workspaces : [];
    const windows = Array.isArray(state?.windows) ? state.windows : [];
    const active = workspaces.find((workspace) => workspace.is_active)
      ?? workspaces.find((workspace) => workspace.metadata?.focused);
    const number = parseNumber(active?.name ?? active?.id);
    if (!Number.isFinite(number)) return;
    if (slotButtons[0]?.offsetWidth) slotSize = slotButtons[0].offsetWidth;

    const windowsByWorkspace = new Map();
    for (const windowInfo of windows) {
      const workspaceNumber = parseNumber(windowInfo.workspace_id);
      if (Number.isFinite(workspaceNumber)) {
        const grouped = windowsByWorkspace.get(workspaceNumber) || [];
        grouped.push(windowInfo);
        windowsByWorkspace.set(workspaceNumber, grouped);
      }
      if ((windowInfo.is_focused || windowInfo.metadata?.focused) && windowInfo.app_id) {
        const focusedWorkspace = parseNumber(windowInfo.workspace_id);
        if (Number.isFinite(focusedWorkspace)) lastFocusedByWorkspace.set(focusedWorkspace, windowInfo.app_id);
      }
    }

    const groupBase = Math.floor((Math.max(1, number) - 1) / SHOWN) * SHOWN + 1;
    const occupied = slotButtons.map((_, index) => (windowsByWorkspace.get(groupBase + index) || []).length > 0);
    const ranges = [];
    let rangeStart = -1;
    occupied.forEach((isOccupied, index) => {
      if (isOccupied && rangeStart < 0) rangeStart = index;
      if (!isOccupied && rangeStart >= 0) {
        ranges.push({ start: rangeStart, end: index - 1 });
        rangeStart = -1;
      }
    });
    if (rangeStart >= 0) ranges.push({ start: rangeStart, end: occupied.length - 1 });
    renderRanges(ranges);

    slotButtons.forEach((button, index) => {
      const workspaceNumber = groupBase + index;
      button.dataset.workspace = String(workspaceNumber);
      button.setAttribute('aria-label', `Workspace ${workspaceNumber}${workspaceNumber === number ? ', current' : ''}`);
      if (workspaceNumber === number) button.setAttribute('aria-current', 'true');
      else button.removeAttribute('aria-current');
      button.classList.toggle('is-occupied', occupied[index]);
      const windowsInWorkspace = windowsByWorkspace.get(workspaceNumber) || [];
      const appId = occupied[index] ? lastFocusedByWorkspace.get(workspaceNumber) || windowsInWsApp(windowsInWorkspace) : '';
      if (appId) {
        if (button.dataset.iconApp !== appId) {
          button.dataset.iconApp = appId;
          updateSlotIcon(button, appId);
        }
      } else {
        button.dataset.iconApp = '';
        button._iconToken = (button._iconToken || 0) + 1;
        setSlotDot(button);
      }
    });

    function windowsInWsApp(windowsInWorkspace) {
      return windowsInWorkspace[0]?.app_id || '';
    }

    animateHighlight(number - groupBase, occupied[number - groupBase] || false);
    activeNumber = number;
    root.hidden = false;
  }

  let wheelAccumulator = 0;
  let wheelIdleTimer = 0;
  root.addEventListener(
    'wheel',
    (event) => {
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta || activeNumber == null) return;
      event.preventDefault();
      wheelAccumulator += delta;
      clearTimeout(wheelIdleTimer);
      wheelIdleTimer = setTimeout(() => {
        wheelAccumulator = 0;
      }, 150);
      if (Math.abs(wheelAccumulator) < 40) return;
      const target = activeNumber + Math.sign(wheelAccumulator);
      wheelAccumulator = 0;
      if (target >= 1) switchTo(target);
    },
    { passive: false },
  );

  async function refresh() {
    if (!window.axctlRequest) return;
    const [workspacesResult, windowsResult] = await Promise.allSettled([
      window.axctlRequest('Workspace.List'),
      window.axctlRequest('Window.List'),
    ]);
    if (workspacesResult.status !== 'fulfilled') return;
    render({
      workspaces: workspacesResult.value,
      windows: windowsResult.status === 'fulfilled' ? windowsResult.value : [],
    });
  }

  window.addEventListener('axctl:state', (event) => render(event.detail));
  refresh();
  setInterval(refresh, 2000);
})();
