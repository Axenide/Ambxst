document.querySelectorAll('[data-todo]').forEach((root) => {
  const add = root.querySelector('[data-todo-add]');
  const form = root.querySelector('[data-todo-form]');
  const input = root.querySelector('[data-todo-input]');
  const list = root.querySelector('[data-todo-list]');
  const template = root.querySelector('[data-todo-item]');

  function updateMask() {
    const maxScroll = Math.max(0, list.scrollHeight - list.clientHeight);
    list.classList.toggle('mask-fade-top', list.scrollTop > 1);
    list.classList.toggle('mask-fade-bottom', list.scrollTop < maxScroll - 1);
  }

  list.addEventListener('scroll', updateMask, { passive: true });
  updateMask();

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
    updateMask();
    closeEditor();
  });
});
