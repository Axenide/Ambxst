document.querySelectorAll('[data-calendar]').forEach((root) => {

  const scroller = root.querySelector('[data-calendar-days]');
  const message = root.querySelector('[data-calendar-message]');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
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

  function emptyMessage(id) {
    if (id === yesterdayId) return 'Nothing yesterday';
    if (id === todayId) return 'Nothing for today';
    if (id === tomorrowId) return 'Nothing tomorrow';
    const date = new Date(`${id}T00:00:00`);
    return `Nothing on ${date.toLocaleDateString('en-US', { month: 'long', day: 'numeric' })}`;
  }

  function render() {
    const scrollLeft = scroller.scrollLeft;
    scroller.replaceChildren();
    const cursor = new Date(2024, 4, 26);
    const end = new Date(2024, 6, 12);
    while (cursor <= end) {
      const id = isoId(cursor);
      const weekday = cursor.getDay();
      const isSelected = id === selectedId;

      const button = document.createElement('button');
      button.type = 'button';
      button.tabIndex = isSelected ? 0 : -1;
      button.className = 'calendar-day';
      button.dataset.date = id;
      button.dataset.weekday = String(weekday);
      button.setAttribute(
        'aria-label',
        cursor.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }),
      );
      if (weekday === 0 || weekday === 6) button.classList.add('is-weekend');
      if (events[id]) button.classList.add('has-event');
      if (id === todayId) button.classList.add('is-today');
      if (isSelected) {
        button.classList.add('is-selected');
        button.setAttribute('aria-current', 'date');
      }

      const weekdayLabel = document.createElement('span');
      weekdayLabel.className = 'calendar-weekday';
      weekdayLabel.textContent = isSelected ? weekdayNames[weekday] : weekdayNames[weekday][0];
      const dateLabel = document.createElement('span');
      dateLabel.className = 'calendar-date';
      dateLabel.textContent = String(cursor.getDate());
      const dot = document.createElement('span');
      dot.className = 'calendar-dot';

      button.append(weekdayLabel, dateLabel, dot);
      button.addEventListener('click', () => {
        selectDay(id, true);
      });
      scroller.append(button);
      cursor.setDate(cursor.getDate() + 1);
    }
    scroller.scrollLeft = scrollLeft;
    message.textContent = events[selectedId] ?? emptyMessage(selectedId);
  }

  render();

  function selectDay(id, scroll = false) {
    const focusedDay = document.activeElement;
    let selectedDay;
    selectedId = id;
    scroller.querySelectorAll('.calendar-day').forEach((button) => {
      const isSelected = button.dataset.date === id;
      button.tabIndex = isSelected ? 0 : -1;
      button.classList.toggle('is-selected', isSelected);
      button.querySelector('.calendar-weekday').textContent = isSelected
        ? weekdayNames[Number(button.dataset.weekday)]
        : weekdayNames[Number(button.dataset.weekday)][0];
      if (isSelected) {
        selectedDay = button;
        button.setAttribute('aria-current', 'date');
      } else button.removeAttribute('aria-current');
    });
    message.textContent = events[id] ?? emptyMessage(id);
    if (scroller.contains(focusedDay) && focusedDay !== selectedDay) {
      selectedDay?.focus({ preventScroll: true });
    }
    if (scroll) scrollToSelected();
  }

  function moveSelection(direction) {
    const current = scroller.querySelector('.is-selected');
    const target = direction < 0 ? current?.previousElementSibling : current?.nextElementSibling;
    if (target?.classList.contains('calendar-day')) selectDay(target.dataset.date, true);
  }

  scroller.addEventListener('keydown', (event) => {
    if (!event.target.matches('.calendar-day') || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    event.preventDefault();
    moveSelection(event.key === 'ArrowLeft' ? -1 : 1);
  });

  let scrollAnimationFrame = 0;
  let wheelDestination = null;
  let lastWheelAt = 0;
  let wheelDuration = 250;
  let wheelFrameTime = 0;
  let wheelPosition = null;
  const days = [...scroller.querySelectorAll('.calendar-day')];
  const dayIndex = (id) => days.findIndex((day) => day.dataset.date === id);
  const centerOffset = (day) => {
    const strip = scroller.getBoundingClientRect();
    const tile = day.getBoundingClientRect();
    return tile.left + tile.width / 2 - (strip.left + strip.width / 2);
  };
  const centeredScrollLeft = (day) => scroller.scrollLeft + centerOffset(day);

  function selectNearestToCenter() {
    if (!days.length || !scroller.clientWidth) return;
    const first = days[0].getBoundingClientRect();
    const last = days[days.length - 1].getBoundingClientRect();
    const pitch = (last.left + last.width / 2 - first.left - first.width / 2) / (days.length - 1);
    if (!Number.isFinite(pitch) || pitch <= 0) return;
    const center = scroller.getBoundingClientRect().left + scroller.clientWidth / 2;
    const candidate = Math.max(0, Math.min(days.length - 1, Math.round((center - first.left - first.width / 2) / pitch)));
    let closest = days[candidate];
    let closestDistance = Math.abs(centerOffset(closest));
    for (const index of [candidate - 1, candidate + 1]) {
      if (index < 0 || index >= days.length) continue;
      const distance = Math.abs(centerOffset(days[index]));
      if (distance < closestDistance) {
        closest = days[index];
        closestDistance = distance;
      }
    }
    const id = closest.dataset.date;
    if (id !== selectedId) selectDay(id);
  }

  function animateWheelDestination(now) {
    if (!scroller.clientWidth) {
      wheelDestination = null;
      scrollAnimationFrame = 0;
      wheelFrameTime = 0;
      wheelPosition = null;
      return;
    }
    if (wheelDestination === null) {
      scrollAnimationFrame = 0;
      return;
    }
    const deltaTime = wheelFrameTime ? now - wheelFrameTime : 16;
    wheelFrameTime = now;
    const target = centeredScrollLeft(days[wheelDestination]);
    wheelPosition ??= scroller.scrollLeft;
    const difference = target - wheelPosition;
    const factor = 1 - Math.exp((-4 * deltaTime) / wheelDuration);
    wheelPosition += difference * factor;
    scroller.scrollLeft = wheelPosition;
    if (Math.abs(difference) <= 1) {
      scroller.scrollLeft = target;
      selectNearestToCenter();
      wheelDestination = null;
      wheelPosition = null;
      scrollAnimationFrame = 0;
      wheelFrameTime = 0;
      return;
    }
    selectNearestToCenter();
    scrollAnimationFrame = requestAnimationFrame(animateWheelDestination);
  }

  function startWheelAnimation() {
    if (reduceMotion.matches) {
      if (scrollAnimationFrame) cancelAnimationFrame(scrollAnimationFrame);
      scrollAnimationFrame = 0;
      wheelFrameTime = 0;
      scroller.scrollLeft = centeredScrollLeft(days[wheelDestination]);
      selectNearestToCenter();
      wheelDestination = null;
      return;
    }
    if (!scrollAnimationFrame) {
      wheelFrameTime = 0;
      scrollAnimationFrame = requestAnimationFrame(animateWheelDestination);
    }
  }

  function clearWheelDestination() {
    wheelDestination = null;
    if (scrollAnimationFrame) cancelAnimationFrame(scrollAnimationFrame);
    scrollAnimationFrame = 0;
    wheelFrameTime = 0;
    wheelPosition = null;
  }

  function moveWheelDestination(direction) {
    const now = performance.now();
    const elapsed = lastWheelAt ? now - lastWheelAt : 250;
    wheelDuration = Math.max(70, Math.min(250, elapsed * 1.5));
    lastWheelAt = now;
    if (wheelDestination === null) {
      if (scrollAnimationFrame) cancelAnimationFrame(scrollAnimationFrame);
      scrollAnimationFrame = 0;
      wheelFrameTime = 0;
      wheelDestination = dayIndex(selectedId);
      wheelPosition = scroller.scrollLeft;
    }
    wheelDestination = Math.max(0, Math.min(days.length - 1, wheelDestination + direction));
    startWheelAnimation();
  }

  function scrollToSelected(instant = false) {
    const selected = scroller.querySelector('.is-selected');
    if (!selected || !scroller.clientWidth) return;
    clearWheelDestination();
    const target = centeredScrollLeft(selected);
    if (instant || reduceMotion.matches) {
      scroller.scrollLeft = target;
      return;
    }
    const from = scroller.scrollLeft;
    let start;
    const step = (now) => {
      if (start === undefined) start = now;
      const t = Math.min(1, (now - start) / 250);
      const eased = t * t * (3 - 2 * t);
      scroller.scrollLeft = from + (target - from) * eased;
      if (t < 1) scrollAnimationFrame = requestAnimationFrame(step);
      else scrollAnimationFrame = 0;
    };
    scrollAnimationFrame = requestAnimationFrame(step);
  }

  const surface = root.closest('.notch-surface');
  const centerWhenSettled = () => {
    const animations = surface?.getAnimations() ?? [];
    if (animations.length) {
      Promise.allSettled(animations.map((animation) => animation.finished)).then(() =>
        scrollToSelected(true),
      );
    } else {
      scrollToSelected(true);
    }
  };
  const watchVisibility = (element) => {
    if (!element) return;
    new MutationObserver(() => {
      if (!element.hidden) requestAnimationFrame(centerWhenSettled);
      else clearWheelDestination();
    }).observe(element, { attributes: true, attributeFilter: ['hidden'] });
  };
  watchVisibility(root.closest('[data-dashboard-pane]'));
  watchVisibility(root.closest('[data-notch-panel]'));
  requestAnimationFrame(() => scrollToSelected(true));

  let wheelAccumulator = 0;
  let wheelIdleTimer = 0;
  scroller.addEventListener(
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
      moveWheelDestination(direction);
    },
    { passive: false },
  );

  let scrollQueued = false;
  let recenterTimer = 0;
  scroller.addEventListener('scroll', () => {
    clearTimeout(recenterTimer);
    recenterTimer = setTimeout(() => {
      const selected = scroller.querySelector('.is-selected');
      if (selected) {
        const target = centeredScrollLeft(selected);
        if (Math.abs(scroller.scrollLeft - target) > 2) scrollToSelected();
      }
    }, 180);
    if (scrollQueued || scrollAnimationFrame) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      if (scrollAnimationFrame) return;
      selectNearestToCenter();
    });
  });
});
