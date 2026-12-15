(() => {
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
  const apps = [...expanded.querySelectorAll('[data-launcher-app]')];
  const appList = expanded.querySelector('#app-list');
  const empty = expanded.querySelector('[data-launcher-empty]');
  let selectedApp = null;
  const panelFades = new WeakMap();
  let tabMotion;
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let opener;
  let requestedView;
  let stateVersion = 0;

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

  const visibleApps = () => apps.filter((app) => !app.hidden);

  const selectApp = (app) => {
    selectedApp = app && !app.hidden ? app : null;
    apps.forEach((item) => {
      item.setAttribute('aria-selected', String(item === selectedApp));
    });
    if (search) {
      if (selectedApp) search.setAttribute('aria-activedescendant', selectedApp.id);
      else search.removeAttribute('aria-activedescendant');
    }
    if (selectedApp && appList) {
      if (selectedApp.offsetTop < appList.scrollTop) appList.scrollTop = selectedApp.offsetTop;
      const bottom = selectedApp.offsetTop + selectedApp.offsetHeight;
      if (bottom > appList.scrollTop + appList.clientHeight) {
        appList.scrollTop = bottom - appList.clientHeight;
      }
    }
  };

  const moveAppSelection = (direction) => {
    const visible = visibleApps();
    if (!visible.length) return;
    const current = visible.indexOf(selectedApp);
    if (current < 0) {
      selectApp(direction > 0 ? visible[0] : visible[visible.length - 1]);
      return;
    }
    if (direction < 0 && current === 0 && !search?.value.trim()) {
      selectApp(null);
      return;
    }
    selectApp(visible[(current + direction + visible.length) % visible.length]);
  };

  const filterApps = () => {
    if (!search) return;
    const query = search.value.trim().toLowerCase();
    apps.forEach((app) => {
      app.hidden = !app.textContent.toLowerCase().includes(query);
    });
    if (empty) empty.hidden = apps.some((app) => !app.hidden);
    selectApp(null);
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
    swapPanels(panels, panels.find((panel) => panel.dataset.notchPanel === view), isOpen);

    if (view === 'launcher' && search) {
      search.value = '';
      search.setAttribute('aria-expanded', 'true');
      filterApps();
    } else if (search) {
      search.setAttribute('aria-expanded', 'false');
    }

    if (isOpen) sizeToExpandedView();
    else setExpanded(true);
    focusView(view);
  };

  dashboardTabs.forEach((button) => {
    button.addEventListener('click', () => {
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
    });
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

  apps.forEach((app) => {
    app.addEventListener('pointerenter', () => {
      if (!app.hidden) selectApp(app);
    });
    app.addEventListener('click', () => {
      if (!app.hidden) close();
    });
  });

  search?.addEventListener('keydown', (event) => {
    if (event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const visible = visibleApps();
    if (!visible.length) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      moveAppSelection(1);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      moveAppSelection(-1);
    } else if (event.key === 'Home') {
      event.preventDefault();
      selectApp(visible[0]);
    } else if (event.key === 'End') {
      event.preventDefault();
      selectApp(visible[visible.length - 1]);
    } else if (event.key === 'Enter' && selectedApp && visible.includes(selectedApp)) {
      event.preventDefault();
      close();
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
