(() => {
  const notch = document.querySelector('[data-notch]');
  if (!notch) return;

  const trigger = notch.querySelector('[data-notch-open]');
  const collapsed = notch.querySelector('[data-notch-collapsed]');
  const expanded = notch.querySelector('[data-notch-expanded]');
  const dismiss = document.querySelector('[data-notch-dismiss]');
  if (!trigger || !collapsed || !expanded || !dismiss) return;

  const setExpanded = (isExpanded) => {
    notch.classList.toggle('is-expanded', isExpanded);
    trigger.setAttribute('aria-expanded', String(isExpanded));
    collapsed.hidden = isExpanded;
    expanded.hidden = !isExpanded;
    dismiss.style.display = isExpanded ? 'block' : 'none';
  };

  trigger.addEventListener('click', () => {
    setExpanded(true);
    expanded.focus({ preventScroll: true });
  });

  dismiss.addEventListener('click', () => setExpanded(false));

  document.addEventListener('keydown', (event) => {
    if (event.key !== 'Escape' || trigger.getAttribute('aria-expanded') !== 'true') return;
    setExpanded(false);
    trigger.focus({ preventScroll: true });
  });
})();
