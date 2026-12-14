(() => {
  const root = document.querySelector('.music-card');
  if (!root) return;
  let startWave = () => {};
  const positionBar = root.querySelector('[data-position-bar]');
  const positionCurrent = root.querySelector('[data-position-current]');
  if (positionBar) {
    const duration = 204;
    let value = 0.34;
    let dragging = false;
    const formatTime = (seconds) => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    const waveSvg = positionBar.querySelector('[data-position-wave]');
    const wavePath = waveSvg?.querySelector('path');
    const waveCard = root;
    const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
    const wavePeriod = 28;
    let amplitude = 1;
    let phase = 0;
    let waveFrame = 0;
    let lastWaveTime = 0;
    function renderWave() {
      if (!waveSvg || !wavePath) return;
      const width = positionBar.clientWidth;
      if (!width) return;
      const fillWidth = Math.max(0, Math.round(width * value) - 8);
      waveSvg.setAttribute('viewBox', `0 0 ${fillWidth} 12`);
      const waveY = (x) => 6 - 4 * amplitude * Math.sin(((x - phase) / wavePeriod) * Math.PI * 2);
      const waveSlope = (x) => -4 * amplitude * Math.cos(((x - phase) / wavePeriod) * Math.PI * 2) * ((Math.PI * 2) / wavePeriod);
      let d = `M0 ${waveY(0).toFixed(2)}`;
      for (let x0 = 0; x0 < fillWidth; x0 += wavePeriod / 4) {
        const x1 = Math.min(fillWidth, x0 + wavePeriod / 4);
        const dx = x1 - x0;
        const c1x = x0 + dx / 3;
        const c1y = waveY(x0) + (waveSlope(x0) * dx) / 3;
        const c2x = x1 - dx / 3;
        const c2y = waveY(x1) - (waveSlope(x1) * dx) / 3;
        d += ` C${c1x.toFixed(2)} ${c1y.toFixed(2)} ${c2x.toFixed(2)} ${c2y.toFixed(2)} ${x1} ${waveY(x1).toFixed(2)}`;
      }
      wavePath.setAttribute('d', d);
    }
    function tickWave(timestamp) {
      const dt = Math.min(50, timestamp - (lastWaveTime || timestamp));
      lastWaveTime = timestamp;
      const playing = waveCard?.dataset.playing !== 'false';
      if (reduceMotion.matches) {
        amplitude = playing ? 1 : 0;
      } else {
        if (playing) phase += dt * 0.018;
        const target = playing ? 1 : 0;
        amplitude += (target - amplitude) * (1 - Math.exp(-dt / 80));
        if (Math.abs(target - amplitude) < 0.002) amplitude = target;
      }
      renderWave();
      if (playing || amplitude > 0 || dragging) waveFrame = requestAnimationFrame(tickWave);
      else waveFrame = 0;
    }
    startWave = () => {
      if (!waveFrame) waveFrame = requestAnimationFrame(tickWave);
    };
    addEventListener('resize', () => {
      renderWave();
      startWave();
    });
    const renderPosition = () => {
      const percent = Math.round(value * 100);
      positionBar.style.setProperty('--position', `${percent}%`);
      positionBar.setAttribute('aria-valuenow', String(percent));
      positionBar.setAttribute('aria-valuetext', `${formatTime(Math.round(value * duration))} of ${formatTime(duration)}`);
      if (positionCurrent) positionCurrent.textContent = formatTime(Math.round(value * duration));
      renderWave();
      startWave();
    };
    const setFromPointer = (event) => {
      const rect = positionBar.getBoundingClientRect();
      value = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
      renderPosition();
    };
    positionBar.addEventListener('pointerdown', (event) => {
      dragging = true;
      positionBar.classList.add('is-dragging');
      positionBar.setPointerCapture(event.pointerId);
      setFromPointer(event);
    });
    positionBar.addEventListener('pointermove', (event) => {
      if (dragging) setFromPointer(event);
    });
    const endDrag = () => {
      dragging = false;
      positionBar.classList.remove('is-dragging');
    };
    positionBar.addEventListener('pointerup', endDrag);
    positionBar.addEventListener('pointercancel', endDrag);
    positionBar.addEventListener('keydown', (event) => {
      if (event.key === 'ArrowRight') value = Math.min(1, value + 0.05);
      else if (event.key === 'ArrowLeft') value = Math.max(0, value - 0.05);
      else if (event.key === 'Home') value = 0;
      else if (event.key === 'End') value = 1;
      else return;
      event.preventDefault();
      renderPosition();
    });
    renderPosition();
  }

  const playButton = root.querySelector('[data-play-button]');
  const musicCard = root;
  playButton?.addEventListener('click', () => {
    const playing = musicCard.dataset.playing !== 'false';
    musicCard.dataset.playing = String(!playing);
    playButton.setAttribute('aria-pressed', String(!playing));
    playButton.setAttribute('aria-label', !playing ? 'Pause' : 'Play');
    startWave();
  });

  const modeButton = root.querySelector('[data-mode-button]');
  const playbackModes = [
    { id: 'off', label: 'Playback mode off' },
    { id: 'shuffle', label: 'Shuffle on' },
    { id: 'all', label: 'Repeat all' },
    { id: 'one', label: 'Repeat one' },
  ];
  modeButton?.addEventListener('click', () => {
    const current = playbackModes.findIndex((mode) => mode.id === modeButton.dataset.state);
    const next = playbackModes[(current + 1) % playbackModes.length];
    modeButton.dataset.state = next.id;
    modeButton.setAttribute('aria-pressed', String(next.id !== 'off'));
    modeButton.setAttribute('aria-label', next.label);
  });

})();
