(function () {
  'use strict';
  function timeLabel(seconds) {
    if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
    const value = Math.floor(seconds), hours = Math.floor(value / 3600), minutes = Math.floor(value % 3600 / 60), rest = String(value % 60).padStart(2, '0');
    return hours ? `${hours}:${String(minutes).padStart(2, '0')}:${rest}` : `${minutes}:${rest}`;
  }
  function create({ document, getDetails, getStreams, onMovieFinished = () => {}, onClose = () => {}, onManualOpen = () => {}, media = globalThis.DuckFlixMedia, setTimeout = globalThis.setTimeout, clearTimeout = globalThis.clearTimeout }) {
    const $ = id => document.getElementById(id), video = $('extension-video'), dialog = $('watch-dialog'), shell = $('player-shell');
    let item, episodes = [], episodeIndex = -1, detailAbort, scanAbort, scanState, connection, currentSource, verified = [], extensionChoices = [], extensionChoiceIds = new Set(), sourceNumber = 0, playbackVersion = 0, stallTimer;
    let resumeAt = 0, lastPosition = 0, detailsReady = false;
    let queueToken = null, movieFinished = false, movieTimer;
    function finishMovie(reason) {
      if (queueToken === null || movieFinished) return;
      movieFinished = true; clearTimeout(movieTimer);
      detailAbort?.abort(); scanAbort?.abort(); stopPlayback();
      placeholder(reason === 'failed' ? 'Passando para o próximo filme…' : 'Filme concluído.');
      status('play-message', reason === 'failed' ? 'Filme indisponível. Passando para o próximo da lista…' : 'Filme concluído.');
      onMovieFinished({ token: queueToken, reason });
    }
    function watchMovieTimeout() {
      clearTimeout(movieTimer);
      if (queueToken !== null) movieTimer = setTimeout(() => finishMovie('failed'), 90000);
    }
    const ICONS = {
      play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5Z"/></svg>',
      pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4.5" height="14" rx="1.2"/><rect x="13.5" y="5" width="4.5" height="14" rx="1.2"/></svg>',
      volume: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5l4.5 3.8V5.7L7.5 9.5H4Z"/><path class="stroke" d="M15.5 8.5a5 5 0 0 1 0 7M18 6a8.5 8.5 0 0 1 0 12"/></svg>',
      muted: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9.5v5h3.5l4.5 3.8V5.7L7.5 9.5H4Z"/><path class="stroke" d="m16 9.5 5 5m0-5-5 5"/></svg>'
    };
    const setIcon = (id, name) => { const el = $(id); if (el && el.dataset.icon !== name) { el.dataset.icon = name; el.innerHTML = ICONS[name]; } };
    let fullscreenExitedAt = 0;
    let controlsTimer = null, isInteracting = false, lastTouchTime = 0;
    const node = (tag, text, cls) => { const el = document.createElement(tag); if (text !== undefined) el.textContent = text; if (cls) el.className = cls; return el; };
    const status = (id, text) => { $(id).textContent = text; };
    function placeholder(text) { $('player-placeholder').hidden = false; status('play-status', text); }
    function setBuffering(busy) {
      const spinner = $('player-spinner');
      if (spinner) spinner.hidden = !busy;
    }
    function showControls(autoHide = true) {
      clearTimeout(controlsTimer);
      if (shell) shell.classList.remove('controls-hidden');
      const controls = $('video-controls');
      if (controls) controls.classList.remove('is-hidden');
      if (autoHide && !video.paused && !isInteracting && controls && !controls.hidden) {
        controlsTimer = setTimeout(() => hideControls(), 2800);
      }
    }
    function hideControls() {
      const controls = $('video-controls');
      if (video.paused || isInteracting || !controls || controls.hidden) return;
      if (shell) shell.classList.add('controls-hidden');
      controls.classList.add('is-hidden');
    }
    let lastSaveTime = 0;
    function saveProgress(force = false) {
      if (!item || !video || !currentSource) return;
      const current = Number(video.currentTime) || 0;
      const duration = Number(video.duration) || 0;
      const now = Date.now();
      if (!force && now - lastSaveTime < 4000) return;
      lastSaveTime = now;
      if (current < 2 && duration <= 0) return;
      try {
        const ep = episodes.length && episodeIndex >= 0 ? episodes[episodeIndex] : null;
        const entry = {
          id: item.id,
          tmdbId: item.tmdbId,
          name: item.name,
          poster: item.poster,
          type: item.type,
          genres: item.genres,
          releaseInfo: item.releaseInfo,
          currentTime: current,
          duration: duration,
          progressPct: duration > 0 ? Math.min(100, Math.round((current / duration) * 100)) : 0,
          season: ep ? Number(ep.season) : undefined,
          episode: ep ? Number(ep.episode) : undefined,
          episodeTitle: ep ? (ep.title || ep.name || `Episódio ${ep.episode}`) : undefined,
          updatedAt: now
        };
        const raw = localStorage.getItem('duckflix.extensoes.history');
        let list = raw ? JSON.parse(raw) : [];
        if (!Array.isArray(list)) list = [];
        list = list.filter(e => e.id !== entry.id);
        list.unshift(entry);
        if (list.length > 25) list = list.slice(0, 25);
        localStorage.setItem('duckflix.extensoes.history', JSON.stringify(list));
        if (typeof window !== 'undefined' && window.dispatchEvent) {
          try { window.dispatchEvent(new CustomEvent('duckflix:history-updated', { detail: entry })); } catch {}
        }
      } catch {}
    }
    function stopPlayback() {
      saveProgress(true);
      playbackVersion++; clearTimeout(stallTimer); stallTimer = null; clearTimeout(controlsTimer); connection?.dispose(); connection = null; currentSource = null;
      setBuffering(false);
      if (shell) shell.classList.remove('controls-hidden');
      const controls = $('video-controls');
      if (controls) controls.classList.remove('is-hidden');
      $('start-video').hidden = true; if (controls) controls.hidden = true;
      $('video-seek').value = '0'; $('video-seek').disabled = true; status('video-time', '0:00 / 0:00');
    }
    function close() {
      clearTimeout(movieTimer); queueToken = null; onClose();
      saveProgress(true);
      clearTimeout(controlsTimer); detailAbort?.abort(); scanAbort?.abort(); stopPlayback();
      if (dialog.open) dialog.close();
    }
    function drawSources() {
      $('stream-list').replaceChildren();
      for (const source of [...verified, ...extensionChoices]) {
        const waitingExtension = source.requiresExtension && !globalThis.DuckFlixExtension?.connected;
        const label = (source.origin === 'Nuvio' ? 'Nuvio · ' : '') + (source.requiresExtension
          ? waitingExtension ? `HTTP HLS · Ative a extensão · ${source.language} · ${source.quality}` : `HTTP HLS · Extensão · ${source.language} · ${source.quality}`
          : `${source.language} · ${source.quality} · Opção ${source.number}`);
        const button = node('button', label, `stream-option${source.requiresExtension ? ' stream-option-http' : ''}${waitingExtension ? ' stream-option-awaiting' : ''}`);
        button.type = 'button'; button.setAttribute('aria-pressed', String(source === currentSource));
        if (waitingExtension) button.title = 'Esta fonte precisa da extensão. Ative-a e recarregue o DuckFlix.';
        button.addEventListener('click', () => playSource(source, Number(video.currentTime) || 0));
        $('stream-list').append(button);
      }
    }
    function updateScanStatus(state) {
      if (state !== scanState || state.controller.signal.aborted) return;
      const busy = !state.fetched || state.active > 0 || state.nuvioActive;
      const remaining = state.queue.length > 0 || state.nuvioQueue.length > 0;
      if (!busy && !verified.length && queueToken !== null && !movieFinished) {
        if (remaining && state.attempted < 36) { state.limit = Math.min(36, state.limit + 12); pump(state); return; }
        finishMovie('failed'); return;
      }
      $('scan-more').hidden = busy || !state.queue.length;
      const httpHint = extensionChoices.length && !globalThis.DuckFlixExtension?.connected
        ? ` ${extensionChoices.length} fonte(s) HTTP HLS aguardam a extensão.` : '';
      status('stream-status', busy ? `Verificando reprodução… ${verified.length ? `${verified.length} opções disponíveis.` : ''}${httpHint}` : verified.length ? `${verified.length} ${verified.length === 1 ? 'opção pronta' : 'opções prontas'} para assistir.${httpHint}` : httpHint || 'Nenhuma opção reproduziu imagem neste navegador.');
      if (!busy && !remaining && !verified.length) placeholder('Não encontramos uma opção funcionando agora. Tente verificar novamente mais tarde.');
      else if (!busy && !verified.length) placeholder('As primeiras opções não responderam. Use “Verificar mais opções” para continuar.');
    }
    function failedSource(source, at) {
      watchMovieTimeout();
      verified = verified.filter(entry => entry !== source);
      resumeAt = at;
      stopPlayback(); drawSources();
      if (source.origin === 'Nuvio' && scanState) { scanState.nuvioFound = false; pumpNuvio(scanState); }
      status('play-message', 'A reprodução falhou. Tentando outra opção…');
      if (verified.length) playSource(verified[0], at);
      else if (scanState && !scanState.controller.signal.aborted) {
        scanState.limit = Math.max(scanState.limit, scanState.attempted + 8);
        scanState.target = 3; pump(scanState); updateScanStatus(scanState);
      }
    }
    function playSource(source, at = 0) {
      if (source.requiresExtension && !globalThis.DuckFlixExtension?.connected) {
        stopPlayback(); currentSource = source; drawSources(); setBuffering(false);
        placeholder('Esta opção usa HTTP HLS e está pronta para testar.');
        status('play-message', 'Ative a extensão DuckFlix e recarregue esta página. Depois escolha esta opção novamente.');
        const guide = $('extension-guide-link'); if (guide) guide.hidden = false;
        return;
      }
      stopPlayback(); lastPosition = at; currentSource = source; const version = playbackVersion;
      placeholder('Abrindo vídeo…'); drawSources();
      status('play-message', '');
      const guide = $('extension-guide-link'); if (guide) guide.hidden = true;
      connection = media.connect(video, source, {
        mode: source.mode, autoplay: true, startAt: at,
        onReady: () => {
          if (version !== playbackVersion) return;
          clearTimeout(movieTimer);
          $('player-placeholder').hidden = true; $('video-controls').hidden = false;
          setBuffering(false);
          updateTime();
          showControls(true);
        },
        onBlocked: () => {
          if (version !== playbackVersion) return;
          clearTimeout(movieTimer);
          $('start-video').hidden = false; status('play-message', 'Toque em continuar para iniciar o vídeo.');
        },
        onError: () => { if (version === playbackVersion) failedSource(source, Math.max(at, lastPosition)); }
      });
    }
    function pump(state) {
      if (state !== scanState || state.controller.signal.aborted) return;
      while (state.active < (media.isTV ? 1 : 2) && !(media.isTV && currentSource) && state.queue.length && state.attempted < state.limit && verified.length < state.target) {
        const source = state.queue.shift(); state.active++; state.attempted++;
        media.probe(source, { signal: state.controller.signal }).then(result => {
          if (state !== scanState || state.controller.signal.aborted) return;
          if (result?.ok) {
            const ready = { ...source, mode: result.mode, requiresExtension: Boolean(source.requiresExtension && source.url.startsWith('http:')), number: ++sourceNumber };
            verified.push(ready); drawSources();
            if (!currentSource) playSource(ready, resumeAt);
          }
        }).catch(() => {}).finally(() => {
          state.active--;
          if (state === scanState && !state.controller.signal.aborted) { pump(state); updateScanStatus(state); }
        });
      }
      updateScanStatus(state);
    }
    function pumpNuvio(state) {
      if (state !== scanState || state.controller.signal.aborted || state.nuvioActive || state.nuvioFound) return;
      if (state.nuvioAttempted >= 4) { state.nuvioQueue.length = 0; updateScanStatus(state); return; }
      const source = state.nuvioQueue.shift();
      if (!source) { updateScanStatus(state); return; }
      state.nuvioActive = true;
      state.nuvioAttempted++;
      media.probe(source, { signal: state.controller.signal }).then(result => {
        if (state !== scanState || state.controller.signal.aborted || !result?.ok) return;
        state.nuvioFound = true;
        const ready = { ...source, mode: result.mode, requiresExtension: Boolean(source.requiresExtension && source.url.startsWith('http:')), number: ++sourceNumber };
        verified.push(ready); drawSources();
        if (!currentSource) playSource(ready, resumeAt);
      }).catch(() => {}).finally(() => {
        state.nuvioActive = false;
        if (state === scanState && !state.controller.signal.aborted) { pumpNuvio(state); updateScanStatus(state); }
      });
    }
    async function loadStreams() {
      scanAbort?.abort(); stopPlayback(); verified = []; extensionChoices = []; extensionChoiceIds = new Set(); sourceNumber = 0; resumeAt = 0; drawSources();
      $('scan-more').hidden = true; status('play-message', ''); placeholder('Encontrando a melhor reprodução para você…');
      const controller = new AbortController(); scanAbort = controller;
      const state = { controller, queue: [], nuvioQueue: [], nuvioActive: false, nuvioFound: false, nuvioAttempted: 0, seen: new Set(), active: 0, attempted: 0, limit: 12, target: 3, fetched: false }; scanState = state;
      status('stream-status', 'Procurando vídeos…');
      const id = episodes.length ? episodes[episodeIndex].id : item.id;
      try {
        await getStreams(id, item.type, controller.signal, streams => {
          if (controller.signal.aborted) return;
          for (const stream of streams) {
            const source = media.candidate(stream);
            if (source?.origin !== 'Nuvio' && source?.requiresExtension && !globalThis.DuckFlixExtension?.connected) {
              const directHTTP = { ...source, url: source.httpURL || source.url, mode: 'hls', number: undefined };
              if (!extensionChoiceIds.has(directHTTP.url)) {
                extensionChoiceIds.add(directHTTP.url); extensionChoices.push(directHTTP); drawSources();
              }
            }
            if (!source || state.seen.has(source.url)) continue;
            state.seen.add(source.url);
            if (source.origin === 'Nuvio') {
              if (state.nuvioQueue.length < 4) state.nuvioQueue.push(source);
            } else state.queue.push({ ...source, priority: stream.priority || 0 });
          }
          const score = source => source.priority * 10 + (/4K|2160/.test(source.quality) ? 2 : /CAM/.test(source.quality) ? 4 : 0);
          state.queue.sort((a, b) => score(a) - score(b)); pump(state); pumpNuvio(state);
        }, item);
      } catch { /* O estado vazio oferece uma nova verificação. */ }
      finally { if (!controller.signal.aborted) { state.fetched = true; pump(state); pumpNuvio(state); updateScanStatus(state); } }
    }
    function drawEpisodes() {
      $('episode-list').replaceChildren();
      if (!episodes.length) return;
      const season = Number($('season-select').value);
      episodes.forEach((ep, index) => {
        if (Number(ep.season) !== season) return;
        const button = node('button', undefined, 'episode-card'); button.type = 'button';
        button.setAttribute('aria-current', String(index === episodeIndex));
        const copy = node('div'); copy.append(node('strong', ep.title || ep.name || `Episódio ${ep.episode}`), node('small', `Temporada ${ep.season} · Episódio ${ep.episode}`));
        button.append(node('span', String(ep.episode).padStart(2, '0')), copy);
        button.addEventListener('click', () => chooseEpisode(index)); $('episode-list').append(button);
      });
      $('prev-episode').disabled = episodeIndex <= 0; $('next-episode').disabled = episodeIndex >= episodes.length - 1;
    }
    function chooseEpisode(index) {
      if (index < 0 || index >= episodes.length) return;
      episodeIndex = index; const ep = episodes[index];
      $('season-select').value = String(ep.season); drawEpisodes();
      status('episode-caption', `TEMPORADA ${ep.season} · EPISÓDIO ${ep.episode}`);
      loadStreams();
    }
    async function open(selected, options = {}) {
      clearTimeout(movieTimer);
      queueToken = options.queueToken ?? null; movieFinished = false;
      if (queueToken === null) onManualOpen();
      watchMovieTimeout();
      detailAbort?.abort(); scanAbort?.abort(); stopPlayback();
      const controller = new AbortController(); detailAbort = controller;
      item = selected; detailsReady = false; episodes = []; episodeIndex = -1; verified = []; scanState = null; drawSources();
      if (options.startAt) resumeAt = Number(options.startAt) || 0;
      $('episode-panel').hidden = true; $('scan-more').hidden = true;
      status('watch-title', 'Preparando sua sessão…'); status('watch-description', ''); status('episode-caption', 'SUA SESSÃO');
      status('stream-status', 'Preparando sua sessão…'); status('play-message', ''); placeholder('Carregando título…');
      if (!dialog.open) dialog.showModal();
      try {
        const details = await getDetails(selected, controller.signal);
        if (controller.signal.aborted) return;
        item = details;
        status('watch-title', item.name); status('watch-description', item.description || ''); status('episode-caption', item.type === 'movie' ? 'FILME' : 'SÉRIE');
        if (item.type === 'series') {
          episodes = media.orderedEpisodes(item.videos);
          if (!episodes.length) throw new Error('Ainda não há episódios disponíveis para este título.');
          $('episode-panel').hidden = false; $('season-select').replaceChildren();
          for (const season of [...new Set(episodes.map(ep => Number(ep.season)))]) {
            const option = node('option', season === 0 ? 'Especiais' : `Temporada ${season}`); option.value = String(season); $('season-select').append(option);
          }
          status('episode-count', `${episodes.length} episódios`);
          detailsReady = true;
          let targetIndex = -1;
          if (options.season !== undefined && options.episode !== undefined) {
            targetIndex = episodes.findIndex(ep => Number(ep.season) === Number(options.season) && Number(ep.episode) === Number(options.episode));
          }
          if (targetIndex < 0) {
            targetIndex = Math.max(0, episodes.findIndex(ep => Number(ep.season) > 0));
          }
          chooseEpisode(targetIndex);
        } else { detailsReady = true; loadStreams(); }
      } catch (error) { if (!controller.signal.aborted) { placeholder(error.message); status('stream-status', 'Não foi possível abrir este título.'); finishMovie('failed'); } }
    }
    function updateTime() {
      const duration = Number(video.duration), current = Number(video.currentTime) || 0;
      if (currentSource && current > 0) lastPosition = current;
      status('video-time', `${timeLabel(current)} / ${timeLabel(duration)}`);
      saveProgress();
      const seek = $('video-seek');
      seek.disabled = !Number.isFinite(duration) || duration <= 0;
      if (!seek.disabled) {
        const pct = Math.max(0, Math.min(100, (current / duration) * 100));
        seek.value = String(Math.round(current / duration * 1000));
        seek.style.setProperty('--seek-pct', `${pct.toFixed(2)}%`);
        let bufPct = 0;
        try {
          if (video.buffered && video.buffered.length > 0) {
            for (let i = 0; i < video.buffered.length; i++) {
              if (video.buffered.start(i) <= current && current <= video.buffered.end(i)) {
                bufPct = Math.max(0, Math.min(100, (video.buffered.end(i) / duration) * 100));
                break;
              }
            }
            if (bufPct === 0) {
              bufPct = Math.max(0, Math.min(100, (video.buffered.end(video.buffered.length - 1) / duration) * 100));
            }
          }
        } catch {}
        seek.style.setProperty('--buf-pct', `${bufPct.toFixed(2)}%`);
      }
    }
    function togglePlay() { if (!connection) return; if (video.paused) connection.play(); else video.pause(); }
    function seek(delta) { if (Number.isFinite(video.duration)) video.currentTime = Math.max(0, Math.min(video.duration, video.currentTime + delta)); }
    function fullscreen() {
      if (document.fullscreenElement) document.exitFullscreen?.().catch(() => {});
      else if ($('player-shell').requestFullscreen) $('player-shell').requestFullscreen().catch(() => status('play-message', 'Tela cheia indisponível neste navegador.'));
      else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
    }
    $('close-player').addEventListener('click', close);
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      // O Esc que sai da tela cheia não pode fechar o player inteiro.
      if (document.fullscreenElement || Date.now() - fullscreenExitedAt < 700) return;
      close();
    });
    dialog.addEventListener('close', () => { clearTimeout(movieTimer); queueToken = null; onClose(); detailAbort?.abort(); scanAbort?.abort(); stopPlayback(); });
    $('retry-streams').addEventListener('click', () => { if (detailsReady) loadStreams(); else open(item); });
    $('scan-more').addEventListener('click', () => { if (scanState) { scanState.limit += 12; scanState.target = verified.length + 3; pump(scanState); } });
    $('season-select').addEventListener('change', drawEpisodes);
    $('prev-episode').addEventListener('click', () => chooseEpisode(episodeIndex - 1));
    $('next-episode').addEventListener('click', () => chooseEpisode(episodeIndex + 1));
    $('autoplay-next').addEventListener('change', () => { try { localStorage.setItem('duckflix.autoplay-next', String($('autoplay-next').checked)); } catch {} });
    try { $('autoplay-next').checked = localStorage.getItem('duckflix.autoplay-next') !== 'false'; } catch {}
    video.addEventListener('ended', () => {
      showControls(false);
      if (connection && item?.type === 'movie') { finishMovie('ended'); return; }
      if (!connection || !episodes.length) return;
      if ($('autoplay-next').checked && episodeIndex + 1 < episodes.length) chooseEpisode(episodeIndex + 1);
      else status('play-message', episodeIndex + 1 === episodes.length ? 'Você chegou ao último episódio disponível.' : 'Episódio concluído. O próximo está ao lado.');
    });
    video.addEventListener('timeupdate', () => {
      if (Number(video.currentTime) > lastPosition + 0.05) { clearTimeout(stallTimer); stallTimer = null; setBuffering(false); }
      updateTime();
    });
    video.addEventListener('durationchange', updateTime);
    video.addEventListener('playing', () => {
      clearTimeout(stallTimer);
      stallTimer = null;
      setBuffering(false);
      $('start-video').hidden = true;
      status('play-message', '');
      showControls(true);
    });
    function waitingForVideo() {
      if (video.paused) { setBuffering(false); return; }
      setBuffering(true);
      showControls(true);
      if (stallTimer) return;
      const source = currentSource, version = playbackVersion;
      if (source && connection) {
        // Primeiro tenta reanimar a mesma fonte; só troca de opção se o travamento continuar.
        const nudge = setTimeout(() => { if (source === currentSource && version === playbackVersion && stallTimer) connection?.recover?.(); }, 10000);
        stallTimer = setTimeout(() => {
          clearTimeout(nudge); stallTimer = null;
          if (source === currentSource && version === playbackVersion && !video.paused) failedSource(source, Number(video.currentTime) || 0);
        }, 45000);
      }
    }
    video.addEventListener('waiting', waitingForVideo);
    for (const event of ['play', 'pause']) video.addEventListener(event, () => {
      setIcon('toggle-play', video.paused ? 'play' : 'pause');
      $('toggle-play').setAttribute('aria-label', video.paused ? 'Reproduzir' : 'Pausar');
      if (video.paused) {
        clearTimeout(stallTimer); stallTimer = null; setBuffering(false);
        saveProgress(true);
        showControls(false);
      } else {
        showControls(true);
      }
    });
    $('toggle-play').addEventListener('click', togglePlay); $('start-video').addEventListener('click', () => connection?.play());
    $('skip-back').addEventListener('click', () => { seek(-10); showControls(true); });
    $('skip-forward').addEventListener('click', () => { seek(10); showControls(true); });
    $('video-seek').addEventListener('input', () => {
      if (Number.isFinite(video.duration)) video.currentTime = Number($('video-seek').value) / 1000 * video.duration;
      showControls(false);
    });
    $('video-seek').addEventListener('change', () => showControls(true));
    $('video-volume').addEventListener('input', () => { video.volume = Number($('video-volume').value); video.muted = video.volume === 0; showControls(false); });
    $('toggle-mute').addEventListener('click', () => { video.muted = !video.muted; showControls(true); });
    video.addEventListener('volumechange', () => { setIcon('toggle-mute', video.muted || video.volume === 0 ? 'muted' : 'volume'); $('video-volume').value = video.muted ? '0' : String(video.volume); $('toggle-mute').setAttribute('aria-label', video.muted ? 'Ativar som' : 'Silenciar'); });
    $('video-speed').addEventListener('change', () => { video.playbackRate = Number($('video-speed').value); showControls(true); });
    $('fullscreen').addEventListener('click', fullscreen);
    if (shell) {
      shell.addEventListener('pointermove', () => showControls(true));
      shell.addEventListener('mousemove', () => showControls(true));
      shell.addEventListener('mouseleave', () => { if (!video.paused) hideControls(); });
      shell.addEventListener('touchstart', event => {
        if (event.target.closest('#video-controls') || event.target.closest('#start-video') || event.target.closest('#player-placeholder')) {
          showControls(false);
          return;
        }
        lastTouchTime = Date.now();
        if (shell.classList.contains('controls-hidden')) {
          if (event.cancelable) event.preventDefault();
          showControls(true);
        } else {
          if (event.cancelable) event.preventDefault();
          hideControls();
        }
      }, { passive: false });
      shell.addEventListener('click', event => {
        if (Date.now() - lastTouchTime < 400) return;
        if (event.target.closest('#video-controls') || event.target.closest('#start-video') || event.target.closest('#player-placeholder')) return;
        if (shell.classList.contains('controls-hidden')) {
          showControls(true);
        } else {
          togglePlay();
        }
      });
      shell.addEventListener('dblclick', event => {
        if (event.target.closest('#video-controls') || event.target.closest('#start-video') || event.target.closest('#player-placeholder')) return;
        fullscreen();
      });
    }
    const controls = $('video-controls');
    if (controls) {
      controls.addEventListener('pointerenter', () => { isInteracting = true; showControls(false); });
      controls.addEventListener('pointerleave', () => { isInteracting = false; showControls(true); });
      controls.addEventListener('focusin', () => { isInteracting = true; showControls(false); });
      controls.addEventListener('focusout', () => { isInteracting = false; showControls(true); });
    }
    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement) fullscreenExitedAt = Date.now();
      const focused = document.activeElement;
      if (focused && controls?.contains(focused)) focused.blur?.();
      isInteracting = false;
      if (!video.paused) showControls(true);
    });
    $('video-seek').addEventListener('pointerdown', () => { isInteracting = true; showControls(false); });
    document.addEventListener('pointerup', () => {
      if (isInteracting) {
        isInteracting = false;
        showControls(true);
      }
    });
    function togglePip() {
      if (document.pictureInPictureElement) document.exitPictureInPicture?.().catch(() => {});
      else if (document.pictureInPictureEnabled && video.requestPictureInPicture) video.requestPictureInPicture().catch(() => status('play-message', 'Picture-in-Picture indisponível para este vídeo.'));
    }
    const pip = $('pip'); if (pip) { pip.hidden = !document.pictureInPictureEnabled; pip.addEventListener('click', togglePip); }
    function setVolume(delta) { video.muted = false; video.volume = Math.max(0, Math.min(1, Math.round((video.volume + delta) * 20) / 20)); }
    function setSpeed(delta) { video.playbackRate = Math.max(0.5, Math.min(2, video.playbackRate + delta)); const select = $('video-speed'); if (select) select.value = String(video.playbackRate); }
    dialog.addEventListener('keydown', event => {
      if (!currentSource || event.ctrlKey || event.metaKey || event.altKey) return;
      const tag = event.target.tagName;
      if (['INPUT', 'SELECT', 'TEXTAREA'].includes(tag)) return;
      if (tag === 'BUTTON' && [' ', 'Enter'].includes(event.key)) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      if (/^[0-9]$/.test(key) && Number.isFinite(video.duration)) { event.preventDefault(); video.currentTime = video.duration * Number(key) / 10; showControls(true); return; }
      const handled = { ' ': togglePlay, k: togglePlay, ArrowLeft: () => seek(-10), j: () => seek(-10), ArrowRight: () => seek(10), l: () => seek(10),
        ArrowUp: () => setVolume(0.05), ArrowDown: () => setVolume(-0.05), m: () => { video.muted = !video.muted; }, f: fullscreen, p: togglePip,
        Home: () => { video.currentTime = 0; }, '>': () => setSpeed(0.25), '<': () => setSpeed(-0.25) }[key];
      if (!handled) return;
      event.preventDefault(); handled(); showControls(true);
    });
    video.controls = false;
    setIcon('toggle-play', 'play'); setIcon('toggle-mute', 'volume');
    return { open, close,
      detachQueue() { queueToken = null; clearTimeout(movieTimer); },
      haltQueueMovie() { clearTimeout(movieTimer); movieFinished = true; detailAbort?.abort(); scanAbort?.abort(); stopPlayback(); }
    };
  }
  const api = { create, timeLabel };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else globalThis.DuckFlixPlayer = api;
})();
