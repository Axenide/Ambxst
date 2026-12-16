document.querySelectorAll('[data-calendar]').forEach((root) => {
  const weekEl = root.querySelector('[data-calendar-days]');
  const monthEl = root.querySelector('[data-calendar-month]');
  const eventsEl = root.querySelector('[data-calendar-events]');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const events = {
    '2024-06-26': 'Design catch-up · 10:30',
    '2024-06-27': 'Team lunch · 13:00',
    '2024-06-28': 'Release review · 16:00',
    '2024-07-01': 'Planning · 09:00',
  };
  const isoId = (date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
  const demoDayId = (offset) => isoId(new Date(2024, 5, 29 + offset));
  const yesterdayId = demoDayId(-1);
  const todayId = demoDayId(0);
  const tomorrowId = demoDayId(1);
  let selectedId = todayId;
  let renderedSunday = null;

  const parseId = (id) => new Date(`${id}T00:00:00`);
  const addDays = (id, offset) => {
    const date = parseId(id);
    date.setDate(date.getDate() + offset);
    return isoId(date);
  };
  const weekSunday = (id) => {
    const date = parseId(id);
    date.setDate(date.getDate() - date.getDay());
    return isoId(date);
  };

  function emptyMessage(id) {
    if (id === yesterdayId) return 'Nothing yesterday';
    if (id === todayId) return 'Nothing for today';
    if (id === tomorrowId) return 'Nothing tomorrow';
    const date = parseId(id);
    return `Nothing on ${date.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`;
  }

  function renderEvents() {
    eventsEl.replaceChildren();
    const date = parseId(selectedId);
    monthEl.textContent = `${date.toLocaleDateString('en-US', { month: 'short' })} ${date.getFullYear()}`;
    weekEl.setAttribute(
      'aria-label',
      `Week of ${parseId(renderedSunday).toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`,
    );
    const event = events[selectedId];
    if (event) {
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
      eventsEl.append(row);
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
  }

  function renderWeek(direction = 0) {
    const sunday = weekSunday(selectedId);
    const weekChanged = renderedSunday !== null && renderedSunday !== sunday;
    renderedSunday = sunday;
    weekEl.replaceChildren();
    for (let offset = 0; offset < 7; offset += 1) {
      const date = parseId(sunday);
      date.setDate(date.getDate() + offset);
      const id = isoId(date);
      const weekday = date.getDay();
      const isSelected = id === selectedId;

      const button = document.createElement('button');
      button.type = 'button';
      button.tabIndex = isSelected ? 0 : -1;
      button.className = 'calendar-day';
      button.dataset.date = id;
      button.dataset.weekday = String(weekday);
      button.setAttribute(
        'aria-label',
        date.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }),
      );
      if (weekday === 0 || weekday === 6) button.classList.add('is-weekend');
      if (id === todayId) button.classList.add('is-today');
      if (isSelected) {
        button.classList.add('is-selected');
        button.setAttribute('aria-current', 'date');
      }
      const label = document.createElement('span');
      label.className = 'calendar-date';
      label.textContent = String(date.getDate());
      button.append(label);
      button.addEventListener('click', () => selectDay(id));
      weekEl.append(button);
    }
    if (direction && weekChanged && !reduceMotion.matches) {
      weekEl.animate(
        [
          { transform: `translateX(${direction * 24}px)`, opacity: 0.35 },
          { transform: 'translateX(0)', opacity: 1 },
        ],
        { duration: 180, easing: 'ease' },
      );
    }
  }

  function selectDay(id) {
    if (Number.isNaN(parseId(id).getTime())) return;
    const wasFocused = weekEl.contains(document.activeElement);
    const previousSunday = renderedSunday;
    selectedId = id;
    const newSunday = weekSunday(id);
    if (newSunday !== previousSunday) {
      renderWeek(previousSunday === null ? 0 : newSunday > previousSunday ? 1 : -1);
    } else {
      weekEl.querySelectorAll('.calendar-day').forEach((button) => {
        const isSelected = button.dataset.date === id;
        button.tabIndex = isSelected ? 0 : -1;
        button.classList.toggle('is-selected', isSelected);
        if (isSelected) button.setAttribute('aria-current', 'date');
        else button.removeAttribute('aria-current');
      });
    }
    renderEvents();
    if (wasFocused) {
      weekEl.querySelector('.is-selected')?.focus({ preventScroll: true });
    }
  }

  function moveSelection(direction) {
    selectDay(addDays(selectedId, direction));
  }

  weekEl.addEventListener('keydown', (event) => {
    if (!event.target.matches('.calendar-day') || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    moveSelection(event.key === 'ArrowLeft' ? -1 : 1);
  });

  let wheelAccumulator = 0;
  let wheelIdleTimer = 0;
  weekEl.addEventListener(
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

  renderWeek();
  renderEvents();
});
