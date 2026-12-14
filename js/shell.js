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
  const dashboardPanes = [...expanded.querySelectorAll('[data-dashboard-pane]')];
  const search = expanded.querySelector('[data-launcher-search]');
  const apps = [...expanded.querySelectorAll('[data-launcher-app]')];
  const empty = expanded.querySelector('[data-launcher-empty]');
  let opener;
  let requestedView;
  let selectedView;
  let stateVersion = 0;
  let viewVersion = 0;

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

  const waitForTransitions = async (element) => {
    await Promise.allSettled(element.getAnimations().map((animation) => animation.finished));
  };

  const selectView = (view) => {
    selectedView = view;
    notch.dataset.notchViewActive = view;
    panels.forEach((panel) => {
      panel.hidden = panel.dataset.notchPanel !== view;
    });
  };

  const afterTransitions = async (element, version, finish) => {
    await waitForTransitions(element);
    if (stateVersion === version) finish();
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

  const showView = async (view) => {
    const version = ++viewVersion;
    if (!notch.classList.contains('is-expanded')) {
      selectView(view);
      setExpanded(true);
      focusView(view);
      return;
    }

    if (selectedView !== view) {
      expanded.classList.add('is-switching');
      await waitForTransitions(expanded);
      if (viewVersion !== version) return;
      selectView(view);
      sizeToExpandedView();
    }
    expanded.classList.remove('is-switching');
    focusView(view);
  };

  dashboardTabs.forEach((button) => {
    button.addEventListener('click', () => {
      const tab = button.dataset.dashboardTab;
      dashboardTabs.forEach((item) => {
        item.setAttribute('aria-pressed', String(item === button));
      });
      dashboardPanes.forEach((pane) => {
        pane.hidden = pane.dataset.dashboardPane !== tab;
      });
      sizeToExpandedView();
    });
  });

  search?.addEventListener('input', () => {
    const query = search.value.trim().toLowerCase();
    apps.forEach((app) => {
      app.hidden = !app.textContent.toLowerCase().includes(query);
    });
    if (empty) empty.hidden = apps.some((app) => !app.hidden);
    sizeToExpandedView();
  });

  const close = () => {
    if (!notch.classList.contains('is-expanded')) return;
    viewVersion++;
    requestedView = undefined;
    syncTriggers();
    setExpanded(false);
    expanded.classList.remove('is-switching');
    opener?.focus({ preventScroll: true });
  };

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
