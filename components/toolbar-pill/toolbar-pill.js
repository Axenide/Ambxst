(() => {
  document.querySelectorAll('.toolbar-pill[data-separators]').forEach((pill) => {
    if (pill.dataset.separatorsReady) return;
    pill.dataset.separatorsReady = 'true';
    const buttons = [...pill.querySelectorAll(':scope > .toolbar-button')];
    buttons.forEach((button, index) => {
      if (!index) return;
      const divider = document.createElement('span');
      divider.className = 'toolbar-divider';
      divider.setAttribute('aria-hidden', 'true');
      button.before(divider);
    });
  });
})();
