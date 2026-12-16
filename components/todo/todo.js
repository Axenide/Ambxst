document.querySelectorAll('[data-todo]').forEach((root) => {
  const add = root.querySelector('[data-todo-add]');
  const form = root.querySelector('[data-todo-form]');
  const input = root.querySelector('[data-todo-input]');
  const list = root.querySelector('[data-todo-list]');
  const template = root.querySelector('[data-todo-item]');

  function updateMask() {
    const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
    const fadeTop = Math.min(24, Math.max(0, list.scrollTop));
    const fadeBottom = Math.min(24, Math.max(0, maxScroll - list.scrollTop));
    list.style.setProperty('--fade-top', `${fadeTop}px`);
    list.style.setProperty('--fade-bottom', `${fadeBottom}px`);
  }

  list.addEventListener('scroll', updateMask, { passive: true });
  updateMask();

  let wheelTarget = null;
  let wheelTimer = 0;
  let wheelFrame = 0;
  list.addEventListener(
    'wheel',
    (event) => {
      const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
      if (!delta) return;
      const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
      if (maxScroll <= 0) return;
      event.preventDefault();
      const unit = event.deltaMode === 1 ? 32 : event.deltaMode === 2 ? list.clientHeight : 1;
      const capped = Math.max(-32, Math.min(32, delta * unit));
      const base = wheelTarget ?? list.scrollTop;
      const target = Math.max(0, Math.min(maxScroll, base + capped));
      wheelTarget = target;
      const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduced) {
        list.scrollTop = target;
      } else if (!wheelFrame) {
        let last = performance.now();
        const step = (now) => {
          wheelFrame = 0;
          const dt = Math.min(100, now - last);
          last = now;
          const currentTarget = wheelTarget;
          if (currentTarget === null) return;
          const currentTop = list.scrollTop;
          const diff = currentTarget - currentTop;
          if (Math.abs(diff) <= 2) {
            list.scrollTop = currentTarget;
            wheelTarget = null;
            return;
          }
          list.scrollTop = currentTop + diff * (1 - Math.exp(-dt / 60));
          if (Math.abs(diff) <= 6 && list.scrollTop === currentTop) {
            list.scrollTop = currentTarget;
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

  function closeEditor() {
    form.reset();
    form.hidden = true;
    add.classList.remove('is-editing');
    add.focus({ preventScroll: true });
  }

  add.addEventListener('click', () => {
    add.classList.add('is-editing');
    form.hidden = false;
    input.focus({ preventScroll: true });
  });

  input.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || event.isComposing) return;
    event.stopPropagation();
    closeEditor();
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const task = input.value.trim();
    if (!task) return;

    const item = template.content.firstElementChild.cloneNode(true);
    item.querySelector('[data-todo-text]').textContent = task;
    const remove = item.querySelector('[data-todo-delete]');
    remove.setAttribute('aria-label', `Delete task: ${task}`);
    remove.addEventListener('click', () => {
      const neighbor = item.nextElementSibling ?? item.previousElementSibling;
      item.remove();
      updateMask();
      const nextFocus = neighbor?.querySelector('[data-todo-check]') ?? (form.hidden ? add : input);
      nextFocus.focus();
    });

    list.append(item);
    list.scrollTop = list.scrollHeight;
    wheelTarget = null;
    clearTimeout(wheelTimer);
    cancelAnimationFrame(wheelFrame);
    wheelFrame = 0;
    updateMask();
    closeEditor();
  });
});
