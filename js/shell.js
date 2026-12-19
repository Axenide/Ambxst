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
  let filteredEntries = [];
  let listScrollToken = 0;
  let wheelScrollTarget = null;
  let wheelScrollTimer = 0;
  let wheelScrollFrame = 0;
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
  let workspaceSocketId = null;
  let workspaceConnectPromise = null;
  let workspaceRetryTimer = 0;
  let workspaceRefreshPromise = null;
  let handleWorkspaceNotification = () => {};
  let subscribeWorkspaces = () => {};

  window.addEventListener('socketData', (event) => {
    let response;
    try {
      response = JSON.parse(String(event.data ?? ''));
    } catch {
      return;
    }
    if (event.id === workspaceSocketId && typeof response.method === 'string') {
      handleWorkspaceNotification(response);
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

  window.addEventListener('socketClosed', (event) => {
    if (event.id !== workspaceSocketId) return;
    workspaceSocketId = null;
    workspaceConnectPromise = null;
    clearTimeout(workspaceRetryTimer);
    workspaceRetryTimer = setTimeout(() => subscribeWorkspaces(), 1000);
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

  const openAxctlSocket = async () => {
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
          return connected.id;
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
  };

  const connectAxctl = async () => {
    if (axctlSocketId !== null) return axctlSocketId;
    if (axctlConnectPromise) return axctlConnectPromise;
    axctlConnectPromise = (async () => {
      axctlSocketId = await openAxctlSocket();
      return axctlSocketId;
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

  window.axctlRequest = axctlRequest;

  const compactPill = document.querySelector('[data-workspaces-compact]');
  const compactActiveRing = compactPill?.querySelector('.workspaces-compact-ring-active') || null;
  const compactIconSlot = compactPill?.querySelector('[data-workspaces-compact-center]') || null;
  let compactIconAppId = null;
  let compactIconToken = 0;
  let compactWorkspaceNumber = null;
  const showCompactNumber = () => {
    if (!compactIconSlot) return;
    const text = compactWorkspaceNumber == null ? '' : String(compactWorkspaceNumber);
    if (compactIconSlot.textContent !== text) compactIconSlot.textContent = text;
  };
  if (compactIconSlot) {
    new MutationObserver(() => {
      if (!compactIconSlot.querySelector('img')) showCompactNumber();
    }).observe(compactIconSlot, { childList: true });
  }
  const updateCompactFocusedWindowIcon = async (windows) => {
    if (!compactIconSlot) return;
    const focused = windows?.find((window) => window.is_focused)
      ?? windows?.find((window) => window.metadata?.focused);
    const appId = focused?.app_id || '';
    if (appId === compactIconAppId) return;
    compactIconAppId = appId;
    const token = ++compactIconToken;
    compactIconSlot.replaceChildren();
    if (!appId) {
      showCompactNumber();
      return;
    }
    let path = iconPathByName.get(appId);
    if (!path) {
      try {
        const resolved = await axctlRequest('Icon.ResolveMany', { names: [appId], size: 48, scale: 1 });
        path = resolved?.[appId] || '';
        if (path) iconPathByName.set(appId, path);
      } catch {
        return;
      }
    }
    if (token !== compactIconToken || !path) return;
    compactIconSlot.replaceChildren();
    const img = document.createElement('img');
    img.className = 'workspaces-compact-window-icon';
    img.dataset.iconPath = path;
    img.alt = '';
    compactIconSlot.append(img);
    loadAppIcon(img);
  };
  const renderCompactWorkspaces = (workspaces) => {
    if (!compactPill || !compactActiveRing || !Array.isArray(workspaces)) return;
    const active = workspaces?.find((workspace) => workspace.is_active)
      ?? workspaces?.find((workspace) => workspace.metadata?.focused);
    const raw = String(active?.name ?? active?.id ?? '').split(':').pop();
    const number = Number.parseInt(raw, 10);
    if (!active || !Number.isFinite(number)) return;
    const lapIndex = Math.max(1, number) - 1;
    compactActiveRing.style.transform = `rotate(${-90 + lapIndex * 36}deg)`;
    compactWorkspaceNumber = number;
    if (!compactIconSlot?.querySelector('img')) showCompactNumber();
    compactPill.setAttribute('aria-label', `Workspace ${number}`);
    compactPill.hidden = false;
  };
  const refreshCompactWorkspaces = () => {
    if (!compactPill) return Promise.resolve();
    if (workspaceRefreshPromise) return workspaceRefreshPromise;
    workspaceRefreshPromise = Promise.allSettled([
      axctlRequest('Workspace.List'),
      axctlRequest('Window.List'),
    ])
      .then(([workspaces, windows]) => {
        if (workspaces.status === 'fulfilled') renderCompactWorkspaces(workspaces.value);
        if (windows.status === 'fulfilled') updateCompactFocusedWindowIcon(windows.value);
      })
      .finally(() => {
        workspaceRefreshPromise = null;
      });
    return workspaceRefreshPromise;
  };

  handleWorkspaceNotification = (message) => {
    if (typeof message.method === 'string' && message.method.startsWith('Event.Media')) {
      window.dispatchEvent(new CustomEvent('axctl:media-event', { detail: message }));
      return;
    }
    if (typeof message.method === 'string' && message.method.startsWith('Event.Tray')) {
      window.dispatchEvent(new CustomEvent('axctl:tray-event', { detail: message }));
      return;
    }
    if (Array.isArray(message.state?.workspaces)) {
      window.dispatchEvent(
        new CustomEvent('axctl:state', {
          detail: { workspaces: message.state.workspaces, windows: message.state.windows || [] },
        }),
      );
      if (compactPill) {
        renderCompactWorkspaces(message.state.workspaces);
        if (Array.isArray(message.state?.windows)) updateCompactFocusedWindowIcon(message.state.windows);
      }
    } else if (typeof message.method === 'string' && message.method.startsWith('Event.') && compactPill) {
      refreshCompactWorkspaces();
    }
  };
  const connectWorkspaceSocket = async () => {
    if (workspaceSocketId !== null) return workspaceSocketId;
    if (workspaceConnectPromise) return workspaceConnectPromise;
    workspaceConnectPromise = (async () => {
      workspaceSocketId = await openAxctlSocket();
      await window.axtml.call(
        'socketSend',
        workspaceSocketId,
        `${JSON.stringify({ id: 'workspace-subscribe', method: 'System.Subscribe', params: {} })}\n`,
      );
      return workspaceSocketId;
    })();
    try {
      return await workspaceConnectPromise;
    } catch (error) {
      workspaceSocketId = null;
      throw error;
    } finally {
      workspaceConnectPromise = null;
    }
  };
  subscribeWorkspaces = () => {
    connectWorkspaceSocket().catch(() => {
      clearTimeout(workspaceRetryTimer);
      workspaceRetryTimer = setTimeout(() => subscribeWorkspaces(), 3000);
    });
  };
  subscribeWorkspaces();

  const syncTriggers = () => {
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
    if (wheelScrollFrame) cancelAnimationFrame(wheelScrollFrame);
    wheelScrollFrame = 0;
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
    cancelAnimationFrame(wheelScrollFrame);
    wheelScrollFrame = 0;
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
    let fadeTop = Math.min(24, Math.max(0, appList.scrollTop));
    let fadeBottom = Math.min(24, Math.max(0, maxScroll - appList.scrollTop));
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
    if (surface?.classList.contains('is-visible')) {
      if (atBottomEdge(surface) || atBottomEdge(selectedApp)) fadeBottom = 0;
      if (atTopEdge(surface) || atTopEdge(selectedApp)) fadeTop = 0;
    }
    appList.style.setProperty('--fade-top', `${fadeTop}px`);
    appList.style.setProperty('--fade-bottom', `${fadeBottom}px`);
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

  window.loadAppIcon = loadAppIcon;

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
        if (reducedMotion.matches) {
          appList.scrollTop = target;
        } else if (!wheelScrollFrame) {
          let last = performance.now();
          const step = (now) => {
            wheelScrollFrame = 0;
            const dt = Math.min(100, now - last);
            last = now;
            const currentTarget = wheelScrollTarget;
            if (currentTarget === null) return;
            const currentTop = appList.scrollTop;
            const diff = currentTarget - currentTop;
            if (Math.abs(diff) <= 2) {
              appList.scrollTop = currentTarget;
              wheelScrollTarget = null;
              return;
            }
            appList.scrollTop = currentTop + diff * (1 - Math.exp(-dt / 60));
            if (Math.abs(diff) <= 6 && appList.scrollTop === currentTop) {
              appList.scrollTop = currentTarget;
              wheelScrollTarget = null;
              return;
            }
            wheelScrollFrame = requestAnimationFrame(step);
          };
          wheelScrollFrame = requestAnimationFrame(step);
        }
        clearTimeout(wheelScrollTimer);
        wheelScrollTimer = setTimeout(() => {
          if (!wheelScrollFrame) wheelScrollTarget = null;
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

  const resetCalendar = () => document.dispatchEvent(new CustomEvent('ambxst:dashboard-leave'));
  const openDashboard = () => document.dispatchEvent(new CustomEvent('ambxst:dashboard-open'));

  const resetAfterPanelHidden = (panel) => {
    waitForTransitions(panel).then(() => {
      requestAnimationFrame(() => {
        if (panel.hidden) resetCalendar();
      });
    });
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
        resetCalendar();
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
    if (view === 'dashboard') openDashboard();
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
    if (view !== 'dashboard') {
      const dashboardPanel = panels.find((panel) => panel.dataset.notchPanel === 'dashboard');
      if (dashboardPanel) resetAfterPanelHidden(dashboardPanel);
    }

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
    if (outgoing) resetAfterPanelHidden(outgoing);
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
      moveAppSelection(event.key === 'ArrowDown' ? 1 : -1);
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
