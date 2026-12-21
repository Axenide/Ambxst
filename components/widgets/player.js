(() => {
  const root = document.querySelector('.music-card');
  if (!root) return;
  const positionBar = root.querySelector('[data-position-bar]');
  const positionCurrent = root.querySelector('[data-position-current]');
  const positionTotal = root.querySelector('[data-position-total]');
  const playButton = root.querySelector('[data-play-button]');
  const previousButton = root.querySelector('[data-previous-button]');
  const nextButton = root.querySelector('[data-next-button]');
  const modeButton = root.querySelector('[data-mode-button]');
  const sourceButton = root.querySelector('[data-cycle-player]');
  const titleEl = root.querySelector('[data-track-title]');
  const albumEl = root.querySelector('[data-track-album]');
  const artistEl = root.querySelector('[data-track-artist]');
  const artEl = root.querySelector('.album-art');
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');

  let selectedPlayer = null;
  let hasPlayer = false;
  let duration = 0;
  let basePosition = 0;
  let baseTimestamp = performance.now();
  let scrubPosition = null;
  let currentTrackId = null;
  let currentArtUrl = '';
  let canSeek = true;
  let pollPromise = null;
  const LAST_PLAYER_KEY = 'ambxst:last-player';
  let persistedPlayer = null;
  try {
    persistedPlayer = localStorage.getItem(LAST_PLAYER_KEY);
  } catch {}
  let missingPolls = 0;
  // Fallbacks chosen while this restore is pending stay unpersisted until the deadline.
  const STARTUP_RESTORE_MS = 5000;
  let pendingRestorePlayer = persistedPlayer;
  let startupRestoreDeadline = 0;
  const persistSelectedPlayer = () => {
    persistedPlayer = selectedPlayer;
    try {
      if (selectedPlayer) localStorage.setItem(LAST_PLAYER_KEY, selectedPlayer);
    } catch {}
  };

  const mediaRequest = async (method, params = {}) => {
    if (!window.axctlRequest) throw new Error('axctl unavailable');
    return window.axctlRequest(method, params);
  };
  const formatTime = (seconds) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
  const isPlaying = () => root.dataset.playing === 'true';
  const currentSeconds = () => {
    if (scrubPosition !== null) return scrubPosition;
    const position = basePosition + (isPlaying() ? Math.max(0, performance.now() - baseTimestamp) / 1000 : 0);
    return duration > 0 ? Math.min(duration, position) : position;
  };

  const waveSvg = positionBar?.querySelector('[data-position-wave]');
  const wavePath = waveSvg?.querySelector('path');
  const wavePeriod = 28;
  let amplitude = 1;
  let phase = 0;
  let waveFrame = 0;
  let lastWaveTime = 0;
  function renderWave() {
    if (!waveSvg || !wavePath || !positionBar) return;
    const width = positionBar.clientWidth;
    if (!width) return;
    const value = duration > 0 ? currentSeconds() / duration : 0;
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
    const playing = isPlaying();
    if (reduceMotion.matches) {
      amplitude = playing ? 1 : 0;
    } else {
      if (playing) phase += dt * 0.018;
      const target = playing ? 1 : 0;
      amplitude += (target - amplitude) * (1 - Math.exp(-dt / 80));
      if (Math.abs(target - amplitude) < 0.002) amplitude = target;
    }
    renderPosition();
    if (playing || amplitude > 0) waveFrame = requestAnimationFrame(tickWave);
    else waveFrame = 0;
  }
  const startWave = () => {
    if (!waveFrame) waveFrame = requestAnimationFrame(tickWave);
  };
  function renderPosition() {
    if (!positionBar) return;
    const seconds = currentSeconds();
    const percent = duration > 0 ? Math.round((seconds / duration) * 100) : 0;
    positionBar.style.setProperty('--position', `${percent}%`);
    positionBar.setAttribute('aria-valuenow', String(percent));
    positionBar.setAttribute('aria-valuetext', `${formatTime(seconds)} of ${formatTime(duration)}`);
    if (positionCurrent) positionCurrent.textContent = formatTime(seconds);
    if (positionTotal) positionTotal.textContent = formatTime(duration);
    renderWave();
    startWave();
  }

  function applyCapabilities(info) {
    if (!info) return;
    const previous = info.canGoPrevious ?? info.CanGoPrevious;
    const next = info.canGoNext ?? info.CanGoNext;
    const play = info.canPlay ?? info.CanPlay;
    const pause = info.canPause ?? info.CanPause;
    const seek = info.canSeek ?? info.CanSeek;
    if (previous !== undefined && previousButton) previousButton.disabled = previous !== true;
    if (next !== undefined && nextButton) nextButton.disabled = next !== true;
    if (playButton && (play !== undefined || pause !== undefined)) {
      const relevant = isPlaying() ? pause ?? play : play ?? pause;
      if (relevant !== undefined) playButton.disabled = relevant !== true;
    }
    if (seek !== undefined) canSeek = seek === true;
  }

  const seekTo = async (seconds) => {
    if (!selectedPlayer || !canSeek) return;
    const target = duration > 0 ? Math.min(duration, Math.max(0, seconds)) : Math.max(0, seconds);
    basePosition = target;
    baseTimestamp = performance.now();
    renderPosition();
    try {
      await mediaRequest('Media.Position', { player: selectedPlayer, value: String(Math.round(target)) });
    } catch {}
  };

  let dragging = false;
  const scrubFromPointer = (event) => {
    const rect = positionBar.getBoundingClientRect();
    const fraction = Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width));
    scrubPosition = duration > 0 ? fraction * duration : 0;
    renderPosition();
  };
  positionBar?.addEventListener('pointerdown', (event) => {
    if (!selectedPlayer || !canSeek) return;
    dragging = true;
    positionBar.classList.add('is-dragging');
    positionBar.setPointerCapture(event.pointerId);
    scrubFromPointer(event);
  });
  positionBar?.addEventListener('pointermove', (event) => {
    if (dragging) scrubFromPointer(event);
  });
  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    positionBar.classList.remove('is-dragging');
    const target = scrubPosition;
    scrubPosition = null;
    if (target !== null) seekTo(target);
    else renderPosition();
  };
  positionBar?.addEventListener('pointerup', endDrag);
  positionBar?.addEventListener('pointercancel', endDrag);
  positionBar?.addEventListener('keydown', (event) => {
    if (!selectedPlayer || !canSeek) return;
    if (event.key === 'ArrowRight') seekTo(currentSeconds() + 5);
    else if (event.key === 'ArrowLeft') seekTo(currentSeconds() - 5);
    else if (event.key === 'Home') seekTo(0);
    else if (event.key === 'End') seekTo(duration);
    else return;
    event.preventDefault();
  });

  const setControlsEnabled = (enabled) => {
    for (const button of [playButton, previousButton, nextButton, modeButton, sourceButton]) {
      if (button) button.disabled = !enabled;
    }
    if (positionBar) positionBar.tabIndex = enabled ? 0 : -1;
  };

  const isDashboardVisible = () => {
    const expanded = document.querySelector('[data-notch-expanded]');
    const pane = root.closest('[data-dashboard-pane]');
    return !expanded?.hidden && !!pane && !pane.hidden && !document.hidden;
  };
  function setWidgetVisible(visible) {
    if (visible === hasPlayer) return;
    hasPlayer = visible;
    root.hidden = !visible;
    root.classList.remove('is-appearing');
    if (visible && isDashboardVisible()) {
      void root.offsetWidth;
      root.classList.add('is-appearing');
    }
  }
  root.addEventListener('animationend', () => root.classList.remove('is-appearing'));

  function updateArt(url) {
    const next = url || '';
    if (next === currentArtUrl) return;
    currentArtUrl = next;
    artEl?.querySelectorAll('.player-art-img').forEach((img) => img.remove());
    if (!next || !artEl) return;
    const img = document.createElement('img');
    img.className = 'player-art-img';
    img.alt = '';
    if (next.startsWith('file://')) {
      const path = next.slice('file://'.length);
      if (!path.startsWith('/')) return;
      img.dataset.iconPath = path;
      artEl.append(img);
      if (window.loadAppIcon) window.loadAppIcon(img);
      else img.src = next;
      return;
    }
    img.addEventListener('load', () => img.classList.add('is-loaded'));
    img.addEventListener('error', () => img.remove());
    img.src = next;
    artEl.append(img);
  }

  const modeLabels = { off: 'Playback mode off', shuffle: 'Shuffle on', all: 'Repeat all', one: 'Repeat one' };
  function applyMode(loop, shuffle) {
    if (!modeButton) return;
    const state = loop === 'Track' ? 'one' : loop === 'Playlist' ? 'all' : shuffle ? 'shuffle' : 'off';
    modeButton.dataset.state = state;
    modeButton.setAttribute('aria-pressed', String(state !== 'off'));
    modeButton.setAttribute('aria-label', modeLabels[state]);
  }
  async function refreshMode() {
    if (!selectedPlayer || !modeButton) return;
    const player = selectedPlayer;
    const [shuffleResult, loopResult] = await Promise.allSettled([
      mediaRequest('Media.Shuffle', { player }),
      mediaRequest('Media.Loop', { player }),
    ]);
    if (selectedPlayer !== player) return;
    const shuffle = shuffleResult.status === 'fulfilled' && shuffleResult.value === true;
    const loop = loopResult.status === 'fulfilled' ? loopResult.value : 'None';
    applyMode(loop, shuffle);
  }
  modeButton?.addEventListener('click', async () => {
    if (!selectedPlayer) return;
    const desiredByState = {
      off: { shuffle: false, loop: 'None' },
      shuffle: { shuffle: true, loop: 'None' },
      all: { shuffle: false, loop: 'Playlist' },
      one: { shuffle: false, loop: 'Track' },
    };
    const order = ['off', 'shuffle', 'all', 'one'];
    const current = order.indexOf(modeButton.dataset.state || 'off');
    const desired = desiredByState[order[(current + 1) % order.length]];
    await Promise.allSettled([
      mediaRequest('Media.Shuffle', { player: selectedPlayer, value: desired.shuffle ? 'On' : 'Off' }),
      mediaRequest('Media.Loop', { player: selectedPlayer, value: desired.loop }),
    ]);
    refreshMode();
  });

  function applyStatus(status) {
    const playing = status === 'Playing';
    root.dataset.playing = String(playing);
    playButton?.setAttribute('aria-pressed', String(playing));
    playButton?.setAttribute('aria-label', playing ? 'Pause' : 'Play');
  }

  function applyMetadata(metadata) {
    const title = typeof metadata?.['xesam:title'] === 'string' ? metadata['xesam:title'] : '';
    const artistValue = metadata?.['xesam:artist'];
    const artist = Array.isArray(artistValue) ? artistValue.join(', ') : typeof artistValue === 'string' ? artistValue : '';
    const album = typeof metadata?.['xesam:album'] === 'string' ? metadata['xesam:album'] : '';
    duration = (Number(metadata?.['mpris:length']) || 0) / 1e6;
    const artUrl = typeof metadata?.['mpris:artUrl'] === 'string' ? metadata['mpris:artUrl'] : '';
    const trackSignature = [metadata?.['mpris:trackid'] || '', title, artist, album, duration, artUrl].join('|');
    if (trackSignature === currentTrackId) return;
    currentTrackId = trackSignature;
    if (titleEl) titleEl.textContent = title || 'Unknown title';
    if (albumEl) albumEl.textContent = album;
    if (artistEl) artistEl.textContent = artist;
    updateArt(artUrl);
    refreshMode();
    renderPosition();
  }

  sourceButton?.addEventListener('click', async () => {
    if (!selectedPlayer) return;
    try {
      const names = await mediaRequest('Media.List');
      if (!Array.isArray(names) || !names.length) return;
      selectedPlayer = names[(names.indexOf(selectedPlayer) + 1) % names.length];
      missingPolls = 0;
      pendingRestorePlayer = null;
      persistSelectedPlayer();
    } catch {
      return;
    }
    pollPlayer(true);
  });

  function applyNoPlayer() {
    selectedPlayer = null;
    missingPolls = 0;
    currentTrackId = null;
    duration = 0;
    basePosition = 0;
    baseTimestamp = performance.now();
    scrubPosition = null;
    root.dataset.playing = 'false';
    playButton?.setAttribute('aria-pressed', 'false');
    playButton?.setAttribute('aria-label', 'Play');
    if (titleEl) titleEl.textContent = 'Nothing playing';
    if (albumEl) albumEl.textContent = '';
    if (artistEl) artistEl.textContent = '';
    updateArt('');
    if (modeButton) {
      modeButton.dataset.state = 'off';
      modeButton.setAttribute('aria-pressed', 'false');
      modeButton.setAttribute('aria-label', modeLabels.off);
    }
    setControlsEnabled(false);
    setWidgetVisible(false);
    renderPosition();
  }

  playButton?.addEventListener('click', async () => {
    if (!selectedPlayer) return;
    applyStatus(isPlaying() ? 'Paused' : 'Playing');
    try {
      await mediaRequest('Media.PlayPause', { player: selectedPlayer });
    } catch {}
    pollPlayer(true);
  });
  previousButton?.addEventListener('click', async () => {
    if (!selectedPlayer) return;
    try {
      await mediaRequest('Media.Previous', { player: selectedPlayer });
    } catch {}
    pollPlayer(true);
    setTimeout(() => pollPlayer(), 350);
  });
  nextButton?.addEventListener('click', async () => {
    if (!selectedPlayer) return;
    try {
      await mediaRequest('Media.Next', { player: selectedPlayer });
    } catch {}
    pollPlayer(true);
    setTimeout(() => pollPlayer(), 350);
  });

  function pollPlayer(force = false) {
    if (pollPromise && !force) return pollPromise;
    if (pollPromise) return pollPromise.catch(() => {}).then(() => pollPlayer());
    pollPromise = (async () => {
      try {
        const names = await mediaRequest('Media.List');
        if (!Array.isArray(names) || !names.length) {
          applyNoPlayer();
          return;
        }
        const statuses = await Promise.allSettled(names.map((player) => mediaRequest('Media.Status', { player })));
        const statusOf = (player) => {
          const result = statuses[names.indexOf(player)];
          return result.status === 'fulfilled' ? result.value : null;
        };
        let chosen = null;
        let persistChosen = false;
        if (pendingRestorePlayer && !startupRestoreDeadline) {
          startupRestoreDeadline = performance.now() + STARTUP_RESTORE_MS;
        }
        const restoreExpired = pendingRestorePlayer && performance.now() >= startupRestoreDeadline;
        if (pendingRestorePlayer && names.includes(pendingRestorePlayer)) {
          chosen = pendingRestorePlayer;
          pendingRestorePlayer = null;
          persistChosen = true;
          missingPolls = 0;
        } else if (selectedPlayer && names.includes(selectedPlayer)) {
          chosen = selectedPlayer;
          missingPolls = 0;
          if (restoreExpired) {
            pendingRestorePlayer = null;
            persistChosen = true;
          }
        } else if (selectedPlayer && missingPolls < 2) {
          missingPolls += 1;
          return;
        }
        if (!chosen) {
          missingPolls = 0;
          if (restoreExpired) pendingRestorePlayer = null;
          if (!pendingRestorePlayer && persistedPlayer && names.includes(persistedPlayer)) {
            chosen = persistedPlayer;
          } else {
            const playingIndex = statuses.findIndex((result) => result.status === 'fulfilled' && result.value === 'Playing');
            chosen = playingIndex >= 0 ? names[playingIndex] : names[0];
          }
          persistChosen = !pendingRestorePlayer;
        }
        if (chosen !== selectedPlayer || persistChosen) {
          selectedPlayer = chosen;
          if (persistChosen) persistSelectedPlayer();
        }
        const [metadataResult, positionResult, infoResult] = await Promise.allSettled([
          mediaRequest('Media.Metadata', { player: chosen }),
          mediaRequest('Media.Position', { player: chosen }),
          mediaRequest('Media.Info', { player: chosen }),
        ]);
        if (selectedPlayer !== chosen) return;
        const status = statusOf(chosen);
        if (status) applyStatus(status);
        if (metadataResult.status === 'fulfilled') applyMetadata(metadataResult.value);
        if (positionResult.status === 'fulfilled' && typeof positionResult.value === 'number') {
          basePosition = positionResult.value;
          baseTimestamp = performance.now();
        }
        setControlsEnabled(true);
        if (infoResult.status === 'fulfilled') applyCapabilities(infoResult.value);
        setWidgetVisible(true);
        renderPosition();
      } catch {
        // Keep the last state; the next poll retries.
      } finally {
        pollPromise = null;
      }
    })();
    return pollPromise;
  }

  window.addEventListener('axctl:media-event', (event) => {
    const message = event.detail || {};
    const params = message.params || {};
    const player = params.player;
    if (message.method === 'Event.MediaSeeked') {
      if (player === selectedPlayer && typeof params.position === 'number') {
        basePosition = params.position;
        baseTimestamp = performance.now();
        renderPosition();
      }
      return;
    }
    if (message.method === 'Event.MediaPlayerChanged' && player === selectedPlayer) {
      const changed = params.changed;
      if (changed?.PlaybackStatus) applyStatus(changed.PlaybackStatus);
      if (changed?.Metadata) applyMetadata(changed.Metadata);
      if (changed?.LoopStatus !== undefined || changed?.Shuffle !== undefined) {
        applyMode(changed.LoopStatus || 'None', changed.Shuffle === true);
      }
      applyCapabilities(changed);
      if (!changed || params.invalidated?.length) pollPlayer(true);
      return;
    }
    pollPlayer(true);
  });

  setControlsEnabled(false);
  renderPosition();
  if (window.axctlRequest) {
    pollPlayer();
    setInterval(pollPlayer, 1000);
  } else {
    applyNoPlayer();
  }
  addEventListener('resize', () => {
    renderPosition();
    startWave();
  });
})();
