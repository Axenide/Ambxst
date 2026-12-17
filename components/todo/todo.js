document.querySelectorAll('[data-todo]').forEach((root) => {
  const add = root.querySelector('[data-todo-add]');
  const form = root.querySelector('[data-todo-form]');
  const input = root.querySelector('[data-todo-input]');
  const list = root.querySelector('[data-todo-list]');
  const template = root.querySelector('[data-todo-item]');

  function updateMask() {
    if (!list.clientHeight) return;
    const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
    const fadeTop = Math.min(24, Math.max(0, list.scrollTop));
    const fadeBottom = Math.min(24, Math.max(0, maxScroll - list.scrollTop));
    list.style.setProperty('--fade-top', `${fadeTop}px`);
    list.style.setProperty('--fade-bottom', `${fadeBottom}px`);
  }

  list.addEventListener(
    'scroll',
    () => {
      updateMask();
      scheduleRenderTodoWindow();
    },
    { passive: true },
  );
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

  const tasks = [
    'Work on AXTML',
    'Connect to axctl',
    'Apply RSI to ax0',
    'Research how to calm down an AI that gained self-awareness and went rogue',
    'Buy eggs',
  ].map((text) => ({ text, done: false, height: null }));
  const rendered = new Map();
  const topSpacer = document.createElement('li');
  const bottomSpacer = document.createElement('li');
  for (const spacer of [topSpacer, bottomSpacer]) {
    spacer.className = 'todo-spacer';
    spacer.setAttribute('aria-hidden', 'true');
  }
  list.append(topSpacer, bottomSpacer);
  const renderOverscan = 96;

  function estimatedHeight(task) {
    if (task.height) return task.height;
    const charsPerLine = Math.max(8, Math.floor((list.clientWidth - 53) / 7));
    const lines = Math.max(1, Math.ceil(task.text.length / charsPerLine));
    return Math.max(32, 12.5 + lines * 17);
  }

  function deleteTask(task) {
    const index = tasks.indexOf(task);
    if (index < 0) return;
    tasks.splice(index, 1);
    rendered.get(task)?.remove();
    rendered.delete(task);
    renderTodoWindow();
    const neighbor = tasks[index] ?? tasks[index - 1];
    const neighborItem = neighbor ? rendered.get(neighbor) : null;
    (neighborItem?.querySelector('[data-todo-check]') ?? (form.hidden ? add : input)).focus();
    updateMask();
  }

  function createRow(task) {
    const item = template.content.firstElementChild.cloneNode(true);
    item.querySelector('[data-todo-text]').textContent = task.text;
    const check = item.querySelector('[data-todo-check]');
    check.checked = task.done;
    check.addEventListener('change', () => {
      task.done = check.checked;
    });
    const remove = item.querySelector('[data-todo-delete]');
    remove.setAttribute('aria-label', `Delete task: ${task.text}`);
    remove.addEventListener('click', () => deleteTask(task));
    return item;
  }

  function renderTodoWindow() {
    const viewHeight = list.clientHeight;
    if (!viewHeight && rendered.size) return;
    for (let pass = 0; pass < 3; pass += 1) {
      const heights = tasks.map(estimatedHeight);
      const offsets = [];
      let total = 0;
      for (const height of heights) {
        offsets.push(total);
        total += height;
      }
      let first = 0;
      let last = tasks.length - 1;
      if (viewHeight > 0) {
        const startPx = Math.max(0, list.scrollTop - renderOverscan);
        const endPx = list.scrollTop + viewHeight + renderOverscan;
        first = heights.findIndex((height, index) => offsets[index] + height > startPx);
        if (first < 0) first = tasks.length;
        const end = heights.findIndex((height, index) => offsets[index] >= endPx);
        last = (end < 0 ? tasks.length : end) - 1;
        if (last < first - 1) last = first - 1;
      }
      const desired = new Set(tasks.slice(first, last + 1));
      for (const [task, element] of rendered) {
        if (!desired.has(task)) {
          element.remove();
          rendered.delete(task);
        }
      }
      let anchor = bottomSpacer;
      let changed = false;
      for (let index = last; index >= first; index -= 1) {
        const task = tasks[index];
        let element = rendered.get(task);
        if (!element) {
          element = createRow(task);
          rendered.set(task, element);
        }
        if (element.nextSibling !== anchor) list.insertBefore(element, anchor);
        anchor = element;
        if (element.offsetHeight && task.height !== element.offsetHeight) {
          task.height = element.offsetHeight;
          changed = true;
        }
      }
      const hasRange = last >= first;
      topSpacer.style.height = `${hasRange ? offsets[first] : total}px`;
      bottomSpacer.style.height = `${hasRange ? total - (offsets[last] + heights[last]) : 0}px`;
      if (!changed) break;
    }
  }

  let renderFrame = 0;
  function scheduleRenderTodoWindow() {
    if (renderFrame) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = 0;
      renderTodoWindow();
    });
  }

  if ('ResizeObserver' in window) {
    new ResizeObserver(() => renderTodoWindow()).observe(list);
  }

  function resizeInput() {
    input.style.height = 'auto';
    const maxHeight = Math.max(0, root.clientHeight - 12);
    input.style.height = `${Math.min(input.scrollHeight, maxHeight)}px`;
  }

  function closeEditor() {
    form.reset();
    input.style.height = '';
    form.hidden = true;
    add.classList.remove('is-editing');
    add.focus({ preventScroll: true });
  }

  add.addEventListener('click', () => {
    add.classList.add('is-editing');
    form.hidden = false;
    resizeInput();
    input.focus({ preventScroll: true });
  });

  input.addEventListener('input', resizeInput);

  input.addEventListener('keydown', (event) => {
    if (event.isComposing) return;
    if (event.key === 'Escape') {
      event.stopPropagation();
      closeEditor();
    } else if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const task = input.value.trim();
    if (!task) return;

    tasks.push({ text: task, done: false, height: null });
    renderTodoWindow();
    list.scrollTop = list.scrollHeight;
    renderTodoWindow();
    wheelTarget = null;
    clearTimeout(wheelTimer);
    cancelAnimationFrame(wheelFrame);
    wheelFrame = 0;
    updateMask();
    closeEditor();
  });

  renderTodoWindow();
  updateMask();

  document.addEventListener('ambxst:dashboard-leave', () => {
    list.scrollTop = 0;
    renderTodoWindow();
    wheelTarget = null;
    clearTimeout(wheelTimer);
    cancelAnimationFrame(wheelFrame);
    wheelFrame = 0;
    updateMask();
  });
});
