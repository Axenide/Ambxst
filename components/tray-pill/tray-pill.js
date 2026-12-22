(() => {
  const pill = document.querySelector('[data-tray-pill]');
  if (!pill) return;
  const itemsEl = pill.querySelector('[data-tray-items]');
  const dismissEl = document.querySelector('[data-tray-dismiss]');
  let armedByTray = false;
  const armTrayKeyboard = () => {
    if (armedByTray || document.querySelector('[data-notch]')?.classList.contains('is-expanded')) return;
    armedByTray = true;
    window.axtml?.call('armKeyboard', { band: 2 })?.catch?.(() => {});
  };
  const releaseTrayKeyboard = () => {
    if (!armedByTray) return;
    armedByTray = false;
    window.axtml?.call('releaseKeyboard')?.catch?.(() => {});
  };
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const toggleButton = pill.querySelector('[data-tray-toggle]');
  const HIDDEN_STORAGE_KEY = 'ambxst:tray-hidden';
  const HIDDEN_FADE_LIMIT = 24;
  const HIDDEN_DRAG_THRESHOLD = 5;
  const iconPathCache = new Map();
  let currentItems = [];
  let renderedSignature = '';
  let renderedVisibleSignature = '';
  let renderedHiddenIds = [];
  let hiddenIds = loadHiddenIds();
  let hiddenPopupEl = null;
  let hiddenScrollEl = null;
  let hiddenGridEl = null;
  let hiddenPopupOpen = false;
  let hiddenPopupToken = 0;
  let hiddenPopupOpenTimer = 0;
  let hiddenPopupCloseTimer = 0;
  let drag = null;
  let suppressClick = false;
  let openMenuEl = null;
  let openMenuTrayId = null;
  let refreshPromise = null;

  function loadHiddenIds() {
    try {
      const parsed = JSON.parse(localStorage.getItem(HIDDEN_STORAGE_KEY) || '[]');
      return new Set(Array.isArray(parsed) ? parsed.filter((id) => typeof id === 'string' && id) : []);
    } catch {
      return new Set();
    }
  }

  function saveHiddenIds() {
    try {
      localStorage.setItem(HIDDEN_STORAGE_KEY, JSON.stringify([...hiddenIds]));
    } catch {}
  }

  const itemLabel = (item) => item.toolTipTitle || item.title || 'Tray item';
  const itemSignature = (item) => [item.id, item.iconPath || '', item.iconName || '', item.title || '', item.toolTipTitle || '', item.status || ''];
  const pointInRect = (rect, x, y) => x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom;

  const mediaRequest = async (method, params = {}) => {
    if (!window.axctlRequest) throw new Error('axctl unavailable');
    return window.axctlRequest(method, params);
  };

  async function resolveIconPath(name) {
    if (iconPathCache.has(name)) return iconPathCache.get(name);
    let path = '';
    try {
      const resolved = await mediaRequest('Icon.ResolveMany', { names: [name], size: 48, scale: 1 });
      path = resolved?.[name] || '';
    } catch {}
    iconPathCache.set(name, path);
    return path;
  }

  function setFallback(button, item) {
    const label = item.toolTipTitle || item.title || item.service || '?';
    const initial = [...label].find((character) => /[a-z0-9]/i.test(character))?.toUpperCase() || '?';
    const span = document.createElement('span');
    span.className = 'tray-fallback';
    span.setAttribute('aria-hidden', 'true');
    span.textContent = initial;
    button.replaceChildren(span);
  }

  async function attachIcon(button, item, token) {
    let path = item.iconPath || '';
    if (!path && item.iconName) path = await resolveIconPath(item.iconName);
    if (token !== button._iconToken) return;
    if (!path) {
      setFallback(button, item);
      return;
    }
    const img = document.createElement('img');
    img.className = 'tray-icon';
    img.dataset.iconPath = path;
    img.alt = '';
    button.append(img);
    if (window.loadAppIcon) window.loadAppIcon(img);
    else {
      img.addEventListener('load', () => img.classList.add('is-loaded'));
      img.addEventListener('error', () => setFallback(button, item));
      img.src = `file://${path}`;
    }
  }

  function morphPanelIn(panel, fromRect, fromPanel = null) {
    const scroller = panel.querySelector('.tray-submenu-scroll');
    clearTimeout(panel._resizeTimer);
    cancelAnimationFrame(panel._morphFrame);
    panel._morphFrame = 0;
    const snapshots = [];
    const cloneSnapshot = (source) => {
      const currentOpacity = getComputedStyle(source).opacity;
      if (Number(currentOpacity) <= 0.02) return;
      const copy = source.cloneNode(true);
      copy.className = 'tray-submenu-scroll tray-morph-snapshot';
      copy.removeAttribute('id');
      copy.setAttribute('aria-hidden', 'true');
      copy.inert = true;
      copy._scrollTop = source.scrollTop;
      copy.style.opacity = currentOpacity;
      copy.style.transition = 'none';
      copy.style.width = `${source.getBoundingClientRect().width}px`;
      copy.querySelectorAll('.tray-submenu, .tray-morph-snapshot').forEach((nested) => nested.remove());
      snapshots.push(copy);
    };
    if (fromPanel) {
      const source = fromPanel.querySelector(':scope > .tray-submenu-scroll');
      if (source) cloneSnapshot(source);
      fromPanel.querySelectorAll(':scope > .tray-morph-snapshot').forEach(cloneSnapshot);
    }
    panel.parentElement?.parentElement?.parentElement?.querySelectorAll(':scope > .tray-menu-section > .tray-menu-item-wrap > .tray-submenu').forEach((candidate) => {
      clearTimeout(candidate._resizeTimer);
      cancelAnimationFrame(candidate._morphFrame);
      candidate._morphFrame = 0;
      candidate.classList.remove('is-resizing');
      candidate.style.cssText = '';
      candidate.querySelectorAll(':scope > .tray-morph-snapshot').forEach((existing) => existing.remove());
      const candidateScroller = candidate.querySelector(':scope > .tray-submenu-scroll');
      candidateScroller?.style.removeProperty('opacity');
      candidateScroller?.style.removeProperty('transition');
      if (candidate !== panel) candidate.parentElement?.classList.remove('is-open');
    });
    if (reduceMotion.matches) {
      snapshots.forEach((copy) => copy.remove());
      return;
    }
    const wrap = panel.parentElement;
    snapshots.forEach((copy) => {
      panel.append(copy);
      copy.scrollTop = copy._scrollTop;
      copy.style.left = '6px';
      copy.style.top = '6px';
    });
    fitSubmenuHeight(scroller);
    const natural = panel.getBoundingClientRect();
    if (!natural.width) return;
    const wrapRect = wrap.getBoundingClientRect();
    panel.style.width = `${fromRect.width}px`;
    panel.style.height = `${fromRect.height}px`;
    panel.style.top = `${fromRect.top - wrapRect.top}px`;
    panel.style.overflow = 'hidden';
    if (scroller) {
      scroller.style.transition = 'none';
      scroller.style.opacity = '0';
    }
    void panel.offsetWidth;
    snapshots.forEach((copy) => {
      copy.style.transition = 'opacity 180ms ease';
    });
    if (scroller) scroller.style.transition = 'opacity 180ms ease';
    void panel.offsetWidth;
    panel.classList.add('is-resizing');
    panel._morphFrame = requestAnimationFrame(() => {
      panel._morphFrame = 0;
      panel.style.width = `${natural.width}px`;
      panel.style.height = `${natural.height}px`;
      panel.style.top = '-6px';
      if (scroller) scroller.style.opacity = '1';
      snapshots.forEach((copy) => {
        copy.style.opacity = '0';
      });
    });
    panel._resizeTimer = setTimeout(() => {
      panel.classList.remove('is-resizing');
      panel.style.width = '';
      panel.style.height = '';
      panel.style.top = '';
      panel.style.overflow = '';
      if (scroller) {
        scroller.style.opacity = '';
        scroller.style.transition = '';
      }
      snapshots.forEach((copy) => copy.remove());
    }, 220);
  }

  function closeSubmenusExcept(keepWrap) {
    if (!openMenuEl) return;
    openMenuEl.querySelectorAll('.tray-menu-item-wrap.is-open').forEach((wrap) => {
      if (wrap !== keepWrap && !wrap.contains(keepWrap)) closeSubmenu(wrap, false);
    });
  }

  function closeSubmenu(wrap, animate = true) {
    const submenu = wrap.querySelector(':scope > .tray-submenu');
    if (!submenu || !wrap.classList.contains('is-open')) return;
    clearTimeout(submenu._lifecycleTimer);
    cancelAnimationFrame(submenu._motionFrame);
    submenu._motionFrame = 0;
    if (!animate || reduceMotion.matches) {
      clearTimeout(submenu._resizeTimer);
      cancelAnimationFrame(submenu._morphFrame);
      submenu._morphFrame = 0;
      wrap.classList.remove('is-open');
      submenu.classList.remove('is-opening', 'is-visible', 'is-closing');
      submenu.classList.remove('is-resizing');
      submenu.style.width = '';
      submenu.style.height = '';
      submenu.style.top = '';
      submenu.style.overflow = '';
      submenu.querySelector('.tray-morph-snapshot')?.remove();
      submenu.querySelector(':scope > .tray-submenu-scroll')?.style.removeProperty('opacity');
      submenu.inert = false;
      submenu.removeAttribute('aria-hidden');
      return;
    }
    submenu.querySelectorAll('.tray-menu-item-wrap.is-open').forEach((nestedWrap) => closeSubmenu(nestedWrap, false));
    clearTimeout(submenu._resizeTimer);
    cancelAnimationFrame(submenu._morphFrame);
    submenu._morphFrame = 0;
    submenu.inert = true;
    submenu.setAttribute('aria-hidden', 'true');
    submenu.classList.remove('is-opening', 'is-visible', 'is-resizing');
    submenu.style.width = '';
    submenu.style.height = '';
    submenu.style.top = '';
    submenu.style.overflow = '';
    submenu.querySelector('.tray-morph-snapshot')?.remove();
    submenu.querySelector(':scope > .tray-submenu-scroll')?.style.removeProperty('opacity');
    submenu.classList.add('is-closing');
    submenu._lifecycleTimer = setTimeout(() => {
      wrap.classList.remove('is-open');
      submenu.classList.remove('is-closing');
      submenu.inert = false;
      submenu.removeAttribute('aria-hidden');
    }, 130);
  }

  function openSubmenuMotion(wrap, submenu) {
    clearTimeout(submenu._lifecycleTimer);
    cancelAnimationFrame(submenu._motionFrame);
    submenu._motionFrame = 0;
    clearTimeout(submenu._resizeTimer);
    cancelAnimationFrame(submenu._morphFrame);
    submenu._morphFrame = 0;
    submenu.classList.remove('is-closing', 'is-visible');
    submenu.classList.remove('is-resizing');
    submenu.style.width = '';
    submenu.style.height = '';
    submenu.style.top = '';
    submenu.style.overflow = '';
    submenu.querySelector('.tray-morph-snapshot')?.remove();
    submenu.inert = false;
    submenu.removeAttribute('aria-hidden');
    wrap.classList.add('is-open');
    if (reduceMotion.matches) {
      submenu.classList.remove('is-opening');
      return;
    }
    submenu.classList.add('is-opening');
    void submenu.offsetWidth;
    submenu._motionFrame = requestAnimationFrame(() => {
      submenu._motionFrame = 0;
      submenu.classList.add('is-visible');
    });
    submenu._lifecycleTimer = setTimeout(() => {
      submenu.classList.remove('is-opening', 'is-visible');
    }, 140);
  }

  function fitSubmenuHeight(scroller) {
    const slots = scroller._slots || [];
    if (!slots.length) return;
    const maxPx = Math.max(32, Math.floor((window.innerHeight * 0.7 - 12) / 32) * 32);
    let total = 0;
    const boundaries = [0];
    for (const slot of slots) {
      total += slot.height;
      if (slot.type === 'item') boundaries.push(total);
    }
    const fit = total <= maxPx ? total : Math.max(32, ...boundaries.filter((boundary) => boundary <= maxPx));
    scroller.style.maxHeight = `${fit}px`;
  }

  function updateMenuMask(menuEl) {
    if (!menuEl.clientHeight) return;
    const maxScroll = Math.max(0, menuEl.scrollHeight - menuEl.clientHeight);
    menuEl.style.setProperty('--fade-top', `${Math.min(24, Math.max(0, menuEl.scrollTop))}px`);
    menuEl.style.setProperty('--fade-bottom', `${Math.min(24, Math.max(0, maxScroll - menuEl.scrollTop))}px`);
  }

  function buildMenuItems(parent, items, trayId) {
    let section = null;
    const ensureSection = () => {
      if (!section) {
        section = document.createElement('div');
        section.className = 'tray-menu-section';
        parent.append(section);
      }
      return section;
    };
    for (const item of items) {
      if (item.type === 'separator') {
        section = null;
        if (parent._slots) parent._slots.push({ type: 'separator', height: 9 });
        const separator = document.createElement('div');
        separator.className = 'tray-menu-separator';
        separator.setAttribute('aria-hidden', 'true');
        parent.append(separator);
        continue;
      }
      if (parent._slots) parent._slots.push({ type: 'item', height: 32 });
      const wrap = document.createElement('div');
      wrap.className = 'tray-menu-item-wrap';
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'tray-menu-item';
      button.dataset.highlightTarget = '';
      button.disabled = !item.enabled;
      if (item.toggleType) {
        const check = document.createElement('span');
        check.className = 'tray-menu-check';
        check.setAttribute('aria-hidden', 'true');
        check.textContent = item.toggleState === 1 ? '✓' : item.toggleState === 2 ? '–' : '';
        button.append(check);
      }
      if (item.iconData) {
        const img = document.createElement('img');
        img.className = 'tray-menu-icon';
        img.src = item.iconData;
        img.alt = '';
        button.append(img);
      } else if (item.iconName) {
        const name = item.iconName;
        resolveIconPath(name).then((path) => {
          if (!path || !button.isConnected) return;
          const img = document.createElement('img');
          img.className = 'tray-menu-icon';
          img.dataset.iconPath = path;
          img.alt = '';
          if (window.loadAppIcon) window.loadAppIcon(img);
          else img.src = `file://${path}`;
          button.prepend(img);
        });
      }
      const label = document.createElement('span');
      label.className = 'tray-menu-label';
      label.textContent = item.label || '';
      button.append(label);
      const hasChildren = Array.isArray(item.children) && item.children.length > 0;
      let submenu = null;
      if (hasChildren) {
        const chevron = document.createElement('span');
        chevron.className = 'tray-menu-chevron';
        chevron.setAttribute('aria-hidden', 'true');
        chevron.textContent = '›';
        button.append(chevron);
        const openSubmenu = () => {
          const contentContainer = wrap.parentElement?.parentElement;
          if (wrap.classList.contains('is-open') && !submenu.classList.contains('is-closing')) return;
          const fromWrap = [...(openMenuEl?.querySelectorAll('.tray-menu-item-wrap.is-open') || [])].find((openWrap) =>
            openWrap !== wrap
            && !openWrap.querySelector(':scope > .tray-submenu')?.classList.contains('is-closing')
            && openWrap.parentElement?.parentElement === contentContainer
            && !wrap.contains(openWrap)
            && !openWrap.contains(wrap),
          );
          const fromPanel = fromWrap?.querySelector(':scope > .tray-submenu') || null;
          const fromRect = fromPanel && fromPanel !== submenu ? fromPanel.getBoundingClientRect() : null;
          if (fromPanel) {
            openMenuEl?.querySelectorAll('.tray-menu-item-wrap.is-open').forEach((openWrap) => {
              if (openWrap === fromPanel.parentElement) return;
              if (!wrap.contains(openWrap) && !openWrap.contains(wrap)) closeSubmenu(openWrap, false);
            });
          } else {
            closeSubmenusExcept(wrap);
          }
          if (fromRect) {
            submenu.classList.remove('is-opening', 'is-visible', 'is-closing');
            clearTimeout(submenu._lifecycleTimer);
            cancelAnimationFrame(submenu._motionFrame);
            submenu._motionFrame = 0;
            submenu.inert = false;
            submenu.removeAttribute('aria-hidden');
            wrap.classList.add('is-open');
          } else openSubmenuMotion(wrap, submenu);
          fitSubmenuHeight(scroller);
          updateMenuMask(scroller);
          if (fromRect) morphPanelIn(submenu, fromRect, fromPanel);
        };
        button.addEventListener('pointerenter', openSubmenu);
        button.addEventListener('focus', openSubmenu);
        submenu = document.createElement('div');
        submenu.className = 'tray-menu tray-submenu';
        submenu.dataset.highlightGroup = '';
        submenu.dataset.highlightStickyHover = '';
        const scroller = document.createElement('div');
        scroller.className = 'tray-submenu-scroll';
        scroller._slots = [];
        scroller.addEventListener('scroll', () => updateMenuMask(scroller), { passive: true });
        let wheelTarget = null;
        let wheelTimer = 0;
        let wheelFrame = 0;
        scroller.addEventListener(
          'wheel',
          (event) => {
            const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
            if (!delta) return;
            const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
            if (maxScroll <= 0) return;
            event.preventDefault();
            event.stopPropagation();
            const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? scroller.clientHeight : 1;
            const capped = Math.max(-32, Math.min(32, delta * unit));
            const base = wheelTarget ?? scroller.scrollTop;
            const starts = [];
            let offset = 0;
            for (const slot of scroller._slots || []) {
              if (slot.type === 'item') starts.push(offset);
              offset += slot.height;
            }
            if (!starts.length) return;
            let target;
            if (capped > 0) {
              const next = starts.find((start) => start > base + 1);
              target = next ?? starts[starts.length - 1];
            } else {
              target = 0;
              for (let index = starts.length - 1; index >= 0; index -= 1) {
                if (starts[index] < base - 1) {
                  target = starts[index];
                  break;
                }
              }
            }
            wheelTarget = Math.max(0, Math.min(maxScroll, target));
            if (reduceMotion.matches) {
              scroller.scrollTop = wheelTarget;
            } else if (!wheelFrame) {
              let last = performance.now();
              const step = (now) => {
                wheelFrame = 0;
                const dt = Math.min(100, now - last);
                last = now;
                const currentTarget = wheelTarget;
                if (currentTarget === null) return;
                const currentTop = scroller.scrollTop;
                const diff = currentTarget - currentTop;
                if (Math.abs(diff) <= 2) {
                  scroller.scrollTop = currentTarget;
                  wheelTarget = null;
                  return;
                }
                scroller.scrollTop = currentTop + diff * (1 - Math.exp(-dt / 60));
                if (Math.abs(diff) <= 6 && scroller.scrollTop === currentTop) {
                  scroller.scrollTop = currentTarget;
                  wheelTarget = null;
                  return;
                }
                wheelFrame = requestAnimationFrame(step);
              };
              wheelFrame = requestAnimationFrame(step);
            }
            clearTimeout(wheelTimer);
            wheelTimer = setTimeout(() => {
              if (!wheelFrame) wheelTarget = null;
            }, 250);
          },
          { passive: false },
        );
        submenu.append(scroller);
        buildMenuItems(scroller, item.children, trayId);
        wrap.append(submenu);
      } else {
        button.addEventListener('pointerenter', () => {
          openMenuEl?.querySelectorAll('.tray-menu-item-wrap.is-open').forEach((openWrap) => {
            if (!openWrap.contains(button)) closeSubmenu(openWrap);
          });
        });
      }
      button.addEventListener('click', async () => {
        if (hasChildren) {
          closeSubmenusExcept(wrap);
          if (wrap.classList.contains('is-open') && !submenu.classList.contains('is-closing')) {
            closeSubmenu(wrap);
          } else {
            openSubmenuMotion(wrap, submenu);
          }
          return;
        }
        try {
          await mediaRequest('Tray.MenuEvent', { id: trayId, menuId: item.id, event: 'clicked' });
        } catch {}
        closeMenu();
      });
      wrap.append(button);
      ensureSection().append(wrap);
    }
  }

  let menuSwitchToken = 0;
  function closeMenu() {
    closeMenuVisual(false);
  }
  function closeMenuVisual(immediate) {
    menuSwitchToken += 1;
    if (!hiddenPopupOpen) releaseTrayKeyboard();
    if (immediate) document.querySelectorAll('.tray-menu:not(.tray-submenu).is-closing').forEach((menu) => {
      clearTimeout(menu._lifecycleTimer);
      menu.remove();
    });
    const closingMenu = openMenuEl;
    openMenuEl = null;
    openMenuTrayId = null;
    syncHiddenMenuHighlight();
    document.removeEventListener('pointerdown', onMenuOutsidePointerDown, true);
    document.removeEventListener('keydown', onMenuKeyDown, true);
    syncDismissLayer();
    if (closingMenu) {
      if (immediate || reduceMotion.matches) closingMenu.remove();
      else {
        const closeRect = closingMenu.getBoundingClientRect();
        clearTimeout(closingMenu._resizeTimer);
        cancelAnimationFrame(closingMenu._morphFrame);
        closingMenu._morphFrame = 0;
        closingMenu.classList.remove('is-opening', 'is-visible', 'is-resizing');
        closingMenu.style.width = `${closeRect.width}px`;
        closingMenu.style.height = `${closeRect.height}px`;
        closingMenu.style.right = `${window.innerWidth - closeRect.right}px`;
        closingMenu.style.top = `${closeRect.top}px`;
        closingMenu.style.overflow = '';
        const incomingLayer = closingMenu.querySelector(':scope > .tray-menu-layer');
        if (incomingLayer) {
          [...closingMenu.children].filter((child) => child !== incomingLayer && !child.hasAttribute('data-highlight-surface')).forEach((child) => child.remove());
          [...incomingLayer.childNodes].forEach((node) => closingMenu.append(node));
          incomingLayer.remove();
        }
        closingMenu.querySelectorAll('.tray-morph-snapshot').forEach((snapshot) => snapshot.remove());
        [...closingMenu.children].forEach((child) => child.style.removeProperty('opacity'));
        closingMenu.querySelectorAll('.tray-submenu').forEach((submenu) => {
          clearTimeout(submenu._lifecycleTimer);
          clearTimeout(submenu._resizeTimer);
          cancelAnimationFrame(submenu._motionFrame);
          cancelAnimationFrame(submenu._morphFrame);
          submenu._motionFrame = 0;
          submenu._morphFrame = 0;
          submenu.classList.remove('is-opening', 'is-visible', 'is-closing', 'is-resizing');
          submenu.parentElement?.classList.remove('is-open');
        });
        closingMenu.setAttribute('aria-hidden', 'true');
        closingMenu.inert = true;
        void closingMenu.offsetWidth;
        closingMenu.classList.add('is-closing');
        closingMenu._lifecycleTimer = setTimeout(() => closingMenu.remove(), 150);
      }
    }
  }
  function onMenuOutsidePointerDown(event) {
    if (event.button === 2 && event.target.closest('[data-tray-hidden-item]')) return;
    if (openMenuEl && !openMenuEl.contains(event.target) && !pill.contains(event.target)) closeMenu();
  }
  function onMenuKeyDown(event) {
    if (event.key === 'Escape') closeMenu();
  }

  function menuPosition(rect) {
    return {
      right: Math.max(4, window.innerWidth - rect.right),
      top: pill.getBoundingClientRect().bottom + 4,
    };
  }

  function popupMenuPosition(rect, width, height) {
    const popup = hiddenPopupEl.getBoundingClientRect();
    const right = Math.max(4, window.innerWidth - rect.right);
    if (popup.left < width + 8) return { right, top: popup.bottom + 4 };
    return {
      right: window.innerWidth - popup.left + 4,
      top: Math.max(4, Math.min(Math.max(rect.top, popup.top), window.innerHeight - height - 4)),
    };
  }

  function placeMenu(menu, { right, top }) {
    menu.style.right = `${right}px`;
    menu.style.top = `${top}px`;
  }

  function morphMenu(items, item, rect, besidePopup) {
    const menu = openMenuEl;
    clearTimeout(menu._resizeTimer);
    clearTimeout(menu._lifecycleTimer);
    cancelAnimationFrame(menu._morphFrame);
    menu._morphFrame = 0;
    menu.classList.remove('is-opening', 'is-visible', 'is-closing');
    const oldRect = menu.getBoundingClientRect();
    const oldRight = window.innerWidth - oldRect.right;
    const oldContent = [...menu.children].filter((child) => !child.hasAttribute('data-highlight-surface'));
    if (reduceMotion.matches) {
      oldContent.forEach((element) => element.remove());
      buildMenuItems(menu, items, item.id);
      menu.style.width = '';
      menu.style.height = '';
      menu.style.overflow = '';
      placeMenu(menu, besidePopup ? popupMenuPosition(rect, menu.offsetWidth, menu.offsetHeight) : menuPosition(rect));
      return;
    }
    oldContent.forEach((element) => {
      element.setAttribute('aria-hidden', 'true');
      element.inert = true;
    });
    const layer = document.createElement('div');
    layer.className = 'tray-menu-layer';
    buildMenuItems(layer, items, item.id);
    menu.append(layer);
    layer.style.left = '6px';
    layer.style.top = '6px';
    layer.style.right = 'auto';
    layer.style.bottom = 'auto';
    layer.style.width = 'max-content';
    const layerRect = layer.getBoundingClientRect();
    const newWidth = layerRect.width;
    const newHeight = layerRect.height;
    let position = menuPosition(rect);
    if (besidePopup) {
      const style = getComputedStyle(menu);
      const width = Math.max(parseFloat(style.minWidth), Math.min(parseFloat(style.maxWidth), newWidth));
      position = popupMenuPosition(rect, width, newHeight);
    }
    layer.style.inset = '0';
    layer.style.width = '';
    layer.style.transition = 'none';
    layer.style.opacity = '0';
    layer.setAttribute('aria-hidden', 'true');
    layer.inert = true;
    menu.style.width = `${oldRect.width}px`;
    menu.style.height = `${oldRect.height}px`;
    menu.style.right = `${oldRight}px`;
    menu.style.top = `${oldRect.top}px`;
    menu.style.overflow = 'hidden';
    void menu.offsetWidth;
    layer.style.transition = '';
    menu.classList.add('is-resizing');
    menu._morphFrame = requestAnimationFrame(() => {
      menu._morphFrame = 0;
      menu.style.width = `${newWidth}px`;
      menu.style.height = `${newHeight}px`;
      placeMenu(menu, position);
      layer.style.opacity = '1';
      layer.removeAttribute('aria-hidden');
      layer.inert = false;
      oldContent.forEach((element) => {
        element.style.opacity = '0';
      });
    });
    clearTimeout(menu._resizeTimer);
    menu._resizeTimer = setTimeout(() => {
      oldContent.forEach((element) => element.remove());
      [...layer.childNodes].forEach((node) => menu.append(node));
      layer.remove();
      menu.classList.remove('is-resizing');
      menu.style.width = '';
      menu.style.height = '';
      menu.style.overflow = '';
    }, 220);
  }

  async function openMenu(item, button, switching = false, anchorRect = null) {
    const switchingFromPopup = !anchorRect && hiddenPopupOpen;
    if (switchingFromPopup) closeHiddenPopup(true, switching);
    if (!switching) closeMenuVisual(true);
    const token = ++menuSwitchToken;
    let data = null;
    try {
      data = await mediaRequest('Tray.Menu', { id: item.id });
    } catch {}
    if (token !== menuSwitchToken || (anchorRect && !hiddenPopupOpen)) return;
    const rect = anchorRect || button.getBoundingClientRect();
    if (!data?.items?.length) {
      if (switching) {
        closeMenu();
        if (!anchorRect && !switchingFromPopup) return;
      }
      try {
        await mediaRequest('Tray.ContextMenu', {
          id: item.id,
          x: Math.round(rect.left + rect.width / 2),
          y: Math.round(rect.top + rect.height / 2),
        });
      } catch {}
      return;
    }
    if (switching && openMenuEl) {
      morphMenu(data.items, item, rect, Boolean(anchorRect));
      openMenuTrayId = item.id;
      syncHiddenMenuHighlight();
      return;
    }
    const menu = document.createElement('div');
    menu.className = 'tray-menu ax-top';
    menu.dataset.highlightGroup = '';
    menu.dataset.highlightStickyHover = '';
    menu.setAttribute('role', 'menu');
    buildMenuItems(menu, data.items, item.id);
    if (!reduceMotion.matches) menu.classList.add('is-opening');
    document.body.append(menu);
    placeMenu(menu, anchorRect ? popupMenuPosition(rect, menu.offsetWidth, menu.offsetHeight) : menuPosition(rect));
    if (!reduceMotion.matches) {
      void menu.offsetWidth;
      requestAnimationFrame(() => menu.classList.add('is-visible'));
      menu._lifecycleTimer = setTimeout(() => menu.classList.remove('is-opening', 'is-visible'), 160);
    }
    openMenuEl = menu;
    openMenuTrayId = item.id;
    syncHiddenMenuHighlight();
    syncDismissLayer();
    armTrayKeyboard();
    document.addEventListener('pointerdown', onMenuOutsidePointerDown, true);
    document.addEventListener('keydown', onMenuKeyDown, true);
    menu.querySelector('.tray-menu-item:not(:disabled)')?.focus({ preventScroll: true });
  }

  function syncDismissLayer() {
    if (dismissEl) dismissEl.hidden = !(openMenuEl || hiddenPopupOpen);
  }

  function syncHiddenMenuHighlight() {
    hiddenGridEl?.querySelectorAll('[data-tray-hidden-item]').forEach((button) => {
      button.classList.toggle('is-context-open', button.dataset.trayId === openMenuTrayId);
    });
  }

  function renderItems(items) {
    const signature = JSON.stringify(items.map(itemSignature));
    if (signature === renderedSignature) return;
    renderedSignature = signature;
    currentItems = items;
    if (openMenuTrayId && !items.some((item) => item.id === openMenuTrayId)) closeMenu();
    renderTray();
  }

  function renderVisibleItems(items) {
    const signature = JSON.stringify(items.map(itemSignature));
    if (signature === renderedVisibleSignature) return;
    renderedVisibleSignature = signature;
    itemsEl.replaceChildren();
    for (const item of items) {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'toolbar-button tray-button';
      button.dataset.trayId = item.id;
      const label = itemLabel(item);
      button.setAttribute('aria-label', label);
      button.title = item.toolTipTitle || item.title || '';
      button._iconToken = 1;
      button.addEventListener('click', async () => {
        const rect = button.getBoundingClientRect();
        try {
          await mediaRequest('Tray.Activate', {
            id: item.id,
            x: Math.round(rect.left + rect.width / 2),
            y: Math.round(rect.top + rect.height / 2),
          });
        } catch {}
        closeHiddenPopup();
      });
      button.addEventListener('auxclick', async (event) => {
        if (event.button !== 1) return;
        const rect = button.getBoundingClientRect();
        try {
          await mediaRequest('Tray.SecondaryActivate', {
            id: item.id,
            x: Math.round(rect.left + rect.width / 2),
            y: Math.round(rect.top + rect.height / 2),
          });
        } catch {}
        closeHiddenPopup();
      });
      itemsEl.append(button);
      attachIcon(button, item, 1);
    }
  }

  function renderTray(newHiddenId = null) {
    if (!currentItems.length) {
      cancelDrag();
      closeHiddenPopup(true);
    }
    pill.hidden = currentItems.length === 0;
    renderVisibleItems(currentItems.filter((item) => !hiddenIds.has(item.id)));
    if (hiddenPopupOpen) {
      renderHiddenPopup(newHiddenId);
      positionHiddenPopup();
      updateHiddenPopupMask();
    }
  }

  function ensureHiddenPopup() {
    if (hiddenPopupEl) return;
    hiddenPopupEl = document.createElement('div');
    hiddenPopupEl.className = 'tray-hidden-popup ax-top';
    hiddenPopupEl.id = 'tray-hidden-popup';
    hiddenPopupEl.dataset.trayHiddenPopup = '';
    hiddenPopupEl.setAttribute('role', 'group');
    hiddenPopupEl.setAttribute('aria-label', 'Hidden tray icons');
    hiddenPopupEl.tabIndex = -1;
    hiddenPopupEl.hidden = true;
    hiddenScrollEl = document.createElement('div');
    hiddenScrollEl.className = 'tray-hidden-scroll';
    hiddenScrollEl.dataset.trayHiddenScroll = '';
    hiddenScrollEl.addEventListener('scroll', updateHiddenPopupMask, { passive: true });
    hiddenGridEl = document.createElement('div');
    hiddenGridEl.className = 'tray-hidden-grid';
    hiddenGridEl.dataset.trayHiddenGrid = '';
    hiddenGridEl.addEventListener('contextmenu', onHiddenItemContextMenu);
    hiddenScrollEl.append(hiddenGridEl);
    hiddenPopupEl.append(hiddenScrollEl);
    hiddenPopupEl.addEventListener('pointerdown', onDragPointerDown);
    document.body.append(hiddenPopupEl);
  }

  function positionHiddenPopup() {
    if (!hiddenPopupEl || hiddenPopupEl.hidden) return;
    const rect = pill.getBoundingClientRect();
    const top = rect.bottom + 4;
    const anchor = toggleButton || pill;
    const anchorRect = anchor.getBoundingClientRect();
    hiddenPopupEl.style.top = `${top}px`;
    hiddenPopupEl.style.right = '';
    const width = hiddenPopupEl.getBoundingClientRect().width;
    const center = anchorRect.left + anchorRect.width / 2;
    const left = Math.max(4, Math.min(window.innerWidth - width - 4, center - width / 2));
    hiddenPopupEl.style.left = `${Math.round(left)}px`;
    hiddenPopupEl.style.setProperty('--tray-hidden-max-height', `${Math.max(36, Math.floor(window.innerHeight - top - 8 - 12))}px`);
  }

  function updateHiddenPopupMask() {
    if (!hiddenScrollEl) return;
    const maxScroll = Math.max(0, hiddenScrollEl.scrollHeight - hiddenScrollEl.clientHeight);
    hiddenScrollEl.style.setProperty('--fade-top', `${Math.min(HIDDEN_FADE_LIMIT, Math.max(0, hiddenScrollEl.scrollTop))}px`);
    hiddenScrollEl.style.setProperty('--fade-bottom', `${Math.min(HIDDEN_FADE_LIMIT, Math.max(0, maxScroll - hiddenScrollEl.scrollTop))}px`);
  }

  function hiddenColumnCount(count) {
    if (!count) return 3;
    if (count > 16) return 5;
    if (count > 9) return 4;
    return Math.min(3, count);
  }

  function hideTrayItem(id) {
    if (hiddenIds.has(id) || !currentItems.some((item) => item.id === id)) return;
    hiddenIds.add(id);
    saveHiddenIds();
    renderTray(id);
  }

  function showTrayItem(id) {
    if (!hiddenIds.has(id)) return;
    hiddenIds.delete(id);
    saveHiddenIds();
    renderTray();
  }

  function showTrayItemFromDrop(id) {
    if (!hiddenIds.has(id)) return;
    closeHiddenPopup();
    hiddenIds.delete(id);
    saveHiddenIds();
    renderTray();
  }

  function renderHiddenPopup(newId = null) {
    if (!hiddenPopupEl) return;
    const hidden = currentItems.filter((item) => hiddenIds.has(item.id));
    hiddenPopupEl.style.setProperty('--tray-hidden-cols', String(hiddenColumnCount(hidden.length)));
    hiddenPopupEl.dataset.trayHiddenCount = String(hidden.length);
    hiddenGridEl.replaceChildren();
    if (!hidden.length) {
      const empty = document.createElement('div');
      empty.className = 'tray-hidden-empty';
      empty.dataset.trayHiddenEmpty = '';
      const icon = document.createElement('span');
      icon.className = 'tray-hidden-empty-icon';
      icon.setAttribute('aria-hidden', 'true');
      const text = document.createElement('p');
      text.textContent = 'Drop icons here to hide them';
      empty.append(icon, text);
      hiddenGridEl.append(empty);
    } else {
      for (const item of hidden) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'tray-hidden-item';
        button.dataset.trayHiddenItem = '';
        button.dataset.trayId = item.id;
        const label = itemLabel(item);
        button.setAttribute('aria-label', `Show ${label}`);
        button.title = label;
        button._iconToken = 1;
        if (newId && item.id === newId && !renderedHiddenIds.includes(item.id)) button.classList.add('is-entering');
        button.addEventListener('click', () => showTrayItem(item.id));
        attachIcon(button, item, 1);
        hiddenGridEl.append(button);
      }
    }
    renderedHiddenIds = hidden.map((item) => item.id);
    syncHiddenMenuHighlight();
  }

  function hideHiddenPopupNow() {
    ++hiddenPopupToken;
    clearTimeout(hiddenPopupOpenTimer);
    clearTimeout(hiddenPopupCloseTimer);
    hiddenPopupOpenTimer = 0;
    hiddenPopupCloseTimer = 0;
    if (!hiddenPopupEl) return;
    hiddenPopupEl.hidden = true;
    hiddenPopupEl.classList.remove('is-opening', 'is-visible', 'is-closing', 'is-drop-target', 'is-dragging');
    hiddenPopupEl.inert = false;
    hiddenPopupEl.removeAttribute('aria-hidden');
  }

  function openHiddenPopup() {
    if (hiddenPopupOpen || !currentItems.length) return;
    closeMenuVisual(true);
    ensureHiddenPopup();
    hideHiddenPopupNow();
    const token = ++hiddenPopupToken;
    hiddenPopupOpen = true;
    toggleButton?.setAttribute('aria-expanded', 'true');
    if (!reduceMotion.matches) hiddenPopupEl.classList.add('is-opening');
    hiddenPopupEl.hidden = false;
    renderHiddenPopup();
    positionHiddenPopup();
    updateHiddenPopupMask();
    syncDismissLayer();
    armTrayKeyboard();
    document.addEventListener('pointerdown', onHiddenPopupOutsidePointerDown, true);
    document.addEventListener('keydown', onHiddenPopupKeyDown, true);
    if (!reduceMotion.matches) {
      void hiddenPopupEl.offsetWidth;
      requestAnimationFrame(() => {
        if (token !== hiddenPopupToken || !hiddenPopupOpen) return;
        hiddenPopupEl.classList.add('is-visible');
      });
      hiddenPopupOpenTimer = setTimeout(() => {
        hiddenPopupEl.classList.remove('is-opening', 'is-visible');
      }, 160);
    }
    if (hiddenPopupEl.querySelector('.tray-hidden-item')) hiddenPopupEl.focus({ preventScroll: true });
  }

  function closeHiddenPopup(immediate = false, preserveMenu = false) {
    if (!hiddenPopupOpen) {
      if (immediate) hideHiddenPopupNow();
      return;
    }
    cancelDrag();
    hiddenPopupOpen = false;
    ++hiddenPopupToken;
    clearTimeout(hiddenPopupOpenTimer);
    hiddenPopupOpenTimer = 0;
    toggleButton?.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', onHiddenPopupOutsidePointerDown, true);
    document.removeEventListener('keydown', onHiddenPopupKeyDown, true);
    if (openMenuEl && !preserveMenu) closeMenu();
    syncDismissLayer();
    if (!openMenuEl) releaseTrayKeyboard();
    if (!hiddenPopupEl) return;
    if (hiddenPopupEl.contains(document.activeElement)) toggleButton?.focus({ preventScroll: true });
    if (immediate || reduceMotion.matches) {
      hideHiddenPopupNow();
      return;
    }
    clearTimeout(hiddenPopupCloseTimer);
    hiddenPopupEl.classList.remove('is-opening', 'is-visible', 'is-drop-target', 'is-dragging');
    hiddenPopupEl.classList.add('is-closing');
    hiddenPopupEl.inert = true;
    hiddenPopupEl.setAttribute('aria-hidden', 'true');
    void hiddenPopupEl.offsetWidth;
    hiddenPopupCloseTimer = setTimeout(() => {
      hideHiddenPopupNow();
    }, 150);
  }

  function onHiddenPopupOutsidePointerDown(event) {
    if (!hiddenPopupOpen) return;
    const target = event.target;
    if (!(target instanceof Node)) return;
    if (hiddenPopupEl?.contains(target) || pill.contains(target) || openMenuEl?.contains(target)) return;
    closeHiddenPopup();
  }

  function onHiddenPopupKeyDown(event) {
    if (event.key !== 'Escape' || openMenuEl) return;
    if (drag) {
      cancelDrag();
      return;
    }
    if (!hiddenPopupOpen) return;
    closeHiddenPopup();
  }

  function onHiddenItemContextMenu(event) {
    const button = event.target.closest('[data-tray-hidden-item]');
    if (!button) return;
    event.preventDefault();
    const item = currentItems.find((candidate) => candidate.id === button.dataset.trayId);
    if (!item) return;
    if (openMenuTrayId === item.id) return;
    openMenu(item, button, Boolean(openMenuEl), button.getBoundingClientRect());
  }

  function onMenuItemPointerOver(event) {
    if (!openMenuEl || hiddenPopupOpen || hiddenIds.has(openMenuTrayId) || drag?.started) return;
    const button = event.target.closest('[data-tray-id]');
    if (!button || button.contains(event.relatedTarget) || button.dataset.trayId === openMenuTrayId) return;
    const item = currentItems.find((candidate) => candidate.id === button.dataset.trayId);
    if (item) openMenu(item, button, true);
  }

  function onDragPointerDown(event) {
    if (event.button !== 0 || drag) return;
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    let button = null;
    let source = '';
    if (hiddenPopupEl?.contains(target)) {
      button = target.closest('.tray-hidden-item');
      if (!button) return;
      source = 'hidden';
    } else if (pill.contains(target)) {
      if (!hiddenPopupOpen) return;
      button = target.closest('.tray-button[data-tray-id]');
      if (!button) return;
      source = 'visible';
    } else return;
    const trayId = button.dataset.trayId;
    if (!trayId) return;
    suppressClick = false;
    drag = {
      pointerId: event.pointerId,
      trayId,
      source,
      button,
      startX: event.clientX,
      startY: event.clientY,
      x: event.clientX,
      y: event.clientY,
      started: false,
      over: null,
      ghost: null,
    };
    // AXTML normalizes pointer coordinates in document capture before these listeners.
    document.addEventListener('pointermove', onDragPointerMove, true);
    document.addEventListener('pointerup', onDragPointerUp, true);
    document.addEventListener('pointercancel', onDragPointerCancel, true);
  }

  function beginDrag() {
    drag.started = true;
    drag.over = null;
    const ghost = document.createElement('div');
    ghost.className = 'tray-drag-ghost ax-top';
    ghost.setAttribute('aria-hidden', 'true');
    for (const node of drag.button.childNodes) ghost.append(node.cloneNode(true));
    drag.ghost = ghost;
    document.body.append(ghost);
    document.body.classList.add('is-tray-dragging');
    drag.button.classList.add('is-drag-source');
    hiddenPopupEl?.classList.add('is-dragging');
  }

  function updateDragTarget() {
    if (!drag?.started) return;
    let over = null;
    if (drag.source === 'visible') {
      if (hiddenPopupOpen && hiddenPopupEl && pointInRect(hiddenPopupEl.getBoundingClientRect(), drag.x, drag.y)) over = 'popup';
    } else if (!pill.hidden && pointInRect(pill.getBoundingClientRect(), drag.x, drag.y)) {
      over = 'pill';
    }
    if (over === drag.over) return;
    drag.over = over;
    hiddenPopupEl?.classList.toggle('is-drop-target', over === 'popup');
    pill.classList.toggle('is-drop-target', over === 'pill');
  }

  function onDragPointerMove(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    drag.x = event.clientX;
    drag.y = event.clientY;
    if (!drag.started) {
      const dx = drag.x - drag.startX;
      const dy = drag.y - drag.startY;
      if (dx * dx + dy * dy < HIDDEN_DRAG_THRESHOLD * HIDDEN_DRAG_THRESHOLD) return;
      beginDrag();
    }
    drag.ghost.style.transform = `translate3d(${drag.x - 14}px, ${drag.y - 14}px, 0)`;
    updateDragTarget();
  }

  function detachDragListeners() {
    document.removeEventListener('pointermove', onDragPointerMove, true);
    document.removeEventListener('pointerup', onDragPointerUp, true);
    document.removeEventListener('pointercancel', onDragPointerCancel, true);
  }

  function clearDragVisuals(info) {
    info.ghost?.remove();
    info.button.classList.remove('is-drag-source');
    document.body.classList.remove('is-tray-dragging');
    hiddenPopupEl?.classList.remove('is-dragging', 'is-drop-target');
    pill.classList.remove('is-drop-target');
  }

  function finishDrag(suppress) {
    if (!drag) return;
    const info = drag;
    drag = null;
    detachDragListeners();
    clearDragVisuals(info);
    if (!suppress) return;
    suppressClick = true;
    setTimeout(() => {
      suppressClick = false;
    }, 0);
  }

  function cancelDrag() {
    finishDrag(true);
  }

  function onDragPointerUp(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    if (drag.started) {
      drag.x = event.clientX;
      drag.y = event.clientY;
      updateDragTarget();
    }
    const info = drag;
    const target = info.over;
    finishDrag(info.started);
    if (!info.started || !currentItems.some((item) => item.id === info.trayId)) return;
    if (info.source === 'visible' && target === 'popup') hideTrayItem(info.trayId);
    else if (info.source === 'hidden' && target === 'pill') showTrayItemFromDrop(info.trayId);
  }

  function onDragPointerCancel(event) {
    if (!drag || event.pointerId !== drag.pointerId) return;
    cancelDrag();
  }

  let wheelAccumulator = 0;
  let wheelIdleTimer = 0;
  pill.addEventListener(
    'wheel',
    (event) => {
      const button = event.target.closest('[data-tray-id]');
      if (!button) return;
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      wheelAccumulator += delta;
      clearTimeout(wheelIdleTimer);
      wheelIdleTimer = setTimeout(() => {
        wheelAccumulator = 0;
      }, 150);
      if (Math.abs(wheelAccumulator) < 40) return;
      const step = Math.sign(wheelAccumulator);
      wheelAccumulator = 0;
      mediaRequest('Tray.Scroll', { id: button.dataset.trayId, delta: step, orientation: 'vertical' }).catch(() => {});
    },
    { passive: false },
  );

  dismissEl?.addEventListener('click', () => {
    if (openMenuEl) closeMenu();
    if (hiddenPopupOpen) closeHiddenPopup();
  });
  window.addEventListener('axtmlKeyboardGrabCleared', () => {
    if (openMenuEl) closeMenu();
    if (hiddenPopupOpen) closeHiddenPopup();
  });

  pill.addEventListener('pointerdown', onDragPointerDown);
  toggleButton?.addEventListener('click', () => {
    if (hiddenPopupOpen) closeHiddenPopup();
    else openHiddenPopup();
  });
  window.addEventListener(
    'click',
    (event) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  window.addEventListener('resize', () => {
    if (!hiddenPopupOpen) return;
    positionHiddenPopup();
    updateHiddenPopupMask();
  });

  pill.addEventListener('pointerover', onMenuItemPointerOver);

  pill.addEventListener('contextmenu', (event) => {
    const button = event.target.closest('[data-tray-id]');
    if (!button) return;
    event.preventDefault();
    const item = currentItems.find((candidate) => candidate.id === button.dataset.trayId);
    if (openMenuEl && item?.id === openMenuTrayId) {
      closeMenu();
      return;
    }
    if (!item) return;
    const switchingFromPopup = Boolean(hiddenPopupOpen && openMenuEl);
    openMenu(item, button, switchingFromPopup);
  });

  function refresh() {
    if (refreshPromise) return refreshPromise;
    refreshPromise = mediaRequest('Tray.List')
      .then((items) => {
        if (Array.isArray(items)) renderItems(items);
      })
      .catch(() => {})
      .finally(() => {
        refreshPromise = null;
      });
    return refreshPromise;
  }

  window.addEventListener('axctl:tray-event', (event) => {
    const message = event.detail || {};
    const params = message.params || {};
    if (message.method === 'Event.TrayChanged' && Array.isArray(params.items)) renderItems(params.items);
    else if (message.method === 'Event.TrayItemRemoved' && params.id) renderItems(currentItems.filter((item) => item.id !== params.id));
    else refresh();
  });
  window.addEventListener('blur', () => {
    cancelDrag();
    closeMenu();
    closeHiddenPopup();
  });

  refresh();
  setInterval(refresh, 2000);
})();
