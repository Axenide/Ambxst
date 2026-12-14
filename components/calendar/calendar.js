document.querySelectorAll('[data-calendar]').forEach((root) => {

  const scroller = root.querySelector('[data-calendar-days]');
  const message = root.querySelector('[data-calendar-message]');
  const weekdayNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const events = {
    '2024-06-26': 'Design catch-up · 10:30',
    '2024-06-27': 'Team lunch · 13:00',
    '2024-06-28': 'Release review · 16:00',
    '2024-07-01': 'Planning · 09:00',
  };
  const todayId = '2024-06-28';
  let selectedId = '2024-06-29';

  const isoId = (date) =>
    `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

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
    message.textContent = events[selectedId] ?? 'Nothing for today';
  }

  render();

  function selectDay(id, scroll = false) {
    selectedId = id;
    scroller.querySelectorAll('.calendar-day').forEach((button) => {
      const isSelected = button.dataset.date === id;
      button.classList.toggle('is-selected', isSelected);
      button.querySelector('.calendar-weekday').textContent = isSelected
        ? weekdayNames[Number(button.dataset.weekday)]
        : weekdayNames[Number(button.dataset.weekday)][0];
      if (isSelected) button.setAttribute('aria-current', 'date');
      else button.removeAttribute('aria-current');
    });
    message.textContent = events[id] ?? 'Nothing for today';
    if (scroll) scrollToSelected();
  }

  function scrollToSelected() {
    const selected = scroller.querySelector('.is-selected');
    if (selected && scroller.clientWidth) {
      scroller.scrollTo({
        left: selected.offsetLeft - (scroller.clientWidth - selected.offsetWidth) / 2,
        behavior: 'smooth',
      });
    }
  }

  const watchVisibility = (element) => {
    if (!element) return;
    new MutationObserver(() => {
      if (!element.hidden) requestAnimationFrame(scrollToSelected);
    }).observe(element, { attributes: true, attributeFilter: ['hidden'] });
  };
  watchVisibility(root.closest('[data-dashboard-pane]'));
  watchVisibility(root.closest('[data-notch-panel]'));
  requestAnimationFrame(scrollToSelected);

  scroller.addEventListener(
    'wheel',
    (event) => {
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      event.preventDefault();
      scroller.scrollBy({ left: delta, behavior: 'smooth' });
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
        const target = selected.offsetLeft - (scroller.clientWidth - selected.offsetWidth) / 2;
        if (Math.abs(scroller.scrollLeft - target) > 2) scrollToSelected();
      }
    }, 180);
    if (scrollQueued) return;
    scrollQueued = true;
    requestAnimationFrame(() => {
      scrollQueued = false;
      const center = scroller.scrollLeft + scroller.clientWidth / 2;
      let closestId = selectedId;
      let closestDistance = Infinity;
      scroller.querySelectorAll('.calendar-day').forEach((day) => {
        const distance = Math.abs(day.offsetLeft + day.offsetWidth / 2 - center);
        if (distance < closestDistance) {
          closestDistance = distance;
          closestId = day.dataset.date;
        }
      });
      if (closestId !== selectedId) selectDay(closestId);
    });
  });
});
