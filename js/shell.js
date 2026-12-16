(() => {
  const clock = document.querySelector('[data-clock]');
  if (clock) {
    const updateClock = () => {
      const now = new Date();
      const text = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      clock.textContent = text;
      clock.setAttribute('datetime', text);
    };
    updateClock();
    setInterval(updateClock, 1000);
  }

  const notch = document.querySelector('[data-notch]');
  if (!notch) return;

  const triggers = [...document.querySelectorAll('[data-notch-open]')];
  const collapsed = notch.querySelector('[data-notch-collapsed]');
  const expanded = notch.querySelector('[data-notch-expanded]');
  const surface = notch.querySelector('.notch-surface');
  const dismiss = document.querySelector('[data-notch-dismiss]');
  if (!triggers.length || !collapsed || !expanded || !surface || !dismiss) return;

  const panels = [...expanded.querySelectorAll('[data-notch-panel]')];
  const dashboardTabs = [...expanded.querySelectorAll('[data-dashboard-tab]')];
  const dashboardTabNav = expanded.querySelector('.dashboard-tabs');
  const dashboardPanes = [...expanded.querySelectorAll('[data-dashboard-pane]')];
  const search = expanded.querySelector('[data-launcher-search]');
  let apps = [];
  const appList = expanded.querySelector('#app-list');
  const empty = expanded.querySelector('[data-launcher-empty]');
  let selectedApp = null;
  let selectedIndex = -1;
  let heldDirection = 0;
  let pendingDirection = 0;
  let heldFractional = null;
  let heldFrame = 0;
  let heldTimer = 0;
  let lastHeldAt = 0;
  let filteredEntries = [];
  let listScrollToken = 0;
  let wheelScrollTarget = null;
  let wheelScrollTimer = 0;
  let windowStart = -1;
  let windowEnd = -1;
  let listScrollAnimating = false;
  let windowFrame = 0;
  let catalogEntries = null;
  let catalogPromise = null;
  const entryByRow = new WeakMap();
  const iconPathByName = new Map();
  const iconDataByPath = new Map();
  const panelFades = new WeakMap();
  let tabMotion;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let opener;
  let requestedView;
  let stateVersion = 0;

  let axctlSocketId = null;
  let axctlConnectPromise = null;
  let axctlSocketCandidates = null;
  let axctlDaemonSpawned = false;
  let axctlDaemonSpawnPromise = null;
  let axctlNextRequestId = 1;
  const axctlPending = new Map();

  window.addEventListener('socketData', (event) => {
    let response;
    try {
      response = JSON.parse(String(event.data ?? ''));
    } catch {
      return;
    }
    const pending = axctlPending.get(response.id);
    if (!pending) return;
    axctlPending.delete(response.id);
    if (typeof response.error === 'string') pending.reject(new Error(response.error));
    else pending.resolve(response.result);
  });

  window.addEventListener('socketClosed', (event) => {
    if (event.id !== axctlSocketId) return;
    axctlSocketId = null;
    axctlConnectPromise = null;
    const error = new Error(String(event.error || 'axctl socket closed'));
    for (const pending of axctlPending.values()) pending.reject(error);
    axctlPending.clear();
  });

  const discoverAxctlSocketCandidates = async () => {
    if (axctlSocketCandidates) return axctlSocketCandidates;
    const candidates = [];
    const addCandidate = (path) => {
      if (typeof path === 'string' && path.startsWith('/') && path.endsWith('.sock') && !candidates.includes(path)) {
        candidates.push(path);
      }
    };
    try {
      const result = await window.axtml?.call('execRun', {
        cmd: [
          'sh',
          '-c',
          'p=${AXCTL_SOCKET:-${XDG_RUNTIME_DIR:+$XDG_RUNTIME_DIR/axctl.sock}}; if [ -z "$p" ]; then p=/tmp/axctl-$(id -u).sock; fi; printf "%s\n%s" "$p" "$(id -u)"',
        ],
        timeoutMs: 5000,
      });
      const lines = String(result?.stdout || '').trim().split(/\r?\n/);
      addCandidate(lines[0]);
      const uid = lines[1]?.trim();
      if (uid && /^\d+$/.test(uid)) {
        addCandidate(`/run/user/${uid}/axctl.sock`);
        addCandidate(`/tmp/axctl-${uid}.sock`);
      }
    } catch {
      // Fall through with no candidates; the launcher reports unavailable.
    }
    if (candidates.length) axctlSocketCandidates = candidates;
    return candidates;
  };

  const startAxctlDaemon = () => {
    if (axctlDaemonSpawned) return Promise.resolve(true);
    if (axctlDaemonSpawnPromise) return axctlDaemonSpawnPromise;
    axctlDaemonSpawnPromise = (async () => {
      try {
        const result = await window.axtml?.call('execSpawn', { cmd: ['axctl', 'daemon'] });
        if (result?.id != null) {
          axctlDaemonSpawned = true;
          return true;
        }
      } catch {
        // The connect retry below reports the failure.
      }
      return false;
    })();
    return axctlDaemonSpawnPromise;
  };

  const connectAxctl = async () => {
    if (axctlSocketId !== null) return axctlSocketId;
    if (axctlConnectPromise) return axctlConnectPromise;
    axctlConnectPromise = (async () => {
      const candidates = await discoverAxctlSocketCandidates();
      const tryConnect = async () => {
        let lastError;
        for (const path of candidates) {
          try {
            const connected = await window.axtml.call('socketConnect', {
              path,
              lineMode: true,
              timeoutMs: 5000,
            });
            axctlSocketId = connected.id;
            return axctlSocketId;
          } catch (error) {
            lastError = error;
          }
        }
        throw lastError || new Error('axctl socket unavailable');
      };
      try {
        return await tryConnect();
      } catch (firstError) {
        if (!(await startAxctlDaemon())) throw firstError;
        const deadline = Date.now() + 5000;
        let lastError = firstError;
        while (Date.now() < deadline) {
          try {
            return await tryConnect();
          } catch (error) {
            lastError = error;
            await new Promise((resolve) => setTimeout(resolve, 250));
          }
        }
        throw lastError;
      }
    })();
    try {
      return await axctlConnectPromise;
    } finally {
      axctlConnectPromise = null;
    }
  };

  const axctlRequest = (method, params = {}) => {
    if (axctlSocketId === null) return connectAxctl().then(() => axctlRequest(method, params));
    const socketId = axctlSocketId;
    const id = axctlNextRequestId;
    axctlNextRequestId += 1;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        axctlPending.delete(id);
        reject(new Error(`axctl ${method} timed out`));
      }, 10000);
      axctlPending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      window.axtml.call('socketSend', socketId, `${JSON.stringify({ id, method, params })}\n`).catch((error) => {
        axctlPending.delete(id);
        clearTimeout(timer);
        reject(error);
      });
    });
  };

  const syncTriggers = () => {
    search?.addEventListener('keyup', (event) => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
    const direction = event.key === 'ArrowDown' ? 1 : -1;
    if (heldDirection === direction) stopHeldNavigation(true);
    else if (pendingDirection === direction) {
      pendingDirection = 0;
      clearTimeout(heldTimer);
    }
  });

  triggers.forEach((button) => {
      button.setAttribute('aria-expanded', String(button.dataset.notchOpen === requestedView));
    });
  };

  const sizeToExpandedView = () => {
    const { width, height } = expanded.getBoundingClientRect();
    surface.style.width = `${width}px`;
    surface.style.height = `${height}px`;
  };

  const cancelListScrollAnimation = () => {
    listScrollToken += 1;
    listScrollAnimating = false;
    if (heldFrame) cancelAnimationFrame(heldFrame);
    heldFrame = 0;
    heldDirection = 0;
    pendingDirection = 0;
    clearTimeout(heldTimer);
    if (appList?.hasAttribute('data-highlight-lock')) {
      appList.removeAttribute('data-highlight-lock');
      const surface = appList.querySelector('[data-highlight-surface]');
      if (surface) surface.style.transition = '';
    }
  };

  const scrollIndexIntoView = (index, target) => {
    if (!appList || target === null) return;
    const from = appList.scrollTop;
    if (target === from) return;
    wheelScrollTarget = null;
    clearTimeout(wheelScrollTimer);
    if (reducedMotion.matches) {
      cancelListScrollAnimation();
      appList.scrollTop = target;
      return;
    }
    const token = ++listScrollToken;
    listScrollAnimating = true;
    const rowTop = index * 48;
    const highlightSurface = appList.querySelector('[data-highlight-surface]');
    const visualTop = rowTop - target;
    const currentVisual = highlightSurface
      ? highlightSurface.getBoundingClientRect().top - appList.getBoundingClientRect().top - appList.clientTop
      : null;
    const useLock =
      Boolean(highlightSurface) &&
      currentVisual !== null &&
      Math.abs(visualTop - currentVisual) <= 49;
    const finishLock = () => {
      listScrollAnimating = false;
      if (appList.dataset.highlightLock !== String(token)) return;
      appList.removeAttribute('data-highlight-lock');
      if (highlightSurface) highlightSurface.style.transition = '';
    };
    if (useLock) {
      appList.dataset.highlightLock = String(token);
      highlightSurface.style.transition = 'none';
    }
    const durationMs = Math.min(260, Math.max(180, Math.abs(target - from) * 2));
    let start;
    const step = (now) => {
      if (token !== listScrollToken) {
        if (useLock) finishLock();
        return;
      }
      if (start === undefined) start = now;
      const t = Math.min(1, (now - start) / durationMs);
      const eased = t * t * (3 - 2 * t);
      appList.scrollTop = from + (target - from) * eased;
      if (useLock) highlightSurface.style.top = `${visualTop + appList.scrollTop}px`;
      if (t < 1) requestAnimationFrame(step);
      else {
        listScrollAnimating = false;
        if (useLock) finishLock();
      }
    };
    requestAnimationFrame(step);
  };

  const setSelectedAppIndex = (index) => {
    const previousApp = selectedApp;
    selectedIndex = index != null && filteredEntries[index] ? index : -1;
    selectedApp =
      selectedIndex >= 0 ? apps.find((row) => Number(row.dataset.index) === selectedIndex) ?? null : null;
    if (selectedIndex >= 0 && !selectedApp) selectedIndex = -1;
    if (previousApp && previousApp !== selectedApp) previousApp.setAttribute('aria-selected', 'false');
    if (selectedApp) selectedApp.setAttribute('aria-selected', 'true');
    if (search) {
      if (selectedApp) search.setAttribute('aria-activedescendant', selectedApp.id);
      else search.removeAttribute('aria-activedescendant');
    }
  };

  const selectAppByIndex = (index) => {
    if (heldFrame) stopHeldNavigation(false);
    let targetScroll = null;
    const nextIndex = index != null && filteredEntries[index] ? index : -1;
    if (nextIndex >= 0 && appList) {
      const rowTop = nextIndex * 48;
      const viewHeight = 240;
      const viewTop = appList.scrollTop;
      if (rowTop < viewTop) targetScroll = rowTop;
      else if (rowTop + 48 > viewTop + viewHeight) targetScroll = rowTop + 48 - viewHeight;
      targetScroll =
        targetScroll === null
          ? viewTop
          : Math.max(0, Math.min(targetScroll, Math.max(0, filteredEntries.length * 48 - viewHeight)));
      renderWindowForScroll(targetScroll);
    }
    setSelectedAppIndex(nextIndex);
    if (selectedApp && targetScroll !== null) scrollIndexIntoView(selectedIndex, targetScroll);
    requestAnimationFrame(updateAppListMask);
    setTimeout(updateAppListMask, 140);
  };

  let appListMaskFrame = 0;
  function updateAppListMask() {
    if (!appList) return;
    const listRect = appList.getBoundingClientRect();
    const maxScroll = Math.max(0, appList.scrollHeight - appList.clientHeight);
    let fadeTop = appList.scrollTop > 1;
    let fadeBottom = appList.scrollTop < maxScroll - 1;
    const surface = appList.querySelector('[data-highlight-surface]');
    const atBottomEdge = (element) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      return rect.bottom >= listRect.bottom - 2 && rect.top < listRect.bottom;
    };
    const atTopEdge = (element) => {
      if (!element) return false;
      const rect = element.getBoundingClientRect();
      return rect.top <= listRect.top + 2 && rect.bottom > listRect.top;
    };
    let evadeTop = false;
    let evadeBottom = false;
    if (surface?.classList.contains('is-visible')) {
      if (atBottomEdge(surface) || atBottomEdge(selectedApp)) {
        fadeBottom = false;
        evadeBottom = true;
      }
      if (atTopEdge(surface) || atTopEdge(selectedApp)) {
        fadeTop = false;
        evadeTop = true;
      }
    }
    appList.classList.toggle('mask-fade-top', fadeTop);
    appList.classList.toggle('mask-fade-bottom', fadeBottom);
    appList.classList.toggle('mask-evade-top', evadeTop);
    appList.classList.toggle('mask-evade-bottom', evadeBottom);
  }

  const scheduleAppListMask = () => {
    if (appListMaskFrame) return;
    appListMaskFrame = requestAnimationFrame(() => {
      appListMaskFrame = 0;
      updateAppListMask();
    });
  };

  const moveAppSelection = (direction) => {
    if (!filteredEntries.length) return;
    if (selectedIndex < 0) {
      if (direction > 0) selectAppByIndex(0);
      return;
    }
    if (direction < 0 && selectedIndex === 0) {
      selectAppByIndex(null);
      return;
    }
    selectAppByIndex((selectedIndex + direction + filteredEntries.length) % filteredEntries.length);
  };

  function stopHeldNavigation(settle = true) {
    clearTimeout(heldTimer);
    pendingDirection = 0;
    if (heldFrame) cancelAnimationFrame(heldFrame);
    heldFrame = 0;
    const wasActive = heldDirection !== 0;
    heldDirection = 0;
    listScrollAnimating = false;
    if (appList?.dataset.highlightLock === 'held') {
      appList.removeAttribute('data-highlight-lock');
      const surface = appList.querySelector('[data-highlight-surface]');
      if (surface) surface.style.transition = '';
    }
    const fractional = heldFractional;
    heldFractional = null;
    if (settle && wasActive && fractional !== null && filteredEntries.length) {
      const target = Math.max(0, Math.min(filteredEntries.length - 1, Math.round(fractional)));
      selectAppByIndex(target);
    }
  }

  function isSelectedAtEdge(direction) {
    if (!selectedApp || !appList) return false;
    const listRect = appList.getBoundingClientRect();
    const rect = selectedApp.getBoundingClientRect();
    return direction > 0 ? rect.bottom >= listRect.bottom - 2 : rect.top <= listRect.top + 2;
  }

  function engageHeldNavigation() {
    if (heldFrame || !pendingDirection || selectedIndex < 0) return;
    if (!isSelectedAtEdge(pendingDirection)) {
      pendingDirection = 0;
      return;
    }
    clearTimeout(heldTimer);
    const surface = appList?.querySelector('[data-highlight-surface]');
    if (surface && !surface.classList.contains('is-positioned')) {
      heldFrame = requestAnimationFrame(() => {
        heldFrame = 0;
        engageHeldNavigation();
      });
      return;
    }
    heldDirection = pendingDirection;
    heldFractional = selectedIndex;
    lastHeldAt = performance.now();
    if (surface) {
      appList.dataset.highlightLock = 'held';
      surface.style.transition = 'none';
      surface.classList.add('is-visible', 'is-positioned');
      surface.style.top = `${heldFractional * 48}px`;
    }
    listScrollAnimating = true;
    heldFrame = requestAnimationFrame(stepHeldNavigation);
  }

  function stepHeldNavigation(now) {
    heldFrame = 0;
    if (!heldDirection || requestedView !== 'launcher') {
      stopHeldNavigation(false);
      return;
    }
    const dt = Math.min(100, now - lastHeldAt);
    lastHeldAt = now;
    heldFractional += (heldDirection * dt) / 120;
    if (heldDirection > 0 && heldFractional >= filteredEntries.length) {
      heldFractional -= filteredEntries.length;
    }
    if (heldDirection < 0 && heldFractional < 0) {
      stopHeldNavigation(false);
      setSelectedAppIndex(-1);
      requestAnimationFrame(updateAppListMask);
      setTimeout(updateAppListMask, 140);
      return;
    }
    const viewHeight = 240;
    const maxScroll = Math.max(0, filteredEntries.length * 48 - viewHeight);
    const rowTop = heldFractional * 48;
    let desired = appList.scrollTop;
    if (rowTop < desired) desired = rowTop;
    else if (rowTop + 48 > desired + viewHeight) desired = rowTop + 48 - viewHeight;
    desired = Math.max(0, Math.min(maxScroll, desired));
    renderWindowForScroll(desired);
    const targetIndex = Math.max(0, Math.min(filteredEntries.length - 1, Math.round(heldFractional)));
    if (targetIndex !== selectedIndex) setSelectedAppIndex(targetIndex);
    appList.scrollTop = desired;
    const surface = appList.querySelector('[data-highlight-surface]');
    if (surface) surface.style.top = `${rowTop}px`;
    heldFrame = requestAnimationFrame(stepHeldNavigation);
  }

  const normalizeSearchText = (value) =>
    String(value ?? '')
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .toLowerCase();

  const entrySearchText = (entry) =>
    normalizeSearchText(
      [
        entry.name,
        entry.genericName,
        entry.comment,
        entry.exec,
        (entry.command || []).join(' '),
        (entry.keywords || []).join(' '),
        (entry.categories || []).join(' '),
        entry.id,
      ]
        .filter(Boolean)
        .join(' '),
    );

  const filterApps = () => {
    if (!search) return;
    const query = normalizeSearchText(search.value.trim());
    filteredEntries = catalogEntries
      ? catalogEntries.filter((entry) => !query || entrySearchText(entry).includes(query))
      : [];
    renderFilteredApps();
    if (query && filteredEntries.length) selectAppByIndex(0);
    if (empty) {
      const anyVisible = filteredEntries.length > 0;
      if (!anyVisible && catalogEntries) empty.textContent = 'No apps found. Try another search.';
      empty.hidden = anyVisible;
    }
  };

  const iconMimeByExtension = (path) => {
    if (path.endsWith('.svg')) return 'image/svg+xml';
    if (path.endsWith('.png')) return 'image/png';
    if (path.endsWith('.jpg') || path.endsWith('.jpeg')) return 'image/jpeg';
    if (path.endsWith('.webp')) return 'image/webp';
    return null;
  };

  const ICON_BATCH_SCRIPT = `
import sys,json,base64,os
paths=json.load(sys.stdin)
out={}
for p in paths:
    mime={'.svg':'image/svg+xml','.png':'image/png','.jpg':'image/jpeg','.jpeg':'image/jpeg','.webp':'image/webp'}.get(os.path.splitext(p)[1].lower())
    try:
        out[p]=('data:'+mime+';base64,'+base64.b64encode(open(p,'rb').read()).decode()) if mime and p.startswith('/') and os.path.getsize(p)<=1048576 else None
    except Exception:
        out[p]=None
sys.stdout.write(json.dumps(out))
`;
  const iconQueue = new Set();
  const iconDataResolvers = new Map();
  let iconFlushTimer = null;
  let iconFlushRunning = false;

  const flushIconQueue = async () => {
    iconFlushTimer = null;
    if (iconFlushRunning) return;
    const paths = [...iconQueue].filter((path) => iconDataResolvers.has(path));
    iconQueue.clear();
    if (!paths.length) return;
    iconFlushRunning = true;
    let parsed = {};
    try {
      const result = await window.axtml?.call('execRun', {
        cmd: ['python3', '-c', ICON_BATCH_SCRIPT],
        stdin: JSON.stringify(paths),
        timeoutMs: 10000,
        maxBytes: 16 << 20,
      });
      if (result?.code === 0) parsed = JSON.parse(String(result.stdout || '{}'));
    } catch {
      parsed = {};
    }
    iconFlushRunning = false;
    for (const path of paths) {
      const resolve = iconDataResolvers.get(path);
      iconDataResolvers.delete(path);
      resolve?.(parsed[path] || null);
    }
    if (iconQueue.size) iconFlushTimer = setTimeout(flushIconQueue, 50);
  };

  const readIconAsDataUri = (path, mime) => {
    if (!mime || !path.startsWith('/')) return Promise.resolve(null);
    if (!iconDataByPath.has(path)) {
      iconDataByPath.set(
        path,
        new Promise((resolve) => {
          iconDataResolvers.set(path, resolve);
        }),
      );
      iconQueue.add(path);
      clearTimeout(iconFlushTimer);
      if (iconQueue.size >= 16) flushIconQueue();
      else iconFlushTimer = setTimeout(flushIconQueue, 50);
    }
    return iconDataByPath.get(path);
  };

  let fileIconsBlocked = false;

  const loadAppIcon = async (img) => {
    if (img.dataset.iconLoading) return;
    img.dataset.iconLoading = 'true';
    const path = img.dataset.iconPath || '';
    if (!path.startsWith('/')) {
      img.remove();
      return;
    }
    img.addEventListener('load', () => img.classList.add('is-loaded'), { once: true });
    const loadAsDataUri = async () => {
      try {
        const dataUri = await readIconAsDataUri(path, iconMimeByExtension(path));
        if (dataUri) img.src = dataUri;
        else img.remove();
      } catch {
        img.remove();
      }
    };
    if (fileIconsBlocked) {
      loadAsDataUri();
      return;
    }
    img.addEventListener(
      'error',
      async () => {
        fileIconsBlocked = true;
        loadAsDataUri();
      },
      { once: true },
    );
    img.src = `file://${path}`;
  };

  const appIconObserver =
    appList && 'IntersectionObserver' in window
      ? new IntersectionObserver(
          (entries) => {
            for (const entry of entries) {
              if (entry.isIntersecting) {
                appIconObserver.unobserve(entry.target);
                loadAppIcon(entry.target);
              }
            }
          },
          { root: appList, rootMargin: '96px 0px' },
        )
      : null;

  const observeAppIcon = (img) => {
    if (appIconObserver) appIconObserver.observe(img);
    else loadAppIcon(img);
  };

  async function launchApp(entry) {
    if (!entry?.id) return;
    const request = axctlRequest('Application.Launch', { id: entry.id })
      .then(() => true)
      .catch(() => false);
    close();
    if (await request) return;
    try {
      if (entry.id.startsWith('-')) throw new Error('invalid application id');
      const result = await window.axtml?.call('execRun', {
        cmd: ['axctl', 'application', 'launch', entry.id],
        timeoutMs: 10000,
      });
      if (result?.code !== 0) throw new Error(String(result?.stderr || 'axctl launch failed'));
    } catch (error) {
      console.warn(`Failed to launch ${entry.id}`, error);
    }
  }

  const createAppRow = (entry, index, usedIds) => {
    const row = document.createElement('div');
    const baseId =
      String(entry.id || `app-${index}`)
        .replace(/\.desktop$/i, '')
        .replace(/[^a-zA-Z0-9_-]+/g, '-')
        .replace(/^-+|-+$/g, '') || `app-${index}`;
    let rowId = `launcher-app-${baseId}`;
    let suffix = 2;
    while (usedIds.has(rowId)) {
      rowId = `launcher-app-${baseId}-${suffix}`;
      suffix += 1;
    }
    usedIds.add(rowId);
    row.id = rowId;
    row.className = 'app-row';
    row.dataset.highlightTarget = '';
    row.dataset.launcherApp = '';
    row.dataset.appId = entry.id;
    row.dataset.index = String(index);
    row.setAttribute('role', 'option');
    row.setAttribute('aria-selected', 'false');
    entryByRow.set(row, entry);

    const icon = document.createElement('span');
    icon.className = 'app-icon';
    icon.setAttribute('aria-hidden', 'true');
    const iconPath = entry.icon
      ? iconPathByName.get(entry.icon) || (entry.icon.startsWith('/') ? entry.icon : '')
      : '';
    if (iconPath) {
      const img = document.createElement('img');
      img.className = 'app-icon-img';
      img.alt = '';
      img.draggable = false;
      img.dataset.iconPath = iconPath;
      icon.append(img);
      observeAppIcon(img);
    }

    const copy = document.createElement('span');
    copy.className = 'app-copy';
    const title = document.createElement('strong');
    title.textContent = entry.name || entry.id;
    const description = document.createElement('small');
    description.textContent = entry.comment || entry.genericName || (entry.categories || [])[0] || '';
    copy.append(title, description);
    row.append(icon, copy);

    row.addEventListener('pointerenter', () => {
      selectAppByIndex(index);
    });
    row.addEventListener('click', () => {
      launchApp(entry);
    });
    return row;
  };

  const topSpacer = appList?.querySelector('[data-app-list-spacer-top]');
  const bottomSpacer = appList?.querySelector('[data-app-list-spacer-bottom]');

  const renderWindowRange = (start, end) => {
    if (!appList || !topSpacer || !bottomSpacer) return;
    windowStart = start;
    windowEnd = end;
    const existingByIndex = new Map();
    for (const row of apps) {
      const index = Number(row.dataset.index);
      if (index >= start && index < end && row.dataset.appId === filteredEntries[index]?.id) {
        existingByIndex.set(index, row);
      } else {
        row.remove();
      }
    }
    apps = [];
    topSpacer.style.height = `${start * 48}px`;
    bottomSpacer.style.height = `${(filteredEntries.length - end) * 48}px`;
    const usedIds = new Set(existingByIndex.values().map((row) => row.id));
    for (let index = start; index < end; index += 1) {
      const row = existingByIndex.get(index) ?? createAppRow(filteredEntries[index], index, usedIds);
      appList.insertBefore(row, bottomSpacer);
      apps.push(row);
    }
  };

  const renderWindowForScroll = (scrollTopValue) => {
    if (!appList) return;
    const viewHeight = 240;
    const start = Math.max(0, Math.floor(scrollTopValue / 48) - 2);
    const end = Math.min(filteredEntries.length, Math.ceil((scrollTopValue + viewHeight) / 48) + 2);
    if (start === windowStart && end === windowEnd && apps.length === end - start) return;
    renderWindowRange(start, end);
  };

  const renderFilteredApps = () => {
    if (!appList || !empty) return;
    cancelListScrollAnimation();
    wheelScrollTarget = null;
    clearTimeout(wheelScrollTimer);
    appList.scrollTop = 0;
    windowStart = -1;
    windowEnd = -1;
    renderWindowForScroll(0);
    selectAppByIndex(null);
  };

  const scheduleWindowRender = () => {
    if (windowFrame || listScrollAnimating) return;
    windowFrame = requestAnimationFrame(() => {
      windowFrame = 0;
      renderWindowForScroll(appList.scrollTop);
      updateAppListMask();
    });
  };

  if (appList) {
    if ('ResizeObserver' in window) {
      new ResizeObserver(scheduleWindowRender).observe(appList);
    }
    appList.addEventListener(
      'scroll',
      () => {
        scheduleWindowRender();
        scheduleAppListMask();
      },
      { passive: true },
    );
    appList.addEventListener('wheel', cancelListScrollAnimation, { passive: true });
    appList.addEventListener('pointerdown', cancelListScrollAnimation);
    appList.addEventListener(
      'wheel',
      (event) => {
        const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
        if (!delta) return;
        const maxScroll = Math.max(0, appList.scrollHeight - appList.clientHeight);
        if (maxScroll <= 0) return;
        event.preventDefault();
        cancelListScrollAnimation();
        const unit = event.deltaMode === 1 ? 48 : event.deltaMode === 2 ? appList.clientHeight : 1;
        const capped = Math.max(-48, Math.min(48, delta * unit));
        const base = wheelScrollTarget ?? appList.scrollTop;
        const target = Math.max(0, Math.min(maxScroll, base + capped));
        wheelScrollTarget = target;
        renderWindowForScroll(target);
        appList.scrollTo({ top: target, behavior: reducedMotion.matches ? 'auto' : 'smooth' });
        clearTimeout(wheelScrollTimer);
        wheelScrollTimer = setTimeout(() => {
          wheelScrollTarget = null;
        }, 250);
      },
      { passive: false },
    );
  }

  const loadCatalog = () => {
    if (catalogEntries) return Promise.resolve(catalogEntries);
    if (!catalogPromise) {
      catalogPromise = (async () => {
        let entries;
        try {
          entries = await axctlRequest('Application.Top', {});
        } catch {
          entries = await axctlRequest('Application.List', {});
        }
        if (!Array.isArray(entries)) throw new Error('axctl returned an invalid application catalog');
        catalogEntries = entries.filter(
          (entry) => entry && typeof entry.id === 'string' && entry.id && !entry.hidden && !entry.noDisplay,
        );
        const iconNames = [
          ...new Set(catalogEntries.map((entry) => entry.icon).filter((icon) => typeof icon === 'string' && icon)),
        ];
        if (iconNames.length) {
          try {
            const resolved = await axctlRequest('Icon.ResolveMany', { names: iconNames, size: 48, scale: 1 });
            if (resolved && typeof resolved === 'object') {
              for (const [name, path] of Object.entries(resolved)) {
                if (path) iconPathByName.set(name, path);
              }
            }
          } catch {
            // Icons are decorative; rows fall back to the generic icon.
          }
        }
        return catalogEntries;
      })().catch((error) => {
        catalogPromise = null;
        catalogEntries = null;
        throw error;
      });
    }
    return catalogPromise;
  };

  const waitForTransitions = async (element) => {
    await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
  };

  const hidePanel = (panel) => {
    panel.hidden = true;
    panel.classList.remove('is-fading-out', 'is-transparent');
    panel.style.removeProperty('--pane-shift');
  };

  const swapPanels = (group, incoming, animate) => {
    if (!incoming) return;

    panelFades.delete(incoming);
    if (animate && incoming.hidden) incoming.classList.add('is-transparent');
    incoming.hidden = false;
    incoming.inert = false;
    incoming.classList.remove('is-fading-out');

    const outgoing = group.filter((panel) => panel !== incoming && !panel.hidden);
    outgoing.forEach((panel) => {
      panel.inert = true;
      if (animate) panel.classList.add('is-fading-out');
      else {
        panelFades.delete(panel);
        hidePanel(panel);
      }
    });

    if (animate) incoming.getBoundingClientRect();
    incoming.classList.remove('is-transparent');
    if (!animate) return;

    outgoing.forEach((panel) => {
      const fade = Symbol();
      panelFades.set(panel, fade);
      panel.classList.add('is-transparent');
      waitForTransitions(panel).then(() => {
        if (panelFades.get(panel) !== fade) return;
        panelFades.delete(panel);
        hidePanel(panel);
      });
    });
  };

  const afterTransitions = async (element, version, finish) => {
    await waitForTransitions(element);
    if (stateVersion === version) finish();
  };

  const setNotchKeyboard = (isExpanded) => {
    const request = isExpanded
      ? window.axtml?.call('armKeyboard', { band: 2 })
      : window.axtml?.call('releaseKeyboard');
    request?.catch(() => {});
  };

  const setExpanded = (isExpanded) => {
    const version = ++stateVersion;
    const currentSize = surface.getBoundingClientRect();
    collapsed.hidden = false;
    expanded.hidden = false;
    collapsed.inert = isExpanded;
    expanded.inert = !isExpanded;
    const collapsedSize = collapsed.getBoundingClientRect();
    surface.style.width = `${currentSize.width}px`;
    surface.style.height = `${currentSize.height}px`;

    notch.classList.toggle('is-expanded', isExpanded);
    notch.classList.toggle('is-closing', !isExpanded);
    dismiss.style.display = isExpanded ? 'block' : 'none';
    setNotchKeyboard(isExpanded);

    if (isExpanded) {
      sizeToExpandedView();
      afterTransitions(collapsed, version, () => { collapsed.hidden = true; });
    } else {
      surface.style.width = `min(${collapsedSize.width}px, var(--notch-collapsed-max-width))`;
      surface.style.height = `${collapsedSize.height}px`;
      afterTransitions(surface, version, () => {
        surface.style.removeProperty('width');
        surface.style.removeProperty('height');
        expanded.hidden = true;
        notch.classList.remove('is-closing');
      });
    }
  };

  const focusView = (view) => {
    const target = view === 'launcher' ? search ?? expanded : expanded;
    target.focus({ preventScroll: true });
  };

  const showView = (view) => {
    const isOpen = notch.classList.contains('is-expanded');
    notch.dataset.notchViewActive = view;
    if (view === 'dashboard') {
      const widgetsTab = dashboardTabs.find((item) => item.dataset.dashboardTab === 'widgets');
      const widgetsPane = dashboardPanes.find((pane) => pane.dataset.dashboardPane === 'widgets');
      if (widgetsTab && widgetsPane) {
        tabMotion?.cancel();
        dashboardTabs.forEach((item) => {
          item.setAttribute('aria-pressed', String(item === widgetsTab));
        });
        dashboardPanes.forEach((pane) => {
          const active = pane === widgetsPane;
          pane.hidden = !active;
          pane.inert = !active;
          pane.classList.remove('is-transparent', 'is-fading-out');
          pane.style.removeProperty('--pane-shift');
        });
      }
    }
    swapPanels(panels, panels.find((panel) => panel.dataset.notchPanel === view), isOpen);

    if (view === 'launcher' && search) {
      search.value = '';
      search.setAttribute('aria-expanded', 'true');
      filterApps();
      if (!catalogEntries && empty) {
        empty.textContent = 'Loading applications…';
        empty.hidden = false;
      }
      loadCatalog()
        .then(() => {
          if (requestedView === 'launcher') {
            filterApps();
            sizeToExpandedView();
          }
        })
        .catch(() => {
          if (requestedView === 'launcher' && empty) {
            empty.textContent = 'Applications unavailable';
            empty.hidden = false;
            sizeToExpandedView();
          }
        });
    } else if (search) {
      search.setAttribute('aria-expanded', 'false');
    }

    if (isOpen) sizeToExpandedView();
    else setExpanded(true);
    focusView(view);
  };

  const activateDashboardTab = (button) => {
    const tab = button.dataset.dashboardTab;
    const currentTab = dashboardTabs.find((item) => item.getAttribute('aria-pressed') === 'true');
    if (currentTab === button) return;
    const previousTab = currentTab?.dataset.dashboardTab;
    const previousIndex = dashboardTabs.indexOf(currentTab);
    const nextIndex = dashboardTabs.indexOf(button);
    const start = dashboardTabNav.getBoundingClientRect();
    tabMotion?.cancel();
    dashboardTabs.forEach((item) => {
      item.setAttribute('aria-pressed', String(item === button));
    });
    const direction = nextIndex > previousIndex ? 1 : -1;
    const incoming = dashboardPanes.find((pane) => pane.dataset.dashboardPane === tab);
    const outgoing = dashboardPanes.find((pane) => pane.dataset.dashboardPane === previousTab);
    if (!reducedMotion.matches && incoming) incoming.style.setProperty('--pane-shift', `${direction * 20}%`);
    if (!reducedMotion.matches && outgoing) outgoing.style.setProperty('--pane-shift', `${direction * -20}%`);
    swapPanels(dashboardPanes, dashboardPanes.find((pane) => pane.dataset.dashboardPane === tab), true);
    if (!reducedMotion.matches && incoming) {
      incoming.getBoundingClientRect();
      incoming.style.removeProperty('--pane-shift');
    }
    sizeToExpandedView();
    const end = dashboardTabNav.getBoundingClientRect();
    if (!reducedMotion.matches) {
      tabMotion = dashboardTabNav.animate([
        { width: `${start.width}px`, transform: `translate(${start.left - end.left}px, ${start.top - end.top}px)` },
        { width: `${end.width}px`, transform: 'translate(0, 0)' },
      ], { duration: 250, easing: getComputedStyle(document.documentElement).getPropertyValue('--notch-overshoot').trim() });
    }
  };

  dashboardTabs.forEach((button) => {
    button.addEventListener('click', () => activateDashboardTab(button));
  });

  document.addEventListener('keydown', (event) => {
    const isTabKey =
      event.key === 'Tab' ||
      event.key === 'ISO_Left_Tab' ||
      event.code === 'Tab' ||
      event.keyCode === 9 ||
      event.which === 9;
    if (!isTabKey || !event.ctrlKey || event.altKey || event.metaKey) return;
    if (requestedView !== 'dashboard' || !notch.classList.contains('is-expanded')) return;
    const currentIndex = Math.max(
      0,
      dashboardTabs.findIndex((item) => item.getAttribute('aria-pressed') === 'true'),
    );
    const backwards = event.shiftKey || event.key === 'ISO_Left_Tab';
    const nextIndex = backwards
      ? (currentIndex - 1 + dashboardTabs.length) % dashboardTabs.length
      : (currentIndex + 1) % dashboardTabs.length;
    const nextButton = dashboardTabs[nextIndex];
    if (!nextButton) return;
    event.preventDefault();
    const focusWasOnTab = dashboardTabs.includes(document.activeElement);
    activateDashboardTab(nextButton);
    if (focusWasOnTab) nextButton.focus({ preventScroll: true });
  });

  search?.addEventListener('input', () => {
    filterApps();
    sizeToExpandedView();
  });

  const close = () => {
    if (!notch.classList.contains('is-expanded')) return;
    stopHeldNavigation(false);
    requestedView = undefined;
    syncTriggers();
    search?.setAttribute('aria-expanded', 'false');
    setExpanded(false);
    opener?.focus({ preventScroll: true });
    if (opener?.matches('[data-highlight-target]:focus-visible')) opener.blur();
  };

  window.addEventListener('axtmlKeyboardGrabCleared', () => {
    if (requestedView === 'launcher') close();
  });

  search?.addEventListener('keydown', (event) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    if (!filteredEntries.length) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const direction = event.key === 'ArrowDown' ? 1 : -1;
      if (event.repeat) {
        if (heldDirection) return;
        const wrapsAtEnd = direction > 0 && selectedIndex >= filteredEntries.length - 1;
        const clearsAtStart = direction < 0 && selectedIndex === 0;
        if (!wrapsAtEnd && !clearsAtStart && selectedIndex >= 0 && isSelectedAtEdge(direction)) {
          pendingDirection = direction;
          engageHeldNavigation();
        } else {
          moveAppSelection(direction);
          pendingDirection = selectedIndex >= 0 ? direction : 0;
          if (pendingDirection) {
            clearTimeout(heldTimer);
            heldTimer = setTimeout(engageHeldNavigation, 180);
          }
        }
        return;
      }
      moveAppSelection(direction);
      pendingDirection = selectedIndex >= 0 ? direction : 0;
      if (pendingDirection) {
        clearTimeout(heldTimer);
        heldTimer = setTimeout(engageHeldNavigation, 180);
      }
    } else if (event.key === 'Home') {
      event.preventDefault();
      selectAppByIndex(0);
    } else if (event.key === 'End') {
      event.preventDefault();
      selectAppByIndex(filteredEntries.length - 1);
    } else if (event.key === 'Enter') {
      const entry = filteredEntries[selectedIndex] ?? filteredEntries[0];
      if (entry) {
        event.preventDefault();
        launchApp(entry);
      }
    }
  });

  triggers.forEach((button) => {
    button.addEventListener('click', () => {
      const view = button.dataset.notchOpen;
      if (requestedView === view) {
        close();
        return;
      }
      opener = button;
      requestedView = view;
      syncTriggers();
      showView(view);
    });
  });

  dismiss.addEventListener('click', close);
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') close();
  });
})();
