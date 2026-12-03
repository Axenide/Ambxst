(() => {
  const notch = document.querySelector('[data-notch]');
  if (!notch) return;

  const trigger = notch.querySelector('[data-notch-open]');
  const collapsed = notch.querySelector('[data-notch-collapsed]');
  const expanded = notch.querySelector('[data-notch-expanded]');
  const surface = notch.querySelector('.notch-surface');
  const dismiss = document.querySelector('[data-notch-dismiss]');
  if (!trigger || !collapsed || !expanded || !surface || !dismiss) return;

  const finishClosing = () => {
    if (!notch.classList.contains('is-closing')) return;
    expanded.hidden = true;
    notch.classList.remove('is-closing');
  };

  surface.addEventListener('transitionend', (event) => {
    if (event.target === surface && event.propertyName === 'height') finishClosing();
  });

  surface.addEventListener('transitioncancel', (event) => {
    if (event.target === surface && event.propertyName === 'height') finishClosing();
  });

  const setExpanded = (isExpanded) => {
    notch.classList.toggle('is-expanded', isExpanded);
    notch.classList.toggle('is-closing', !isExpanded);
    trigger.setAttribute('aria-expanded', String(isExpanded));
    collapsed.hidden = isExpanded;
    expanded.hidden = false;
    dismiss.style.display = isExpanded ? 'block' : 'none';

    if (!isExpanded && getComputedStyle(surface).transitionDuration.split(',').every((duration) => parseFloat(duration) === 0)) {
      finishClosing();
    }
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
