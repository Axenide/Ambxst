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

  const finishOpening = () => {
    if (notch.classList.contains('is-expanded')) collapsed.hidden = true;
  };

  const hasTransition = (element) =>
    getComputedStyle(element).transitionDuration.split(',').some((duration) => parseFloat(duration) > 0);

  surface.addEventListener('transitionend', (event) => {
    if (event.target === surface && event.propertyName === 'height') finishClosing();
  });

  surface.addEventListener('transitioncancel', (event) => {
    if (event.target === surface && event.propertyName === 'height') finishClosing();
  });

  collapsed.addEventListener('transitionend', (event) => {
    if (event.target === collapsed && event.propertyName === 'opacity') finishOpening();
  });

  const setExpanded = (isExpanded) => {
    collapsed.hidden = false;
    expanded.hidden = false;
    collapsed.inert = isExpanded;
    expanded.inert = !isExpanded;
    if (isExpanded) expanded.offsetWidth;
    else collapsed.offsetWidth;

    notch.classList.toggle('is-expanded', isExpanded);
    notch.classList.toggle('is-closing', !isExpanded);
    trigger.setAttribute('aria-expanded', String(isExpanded));
    dismiss.style.display = isExpanded ? 'block' : 'none';

    if (isExpanded && !hasTransition(collapsed)) finishOpening();
    if (!isExpanded && !hasTransition(surface)) finishClosing();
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
