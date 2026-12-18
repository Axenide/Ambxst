document.querySelectorAll('[data-calendar]').forEach((root) => {
  const weekEl = root.querySelector('[data-calendar-days]');
  const weekdaysEl = root.querySelector('[data-calendar-weekdays]');
  const gridEl = root.querySelector('.calendar-grid');
  const monthNameEl = root.querySelector('[data-calendar-month-name]');
  const yearEl = root.querySelector('[data-calendar-year]');
  const eventsEl = root.querySelector('[data-calendar-events]');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const events = {
    '2024-06-26': 'Design catch-up · 10:30',
    '2024-06-27': 'Team lunch · 13:00',
    '2024-06-28': 'Release review · 16:00',
    '2024-07-01': [
      'Planning · 09:00',
      'Roadmap review · 10:30',
      'Sprint planning · 12:00',
      'Budget planning · 15:00',
      'Retrospective · 17:30',
    ],
  };
  const isoId = (date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const offsetDayId = (offset) => {
    const now = new Date();
    return isoId(new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset));
  };
  let selectedId = offsetDayId(0);

  const parseId = (id) => new Date(`${id}T00:00:00`);
  const addDays = (id, offset) => {
    const date = parseId(id);
    date.setDate(date.getDate() + offset);
    return isoId(date);
  };

  function emptyMessage(id) {
    if (id === offsetDayId(-1)) return 'Nothing yesterday';
    if (id === offsetDayId(0)) return 'Nothing for today';
    if (id === offsetDayId(1)) return 'Nothing tomorrow';
    const date = parseId(id);
    return `Nothing on ${date.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`;
  }

  function updateEventsMask() {
    if (!eventsEl.clientHeight) return;
    const rows = eventsEl.querySelectorAll('.calendar-event');
    if (!rows.length) {
      eventsEl.style.setProperty('--fade-top', '0px');
      eventsEl.style.setProperty('--fade-bottom', '0px');
      return;
    }
    const containerRect = eventsEl.getBoundingClientRect();
    const firstRect = rows[0].getBoundingClientRect();
    const lastRect = rows[rows.length - 1].getBoundingClientRect();
    const fadeTop = Math.min(24, Math.max(0, containerRect.top - firstRect.top));
    const fadeBottom = Math.min(24, Math.max(0, lastRect.bottom - containerRect.bottom));
    eventsEl.style.setProperty('--fade-top', `${fadeTop}px`);
    eventsEl.style.setProperty('--fade-bottom', `${fadeBottom}px`);
  }

  eventsEl.addEventListener('scroll', updateEventsMask, { passive: true });

  let eventsWheelTarget = null;
  let eventsWheelTimer = 0;
  let eventsScrollFrame = 0;
  let eventsWheelBottom = false;
  eventsEl.addEventListener(
    'wheel',
    (event) => {
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      const maxScroll = Math.max(0, eventsEl.scrollHeight - eventsEl.clientHeight);
      if (maxScroll <= 0) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 24 : event.deltaMode === 2 ? eventsEl.clientHeight : 1;
      const capped = Math.max(-24, Math.min(24, delta * unit));
      const base = eventsWheelTarget ?? eventsEl.scrollTop;
      const wanted = base + capped;
      const target = Math.max(0, Math.min(maxScroll, wanted));
      eventsWheelTarget = target;
      eventsWheelBottom = wanted > maxScroll;
      if (reduceMotion.matches) {
        eventsEl.scrollTop = target;
        eventsWheelBottom = false;
      } else if (!eventsScrollFrame) {
        let last = performance.now();
        const step = (now) => {
          eventsScrollFrame = 0;
          const dt = Math.min(100, now - last);
          last = now;
          if (eventsWheelTarget === null) return;
          const currentMax = Math.max(0, eventsEl.scrollHeight - eventsEl.clientHeight);
          const currentTarget = eventsWheelBottom ? currentMax : Math.min(eventsWheelTarget, currentMax);
          const currentTop = eventsEl.scrollTop;
          const diff = currentTarget - currentTop;
          if (Math.abs(diff) <= 2) {
            eventsEl.scrollTop = currentTarget;
            eventsWheelTarget = null;
            eventsWheelBottom = false;
            return;
          }
          eventsEl.scrollTop = currentTop + diff * (1 - Math.exp(-dt / 60));
          if (Math.abs(diff) <= 6 && eventsEl.scrollTop === currentTop) {
            eventsEl.scrollTop = currentTarget;
            eventsWheelTarget = null;
            eventsWheelBottom = false;
            return;
          }
          eventsScrollFrame = requestAnimationFrame(step);
        };
        eventsScrollFrame = requestAnimationFrame(step);
      }
      clearTimeout(eventsWheelTimer);
      eventsWheelTimer = setTimeout(() => {
        if (!eventsScrollFrame) {
          eventsWheelTarget = null;
          eventsWheelBottom = false;
        }
      }, 250);
    },
    { passive: false },
  );

  function renderEvents() {
    eventsEl.replaceChildren();
    eventsEl.scrollTop = 0;
    eventsWheelTarget = null;
    eventsWheelBottom = false;
    clearTimeout(eventsWheelTimer);
    cancelAnimationFrame(eventsScrollFrame);
    eventsScrollFrame = 0;
    const date = parseId(selectedId);
    monthNameEl.textContent = date.toLocaleDateString('en-US', { month: 'long' });
    yearEl.textContent = String(date.getFullYear());
    weekEl.setAttribute(
      'aria-label',
      `Days around ${date.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`,
    );
    const dayEvents = events[selectedId];
    const list = Array.isArray(dayEvents) ? dayEvents : dayEvents ? [dayEvents] : [];
    if (list.length) {
      const wrapper = document.createElement('div');
      wrapper.className = 'calendar-event-list';
      for (const event of list) {
        const separator = event.lastIndexOf(' · ');
        const row = document.createElement('div');
        row.className = 'calendar-event';
        const bar = document.createElement('span');
        bar.className = 'calendar-event-bar';
        bar.setAttribute('aria-hidden', 'true');
        const title = document.createElement('span');
        title.className = 'calendar-event-title';
        title.textContent = separator >= 0 ? event.slice(0, separator) : event;
        const when = document.createElement('span');
        when.className = 'calendar-event-when';
        when.textContent = separator >= 0 ? event.slice(separator + 3) : 'All-day';
        row.append(bar, title, when);
        wrapper.append(row);
      }
      eventsEl.append(wrapper);
      updateEventsMask();
      return;
    }
    const empty = document.createElement('div');
    empty.className = 'calendar-empty';
    const icon = document.createElement('span');
    icon.className = 'calendar-empty-icon';
    icon.setAttribute('aria-hidden', 'true');
    const message = document.createElement('p');
    message.dataset.calendarMessage = '';
    message.textContent = emptyMessage(selectedId);
    empty.append(icon, message);
    eventsEl.append(empty);
    updateEventsMask();
  }

  function createDayButton(date, id) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'calendar-day';
    button.dataset.date = id;
    button.setAttribute(
      'aria-label',
      date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }),
    );
    const label = document.createElement('span');
    label.className = 'calendar-date';
    label.textContent = String(date.getDate());
    button.append(label);
    if (events[id]) {
      const dot = document.createElement('span');
      dot.className = 'calendar-dot';
      dot.setAttribute('aria-hidden', 'true');
      button.append(dot);
    }
    button.addEventListener('click', () => selectDay(id));
    return button;
  }

  function renderWindow(deltaDays = 0) {
    const startId = addDays(selectedId, -3);
    weekdaysEl.replaceChildren();
    const existingByDate = new Map(
      [...weekEl.querySelectorAll('.calendar-day')].map((button) => [button.dataset.date, button]),
    );
    const windowDates = Array.from({ length: 7 }, (_, offset) => parseId(addDays(startId, offset)));
    const nextIds = new Set(windowDates.map(isoId));
    for (const [id, button] of existingByDate) {
      if (!nextIds.has(id)) button.remove();
    }
    const buttons = [];
    for (const date of windowDates) {
      const id = isoId(date);

      const weekdayLabel = document.createElement('span');
      const isSelectedDay = id === selectedId;
      weekdayLabel.textContent = isSelectedDay
        ? weekdayNames[date.getDay()].toUpperCase()
        : weekdayNames[date.getDay()][0];
      if (isSelectedDay) weekdayLabel.classList.add('is-selected');
      weekdayLabel.addEventListener('click', () => {
        selectDay(id);
        weekEl.querySelector(`[data-date="${id}"]`)?.focus({ preventScroll: true });
      });
      weekdaysEl.append(weekdayLabel);

      const button = existingByDate.get(id) ?? createDayButton(date, id);
      weekEl.append(button);
      buttons.push(button);
    }
    const applyState = () => {
      for (const button of buttons) {
        const id = button.dataset.date;
        const isSelected = id === selectedId;
        button.tabIndex = isSelected ? 0 : -1;
        button.classList.toggle('is-selected', isSelected);
        button.classList.toggle('is-today', id === offsetDayId(0));
        if (isSelected) button.setAttribute('aria-current', 'date');
        else button.removeAttribute('aria-current');
      }
    };
    if (deltaDays && !reduceMotion.matches && gridEl.clientWidth) {
      requestAnimationFrame(applyState);
      const cellWidth = weekEl.clientWidth / 7;
      const offset = Math.sign(deltaDays) * cellWidth;
      gridEl.animate(
        [
          { transform: `translateX(${offset}px)`, opacity: 0.55 },
          { transform: 'translateX(0)', opacity: 1 },
        ],
        { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' },
      );
    } else {
      applyState();
    }
  }

  function selectDay(id) {
    if (Number.isNaN(parseId(id).getTime())) return;
    const wasFocused = weekEl.contains(document.activeElement);
    const deltaDays = Math.round((parseId(id) - parseId(selectedId)) / 86400000);
    selectedId = id;
    renderWindow(deltaDays);
    renderEvents();
    if (wasFocused) {
      weekEl.querySelector(`[data-date="${id}"]`)?.focus({ preventScroll: true });
    }
  }

  function moveSelection(direction) {
    selectDay(addDays(selectedId, direction));
  }

  function scheduleTodayRollover() {
    const now = new Date();
    const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
    setTimeout(() => {
      if (selectedId === offsetDayId(-1)) selectDay(offsetDayId(0));
      else {
        renderWindow();
        renderEvents();
      }
      scheduleTodayRollover();
    }, Math.max(1000, midnight - now));
  }

  weekEl.addEventListener('keydown', (event) => {
    if (!event.target.matches('.calendar-day') || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    moveSelection(event.key === 'ArrowLeft' ? -1 : 1);
  });

  let wheelAccumulator = 0;
  let wheelIdleTimer = 0;
  gridEl.addEventListener(
    'wheel',
    (event) => {
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      wheelAccumulator += delta;
      clearTimeout(wheelIdleTimer);
      wheelIdleTimer = setTimeout(() => {
        wheelAccumulator = 0;
      }, 150);
      if (Math.abs(wheelAccumulator) < 40) return;
      const direction = Math.sign(wheelAccumulator);
      wheelAccumulator = 0;
      moveSelection(direction);
    },
    { passive: false },
  );

  renderWindow();
  renderEvents();
  scheduleTodayRollover();

  const resetToToday = () => {
    const todayId = offsetDayId(0);
    if (selectedId === todayId) return;
    selectedId = todayId;
    renderWindow();
    renderEvents();
  };
  document.addEventListener('ambxst:dashboard-leave', resetToToday);
  document.addEventListener('ambxst:dashboard-open', resetToToday);
});
