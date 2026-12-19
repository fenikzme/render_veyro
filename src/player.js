const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function getStreams(provider, id, routeOverride = null) {
  const preferredRoute = routeOverride || (localStorage.getItem('veyro:vpn') === 'on' ? 'proxy' : 'direct');
  const routes = routeOverride
    ? [routeOverride]
    : [preferredRoute, preferredRoute === 'proxy' ? 'direct' : 'proxy'];
  let lastError = null;
  for (const route of routes) {
    try {
      const response = await fetch('/api/player/' + provider + '/' + encodeURIComponent(id), {
        cache: 'no-store',
        headers: { 'X-Veyro-Route': route }
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !Array.isArray(data.streams) || !data.streams.length) {
        throw new Error(data?.error?.detail || data?.error?.message || provider + ' недоступен');
      }
      const streams = data.streams.filter(item => {
        try {
          const u = new URL(item.url);
          const hostAllowed = u.hostname === 'googlevideo.com' || u.hostname.endsWith('.googlevideo.com') ||
            u.hostname === 'proxy.piped.private.coffee' || u.hostname === 'player.odycdn.com' || u.hostname === 'yt.chocolatemoo53.com' || u.hostname.endsWith('.chocolatemoo53.com') || u.hostname === 'inv.nadeko.net' || u.hostname === 'invidious.nerdvpn.de' || u.hostname === 'invidious.privacyredirect.com';
          const isAudio = /audio/i.test(item.container || '') || /audio/i.test(item.type || '');
          return u.protocol === 'https:' && hostAllowed && !isAudio;
        } catch { return false; }
      });
      if (!streams.length) throw new Error(provider + ' не вернул совместимых видеопотоков');
      return streams.map(item => ({ ...item, veyroRoute: route }));
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error(provider + ' недоступен');
}

let hlsScriptPromise = null;
function ensureHls() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (hlsScriptPromise) return hlsScriptPromise;
  hlsScriptPromise = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = '/node_modules/hls.js/dist/hls.min.js';
    script.onload = () => window.Hls ? resolve(window.Hls) : reject(new Error('HLS.js не загрузился'));
    script.onerror = () => reject(new Error('Не удалось загрузить HLS-модуль'));
    document.head.appendChild(script);
  });
  return hlsScriptPromise;
}

const fmt = seconds => {
  if (!Number.isFinite(seconds)) return '0:00';
  const s = Math.max(0, Math.floor(seconds));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};

export async function mountPlayer(root, id) {
  if (!root || !/^[a-zA-Z0-9_-]{11}$/.test(String(id || ''))) {
    if (root) root.textContent = 'Некорректный идентификатор видео.';
    return () => {};
  }

  let destroyed = false;
  let activeUrls = [];
  let activeIndex = 0;
  let hls = null;
  let hlsQualityMode = false;
  let selectedHlsQuality = -1;
  let hideControlsTimer = null;
  let startupTimer = null;
  let startupRouteRetryUsed = false;
  let stallTimer = null;
  root.innerHTML = `
    <div class="veyro-player">
      <video playsinline preload="metadata" disablepictureinpicture="false"></video>
      <a class="veyro-player-brand" href="/?v=${encodeURIComponent(id)}" aria-label="Открыть это видео в Veyro">
        <img src="/assets/veyro-mark.svg" alt=""><span>veyro</span>
      </a>
      <div class="veyro-player-overlay">
        <span class="player-spinner"></span><b>Подключаем видеопоток…</b>
        <small>Ищем доступный источник для собственного плеера Veyro</small>
      </div>
      <div class="veyro-center-play"><button type="button" aria-label="Воспроизвести">▶</button></div>
      <div class="veyro-controls">
        <input class="veyro-progress" type="range" min="0" max="1000" value="0" step="1" aria-label="Позиция видео">
        <div class="veyro-control-row">
          <button class="vp-play" type="button" aria-label="Воспроизвести">▶</button>
          <span class="vp-time">0:00 / 0:00</span>
          <span class="vp-spacer"></span>
          <button class="vp-speed" type="button" title="Скорость">1×</button>
          <select class="vp-quality" aria-label="Качество видео" disabled><option value="-1">Авто</option></select>
          <select class="vp-audio" aria-label="Аудиодорожка" disabled><option value="-1">Звук</option></select>
          <button class="vp-volume" type="button" aria-label="Звук">🔊</button>
          <input class="vp-volume-range" type="range" min="0" max="1" value="1" step="0.05" aria-label="Громкость">
          <button class="vp-pip" type="button" title="Картинка в картинке">▣</button>
          <button class="vp-fullscreen" type="button" aria-label="На весь экран">⛶</button>
        </div>
      </div>
      <iframe class="vp-native-frame" title="Стандартный YouTube-плеер" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen hidden style="position:absolute;inset:0;width:100%;height:100%;border:0;z-index:5"></iframe>
      <button class="vp-native-fallback-button" type="button" hidden style="position:absolute;left:50%;top:58%;transform:translate(-50%,-50%);z-index:8">Открыть стандартный YouTube-плеер</button>
      <div class="veyro-player-status"><span>VEYRO PLAYER</span><span class="vp-source">Подготовка источника</span></div>
      <section class="vp-diagnostics" hidden aria-label="Диагностика воспроизведения"><header><b>Диагностика плеера</b><span class="vp-diagnostics-summary">Ожидание…</span><button class="vp-diagnostics-copy" type="button">Копировать отчёт</button><button class="vp-diagnostics-close" type="button" aria-label="Закрыть">×</button></header><pre class="vp-diagnostics-log"></pre></section>
      <button class="vp-retry" type="button" hidden>Повторить подключение</button>
    </div>`;

  const shell = root.querySelector('.veyro-player');
  const video = root.querySelector('video');
  const overlay = root.querySelector('.veyro-player-overlay');
  const progress = root.querySelector('.veyro-progress');
  const time = root.querySelector('.vp-time');
  const play = root.querySelector('.vp-play');
  const centerPlay = root.querySelector('.veyro-center-play button');
  const quality = root.querySelector('.vp-quality');
  const audioSelect = root.querySelector('.vp-audio');
  const volume = root.querySelector('.vp-volume-range');
  const volumeButton = root.querySelector('.vp-volume');
  const speed = root.querySelector('.vp-speed');
  const fullscreen = root.querySelector('.vp-fullscreen');
  const pip = root.querySelector('.vp-pip');
  const source = root.querySelector('.vp-source');
  const retry = root.querySelector('.vp-retry');
  const controls = root.querySelector('.veyro-controls');
  const nativeFrame = root.querySelector('.vp-native-frame');
  const nativeFallbackButton = root.querySelector('.vp-native-fallback-button');
  const diagnostics = root.querySelector('.vp-diagnostics');
  const diagnosticsLog = root.querySelector('.vp-diagnostics-log');
  const diagnosticsSummary = root.querySelector('.vp-diagnostics-summary');
  const diagnosticsEntries = [];
  const safeUrl = value => {
    try { const u = new URL(value, location.href); return u.origin + u.pathname + (u.search ? '?[параметры скрыты]' : ''); }
    catch { return String(value || '').slice(0, 180); }
  };
  const diag = (stage, detail = {}) => {
    const entry = { time: new Date().toLocaleTimeString(), stage, ...detail };
    diagnosticsEntries.push(entry);
    if (diagnosticsEntries.length > 100) diagnosticsEntries.shift();
    diagnosticsLog.textContent = diagnosticsEntries.map(item =>
      '[' + item.time + '] ' + item.stage + (item.detail ? ' — ' + item.detail : '') +
      (item.status ? ' | HTTP ' + item.status : '') +
      (item.host ? ' | ' + item.host : '') +
      (item.provider ? ' | ' + item.provider : '') +
      (item.instance ? ' | ' + item.instance : '')
    ).join('\\n');
    diagnosticsLog.scrollTop = diagnosticsLog.scrollHeight;
    diagnosticsSummary.textContent = stage;
  };
  root.querySelector('.vp-diagnostics-close').addEventListener('click', () => { diagnostics.hidden = true; });
  root.querySelector('.vp-diagnostics-copy').addEventListener('click', async () => {
    const report = 'VEYRO PLAYER DIAGNOSTICS\\nVideo ID: ' + id + '\\n' + diagnosticsEntries.map(x => JSON.stringify(x)).join('\\n');
    try { await navigator.clipboard.writeText(report); diagnosticsSummary.textContent = 'Отчёт скопирован'; }
    catch { diagnosticsSummary.textContent = 'Не удалось скопировать'; }
  });
  diag('Плеер создан', { detail: 'video=' + id });

  const setOverlay = (heading, detail, isError = false) => {
    overlay.innerHTML = (isError ? '<b>Не удалось подключить видеопоток</b>' : '<span class="player-spinner"></span><b>' + esc(heading) + '</b>') +
      '<small>' + esc(detail) + '</small>';
    overlay.hidden = false;
    retry.hidden = !isError;
  };
  function showNativeFallbackOption(message = 'Можно переключиться на стандартный YouTube-плеер.') {
    nativeFallbackButton.hidden = false;
    retry.hidden = false;
    retry.textContent = 'Повторить плеер Veyro';
    if (message) source.textContent = message;
  }
  function activateNativeFallback() {
    clearTimeout(startupTimer);
    clearTimeout(stallTimer);
    startupTimer = null;
    stallTimer = null;
    clearHls();
    video.pause();
    video.hidden = true;
    controls.hidden = true;
    quality.hidden = true;
    audioSelect.hidden = true;
    centerPlay.parentElement.hidden = true;
    nativeFallbackButton.hidden = true;
    const embedUrl = new URL('https://www.youtube-nocookie.com/embed/' + encodeURIComponent(id));
    embedUrl.searchParams.set('playsinline', '1');
    embedUrl.searchParams.set('rel', '0');
    embedUrl.searchParams.set('origin', location.origin);
    nativeFrame.src = embedUrl.href;
    nativeFrame.hidden = false;
    overlay.hidden = true;
    retry.hidden = false;
    retry.textContent = 'Вернуться к плееру Veyro';
    source.textContent = 'Стандартный YouTube-плеер';
  }
  function armStallWatch() {
    clearTimeout(stallTimer);
    if (destroyed || video.paused || video.ended || !video.currentSrc || !nativeFrame.hidden) return;
    const observedTime = video.currentTime;
    stallTimer = setTimeout(() => {
      if (destroyed || video.paused || video.ended || !nativeFrame.hidden) return;
      if (video.currentTime <= observedTime + 0.15) {
        diag('Длительная остановка воспроизведения', {
          detail: 'currentTime=' + video.currentTime.toFixed(2) + ' · readyState=' + video.readyState
        });
        showNativeFallbackOption('Воспроизведение остановилось. Можно открыть стандартный YouTube-плеер.');
      } else armStallWatch();
    }, 15000);
  }

  function updatePlayState() {
    const playing = !video.paused && !video.ended;
    play.textContent = playing ? 'Ⅱ' : '▶';
    play.setAttribute('aria-label', playing ? 'Пауза' : 'Воспроизвести');
    centerPlay.parentElement.classList.toggle('visible', !playing);
  }
  function updateTime() {
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    time.textContent = fmt(video.currentTime) + ' / ' + fmt(duration);
    progress.value = duration ? String(Math.round(video.currentTime / duration * 1000)) : '0';
    progress.style.setProperty('--played', (duration ? video.currentTime / duration * 100 : 0) + '%');
  }
  function togglePlay() {
    if (video.paused) {
      video.play().catch(error => {
        diag('Браузер пока не смог начать воспроизведение', {
          detail: error?.name + ': ' + (error?.message || 'play() rejected') +
            ' · readyState=' + video.readyState
        });
        source.textContent = video.readyState < HTMLMediaElement.HAVE_FUTURE_DATA
          ? 'Поток ещё загружается — попробуйте ▶ через несколько секунд'
          : 'Браузер отклонил запуск — попробуйте ещё раз';
        shell.classList.add('controls-visible');
      });
    } else video.pause();
  }
  function showControls() {
    shell.classList.add('controls-visible');
    clearTimeout(hideControlsTimer);
    if (!video.paused) hideControlsTimer = setTimeout(() => shell.classList.remove('controls-visible'), 2600);
  }
  function setVolume(value) {
    video.volume = Math.max(0, Math.min(1, Number(value)));
    video.muted = video.volume === 0;
    volume.value = String(video.muted ? 0 : video.volume);
    volumeButton.textContent = video.muted ? '🔇' : video.volume < .5 ? '🔉' : '🔊';
  }

  function clearHls() {
    if (hls) { hls.destroy(); hls = null; }
  }

  async function load(routeOverride = null) {
    if (destroyed) return;
    if (!routeOverride) startupRouteRetryUsed = false;
    clearTimeout(startupTimer);
    startupTimer = null;
    clearHls();
    clearTimeout(stallTimer);
    stallTimer = null;
    nativeFrame.hidden = true;
    nativeFrame.removeAttribute('src');
    nativeFallbackButton.hidden = true;
    video.hidden = false;
    controls.hidden = false;
    quality.hidden = false;
    audioSelect.hidden = false;
    centerPlay.parentElement.hidden = false;
    retry.hidden = true;
    retry.textContent = 'Повторить подключение';
    activeUrls = [];
    activeIndex = 0;
    overlay.hidden = false;
    setOverlay('Подключаем видеопоток…', 'Проверяем доступные серверные источники');
    video.pause();
    video.removeAttribute('src');
    video.load();
    quality.disabled = true;
    quality.innerHTML = '<option value="-1">Авто</option>';
    audioSelect.disabled = true;
    audioSelect.innerHTML = '<option value="-1">Аудио встроено</option>';
    hlsQualityMode = false;
    selectedHlsQuality = -1;
    source.textContent = 'Поиск источника';
    const failures = [];
    diag('Поиск источников начат');

    for (const provider of ['invidious', 'piped']) {
      diag('Запрос API источника', { provider });
      try {
        const apiStarted = performance.now();
        const streams = await getStreams(provider, id, routeOverride);
        diag('API источника ответил', { provider, detail: streams.length + ' поток(ов), ' + Math.round(performance.now()-apiStarted) + ' мс' });
        const hasHls = streams.some(s => /hls|mpegurl/i.test(String(s.container || '')));
        let HlsCtor = null;
        if (hasHls) {
          try { HlsCtor = await ensureHls(); } catch {}
        }
        const supported = streams.filter(s => {
          const type = String(s.container || '').toLowerCase();
          const label = String(s.quality || '');
          const isHls = /hls|mpegurl/.test(type);
          // Exclude provider-specific LBRY entries: they are not reliable
          // selectable resolutions in the browser player.
          if (/lbry/i.test(label)) return false;
          // Keep actual video resolutions and ordinary HLS sources only.
          if (!isHls && !/\b\d{3,4}p\b/i.test(label)) return false;
          if (isHls) return Boolean(HlsCtor?.isSupported() || video.canPlayType('application/vnd.apple.mpegurl'));
          return true;
        });
        if (!supported.length) { diag('Нет совместимых потоков', { provider, detail: 'Получено: ' + streams.length }); throw new Error('Источник не предоставил совместимый видеопоток'); }
        diag('Потоки отфильтрованы', { provider, detail: supported.length + ' совместимых; HLS=' + supported.filter(s => /hls|mpegurl/i.test(String(s.container || ''))).length });
        supported.sort((a, b) => {
          const qa = Number(String(a.quality).match(/\d+/)?.[0] || 0);
          const qb = Number(String(b.quality).match(/\d+/)?.[0] || 0);
          return qb - qa;
        });
        activeUrls = supported.map(s => {
          const route = s.veyroRoute || (localStorage.getItem('veyro:vpn') === 'on' ? 'proxy' : 'direct');
          return {
            label: s.quality || 'Авто',
            url: '/api/stream?url=' + encodeURIComponent(s.url) +
              (s.instance ? '&instance=' + encodeURIComponent(s.instance) : '') +
              '&route=' + route,
            provider,
            instance: s.instance || '',
            route,
            isHls: /hls|mpegurl/i.test(String(s.container || ''))
          };
        });
        quality.innerHTML = activeUrls.map((s, i) => '<option value="' + i + '">' + esc(s.label) + '</option>').join('');
        quality.disabled = activeUrls.length < 2;
        source.textContent = 'Veyro Gateway · ' + provider;
        const selected = activeUrls[0];
        diag('Источник выбран', { provider, instance: selected.instance, detail: selected.label + ' · ' + (selected.isHls ? 'HLS' : 'progressive') + ' · ' + safeUrl(selected.url) });
        if (selected.isHls && HlsCtor?.isSupported()) {
          hls = new HlsCtor({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30,
            abrBandWidthFactor: 0.8,
            abrBandWidthUpFactor: 0.5,
            abrEwmaDefaultEstimate: 1000000,
            abrEwmaFastVoD: 5,
            abrEwmaSlowVoD: 9 });
          const preferRussianAudio = () => {
            if (!hls || destroyed || !Array.isArray(hls.audioTracks)) return;
            const russianIndex = hls.audioTracks.findIndex(track => {
              const language = String(track.lang || track.language || '').toLowerCase();
              const name = String(track.name || track.label || '').toLowerCase();
              return /^(ru|rus)(-|$)/.test(language) || /russian|русск/.test(name);
            });
            if (russianIndex >= 0 && hls.audioTrack !== russianIndex) {
              hls.audioTrack = russianIndex;
              source.textContent = 'Veyro Gateway · ' + provider + ' · Русская аудиодорожка';
            }
          };
          hlsQualityMode = true;
          const renderQualityOptions = () => {
            if (!hls || destroyed) return;
            const levels = hls.levels || [];
            // HLS manifests often expose several encodes for the same
            // resolution. Show one stable choice per height, preferring the
            // highest-bitrate rendition, while keeping its real HLS level id.
            const byHeight = new Map();
            levels.forEach((level, index) => {
              const key = level.height ? 'height:' + level.height : 'level:' + index;
              const previous = byHeight.get(key);
              if (!previous || Number(level.bitrate || 0) > Number(previous.level.bitrate || 0)) {
                byHeight.set(key, { level, index });
              }
            });
            const choices = [...byHeight.values()].sort((a, b) =>
              Number(a.level.height || 0) - Number(b.level.height || 0) ||
              Number(a.level.bitrate || 0) - Number(b.level.bitrate || 0)
            );
            quality.innerHTML = '<option value="-1">Авто</option>' + choices.map(({ level, index }) => {
              const height = level.height ? level.height + 'p' : (level.name || 'Уровень ' + (index + 1));
              const bitrate = level.bitrate ? ' · ' + Math.round(level.bitrate / 1000) + ' кбит/с' : '';
              return '<option value="' + index + '">' + esc(height + bitrate) + '</option>';
            }).join('');
            quality.disabled = choices.length === 0;
            diag('Список качества обновлён', {
              detail: choices.length + ' вариантов из ' + levels.length + ' HLS-уровней'
            });
            // Keep the user's Auto/manual choice stable. currentLevel is the
            // rendition currently in the buffer, not the selected UI mode.
            quality.value = String(selectedHlsQuality);
          };
          const renderAudioOptions = () => {
            if (!hls || destroyed) return;
            const tracks = hls.audioTracks || [];
            audioSelect.innerHTML = tracks.map((track, index) => {
              const lang = String(track.lang || track.language || '').toLowerCase();
              const name = String(track.name || track.label || '').trim();
              const languageName = /^ru/.test(lang) ? 'Русский' : /^en/.test(lang) ? 'English' : lang ? lang.toUpperCase() : '';
              const label = name || languageName || ('Дорожка ' + (index + 1));
              return '<option value="' + index + '">' + esc(label) + '</option>';
            }).join('') || '<option value="-1">Одна дорожка</option>';
            audioSelect.disabled = tracks.length < 2;
            if (tracks.length) {
              const russianIndex = tracks.findIndex(track => /^(ru|rus)(-|$)/i.test(String(track.lang || track.language || '')) || /russian|русск/i.test(String(track.name || track.label || '')));
              const preferred = russianIndex >= 0 ? russianIndex : Math.max(0, hls.audioTrack);
              hls.audioTrack = preferred;
              audioSelect.value = String(preferred);
            }
          };
          hls.on(HlsCtor.Events.LEVELS_UPDATED, renderQualityOptions);
          hls.on(HlsCtor.Events.LEVEL_SWITCHING, (_event, data) => {
            const level = hls?.levels?.[data?.level];
            diag('HLS: переход на качество', {
              detail: 'level=' + data?.level + ' · ' + (level?.height || '?') + 'p'
            });
          });
          hls.on(HlsCtor.Events.LEVEL_SWITCHED, (_event, data) => {
            const level = hls?.levels?.[data?.level];
            diag('HLS: качество применено', {
              detail: 'level=' + data?.level + ' · ' + (level?.height || '?') + 'p · video=' + video.videoWidth + 'x' + video.videoHeight
            });
          });
          hls.on(HlsCtor.Events.MANIFEST_PARSED, renderQualityOptions);
          hls.on(HlsCtor.Events.AUDIO_TRACKS_UPDATED, () => { renderAudioOptions(); preferRussianAudio(); });
          hls.on(HlsCtor.Events.AUDIO_TRACK_SWITCHED, () => {
            if (hls && hls.audioTrack >= 0) audioSelect.value = String(hls.audioTrack);
          });
          hls.on(HlsCtor.Events.MANIFEST_PARSED, () => { renderAudioOptions(); preferRussianAudio(); });
          hls.on(HlsCtor.Events.MANIFEST_LOADING, (_event, data) => diag('HLS: загрузка manifest', { provider, instance: selected.instance, detail: safeUrl(data?.url) }));
          hls.on(HlsCtor.Events.MANIFEST_LOADED, (_event, data) => diag('HLS: manifest получен', { provider, detail: 'уровней=' + (data?.levels?.length ?? '?') }));
          hls.on(HlsCtor.Events.MANIFEST_PARSED, (_event, data) => diag('HLS: manifest разобран', { provider, detail: 'уровней=' + (data?.levels?.length ?? '?') + ', аудио=' + (hls?.audioTracks?.length ?? 0) }));
          hls.on(HlsCtor.Events.FRAG_LOADING, (_event, data) => diag('HLS: запрос фрагмента', { provider, detail: 'sn=' + (data?.frag?.sn ?? '?') + ' · ' + safeUrl(data?.frag?.url) }));
          hls.on(HlsCtor.Events.FRAG_LOADED, (_event, data) => diag('HLS: фрагмент загружен', { provider, detail: 'sn=' + (data?.frag?.sn ?? '?') + ' · bytes=' + (data?.payload?.byteLength ?? '?') }));
          hls.on(HlsCtor.Events.ERROR, (_event, data) => {
            let errorHost = '';
            try { errorHost = data?.url ? new URL(data.url).hostname : ''; } catch {}
            const errorStatus = data?.response?.code || data?.networkDetails?.status;
            diag('HLS ошибка: ' + (data?.details || data?.type || 'unknown'), { provider, status: errorStatus, host: errorHost, detail: 'fatal=' + Boolean(data?.fatal) + ' · ' + (data?.reason || '') });
            if (data?.fatal && !destroyed) {
              source.textContent = 'Ошибка HLS-потока';
              let failedHost = '';
              try { failedHost = data?.url ? new URL(data.url).hostname : ''; } catch {}
              const statusCode = data?.response?.code || data?.networkDetails?.status;
              const detail = [
                data?.details,
                statusCode ? 'HTTP ' + statusCode : '',
                failedHost ? 'host ' + failedHost : '',
                data?.reason
              ].filter(Boolean).join(' · ');
              // A 403 commonly means an instance's signed HLS segment URL has
              // expired or is bound to another egress. Try the next instance
              // stream automatically before showing a terminal error.
              const nextIndex = activeUrls.findIndex((candidate, index) => index > activeIndex && candidate.isHls);
              if ((Number(statusCode) === 403 || Number(statusCode) === 408 || Number(statusCode) === 429 || Number(statusCode) >= 500 || data?.type === HlsCtor.ErrorTypes.NETWORK_ERROR) && nextIndex >= 0) {
                activeIndex = nextIndex;
                clearHls();
                hlsQualityMode = false;
                source.textContent = '403 · пробуем резервный HLS-источник';
                const fallback = new HlsCtor({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30,
            abrBandWidthFactor: 0.8,
            abrBandWidthUpFactor: 0.5,
            abrEwmaDefaultEstimate: 1000000,
            abrEwmaFastVoD: 5,
            abrEwmaSlowVoD: 9 });
                hls = fallback;
                fallback.on(HlsCtor.Events.ERROR, (_retryEvent, retryData) => {
                  if (retryData?.fatal && !destroyed && hls === fallback) {
                    const retryStatus = retryData?.response?.code || retryData?.networkDetails?.status;
                    if (Number(retryStatus) === 403 || Number(retryStatus) === 408 || Number(retryStatus) === 429 || Number(retryStatus) >= 500 || retryData?.type === HlsCtor.ErrorTypes.NETWORK_ERROR) {
                      // Advance to another independent instance URL if available.
                      const following = activeUrls.findIndex((candidate, index) => index > activeIndex && candidate.isHls);
                      if (following >= 0) {
                        activeIndex = following;
                        clearHls();
                        const nextHls = new HlsCtor({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30,
            abrBandWidthFactor: 0.8,
            abrBandWidthUpFactor: 0.5,
            abrEwmaDefaultEstimate: 1000000,
            abrEwmaFastVoD: 5,
            abrEwmaSlowVoD: 9 });
                        hls = nextHls;
                        nextHls.on(HlsCtor.Events.ERROR, (_nextEvent, nextData) => {
                          if (nextData?.fatal && !destroyed && hls === nextHls) {
                            const nextStatus = nextData?.response?.code || nextData?.networkDetails?.status;
                            setOverlay('Не удалось подключить резервный поток',
                              (nextData?.details || 'Ошибка HLS') + (nextStatus ? ' · HTTP ' + nextStatus : ''), true);
                            showNativeFallbackOption('Резервный HLS-источник тоже не сработал.');
                          }
                        });
                        nextHls.loadSource(activeUrls[following].url);
                        nextHls.attachMedia(video);
                        source.textContent = 'Резервный источник · ' + (activeUrls[following].instance || provider);
                        return;
                      }
                    }
                    setOverlay('Не удалось воспроизвести HLS-поток',
                      retryData?.details || 'Резервные источники также отклонили запрос.', true);
                    showNativeFallbackOption('Резервные HLS-источники не сработали.');
                  }
                });
                fallback.loadSource(activeUrls[nextIndex].url);
                fallback.attachMedia(video);
                return;
              }
              setOverlay('Не удалось воспроизвести HLS-поток',
                detail || 'Источник найден, но передача сегментов завершилась ошибкой. Попробуйте повторить подключение.', true);
              showNativeFallbackOption('HLS-источник отклонил сегменты.');
            }
          });
          hls.loadSource(selected.url);
          hls.attachMedia(video);
        } else {
          video.src = selected.url;
          video.load();
        }
        // Keep the loading layer until the browser has decoded the first frame.
        // Attaching HLS or assigning video.src does not mean playback is ready.
        clearTimeout(startupTimer);
        startupTimer = setTimeout(() => {
          if (destroyed) return;
          if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA) {
            // Recover the UI even if a browser skipped a media readiness event.
            overlay.hidden = true;
            retry.hidden = true;
            updatePlayState();
            startupTimer = null;
            return;
          }
          diag('Долгое ожидание первого кадра', {
            provider,
            instance: selected.instance,
            detail: 'readyState=' + video.readyState + ' · networkState=' + video.networkState
          });
          // If the preferred egress produced a manifest but no first frame,
          // retry once through the other route. Signed HLS URLs can be IP-bound.
          if (selected.route === 'direct' && !startupRouteRetryUsed) {
            startupRouteRetryUsed = true;
            diag('Первый кадр не получен · повтор через proxy', {
              provider,
              instance: selected.instance,
              detail: 'Переключаем запросы API и сегментов на один proxy-egress'
            });
            load('proxy');
            return;
          }
          // Do not block the player with a fatal overlay: the stream can still
          // recover after a long upstream delay.
          overlay.hidden = true;
          retry.hidden = false;
          retry.textContent = 'Повторить подключение';
          showNativeFallbackOption('Источник не отдал первый кадр. Можно повторить подключение или открыть стандартный плеер.');
          shell.classList.add('controls-visible');
          updatePlayState();
          startupTimer = null;
        }, 22000);
        shell.classList.add('controls-visible');
        updatePlayState();
        return;
      } catch (e) {
        diag('Источник завершился ошибкой', { provider, detail: e.message || 'ошибка' });
        failures.push(provider + ': ' + (e.message || 'ошибка'));
      }
    }
    diag('Все источники не сработали', { detail: failures.join(' · ') });
    source.textContent = 'Нет доступного источника';
    setOverlay('Серверные источники не отдали поток',
      failures.join(' · ') || 'Попробуйте повторить подключение позже.', true);
    showNativeFallbackOption('Ни один источник Veyro не ответил.');
  }

  play.addEventListener('click', togglePlay);
  centerPlay.addEventListener('click', togglePlay);
  video.addEventListener('click', togglePlay);
  video.addEventListener('play', () => { updatePlayState(); armStallWatch(); });
  video.addEventListener('pause', () => { clearTimeout(stallTimer); stallTimer = null; updatePlayState(); });
  video.addEventListener('timeupdate', () => { updateTime(); armStallWatch(); });
  video.addEventListener('durationchange', updateTime);
  video.addEventListener('loadedmetadata', updateTime);
  const revealReadyPlayer = () => {
    clearTimeout(startupTimer);
    startupTimer = null;
    overlay.hidden = true;
    retry.hidden = true;
    nativeFallbackButton.hidden = true;
  };
  video.addEventListener('loadeddata', revealReadyPlayer);
  video.addEventListener('canplay', revealReadyPlayer);
  video.addEventListener('ended', () => { updatePlayState(); shell.classList.add('controls-visible'); });
  video.addEventListener('waiting', () => {
    if (!destroyed) source.textContent = 'Буферизация…';
    armStallWatch();
  });
  video.addEventListener('stalled', armStallWatch);
  video.addEventListener('playing', () => {
    revealReadyPlayer();
    source.textContent = 'Воспроизводится через Veyro';
    armStallWatch();
  });
  video.addEventListener('error', () => {
    diag('HTMLVideoElement error', { detail: 'code=' + (video.error?.code ?? '?') + ' · message=' + (video.error?.message || '') });
    if (!destroyed && video.currentSrc) {
      source.textContent = 'Ошибка потока';
      setOverlay('Поток оборвался или не поддерживается браузером',
        'Повторите подключение или откройте стандартный YouTube-плеер.', true);
      showNativeFallbackOption('Поток Veyro завершился с ошибкой.');
    }
  });

  progress.addEventListener('input', () => {
    if (Number.isFinite(video.duration) && video.duration > 0) {
      video.currentTime = Number(progress.value) / 1000 * video.duration;
      updateTime();
    }
  });
  quality.addEventListener('change', () => {
    if (hlsQualityMode && hls) {
      const requestedLevel = Number(quality.value);
      // nextLevel asks hls.js to switch at the next safe fragment boundary.
      // Unlike currentLevel it does not immediately flush the whole buffer;
      // unlike loadLevel it can abort a stalled in-flight fragment and request
      // the selected rendition, which matters when the current quality is stuck.
      selectedHlsQuality = requestedLevel;
      const requested = requestedLevel < 0 ? null : hls.levels?.[requestedLevel];
      const requestedLabel = requestedLevel < 0 ? 'Авто' :
        (requested?.height || 'уровень ' + requestedLevel) + 'p';
      hls.nextLevel = requestedLevel;
      quality.value = String(requestedLevel);
      diag('Запрошено переключение качества HLS', {
        detail: requestedLabel + ' · next=' + hls.nextLevel +
          ' · load=' + hls.loadLevel +
          ' · current=' + hls.currentLevel +
          ' · auto=' + hls.autoLevelEnabled
      });
      return;
    }
    const selected = activeUrls[Number(quality.value)];
    if (!selected) return;
    const position = video.currentTime || 0;
    const wasPlaying = !video.paused;
    clearHls();
    hlsQualityMode = false;
    audioSelect.disabled = true;
    audioSelect.innerHTML = '<option value="-1">Аудио встроено</option>';
    if (selected.isHls && window.Hls?.isSupported()) {
      hls = new window.Hls({ enableWorker: true, lowLatencyMode: false, backBufferLength: 30,
            abrBandWidthFactor: 0.8,
            abrBandWidthUpFactor: 0.5,
            abrEwmaDefaultEstimate: 1000000,
            abrEwmaFastVoD: 5,
            abrEwmaSlowVoD: 9 });
      const preferRussianAudio = () => {
        if (!hls || destroyed || !Array.isArray(hls.audioTracks)) return;
        const russianIndex = hls.audioTracks.findIndex(track => {
          const language = String(track.lang || track.language || '').toLowerCase();
          const name = String(track.name || track.label || '').toLowerCase();
          return /^(ru|rus)(-|$)/.test(language) || /russian|русск/.test(name);
        });
        if (russianIndex >= 0) hls.audioTrack = russianIndex;
      };
      const replacement = hls;
      replacement.on(window.Hls.Events.AUDIO_TRACKS_UPDATED, preferRussianAudio);
      replacement.on(window.Hls.Events.MANIFEST_PARSED, preferRussianAudio);
      replacement.on(window.Hls.Events.ERROR, (_event, data) => {
        if (destroyed || hls !== replacement) return;
        const status = data?.response?.code || data?.networkDetails?.status;
        diag('Ошибка нового HLS-потока после смены качества', {
          status, detail: (data?.details || data?.type || 'unknown') + ' · fatal=' + Boolean(data?.fatal)
        });
        if (!data?.fatal) return;
        source.textContent = 'Ошибка нового качества';
        setOverlay('Не удалось загрузить выбранное качество',
          (data?.details || 'Ошибка HLS') + (status ? ' · HTTP ' + status : '') +
          '. Попробуйте другое качество.', true);
        showNativeFallbackOption('Выбранное качество не загрузилось.');
      });
      replacement.on(window.Hls.Events.MANIFEST_PARSED, () => {
        if (destroyed || hls !== replacement) return;
        if (Number.isFinite(video.duration)) {
          video.currentTime = Math.min(position, Math.max(0, video.duration - 1));
        }
        if (wasPlaying) video.play().catch(error => {
          diag('Не удалось возобновить воспроизведение после смены качества', { detail: error.message || 'play() rejected' });
        });
      });
      replacement.loadSource(selected.url);
      replacement.attachMedia(video);
    } else {
      video.src = selected.url;
      video.load();
      video.addEventListener('loadedmetadata', function restore() {
        video.removeEventListener('loadedmetadata', restore);
        if (Number.isFinite(video.duration)) video.currentTime = Math.min(position, Math.max(0, video.duration - 1));
        if (wasPlaying) video.play().catch(() => {});
      });
    }
  });
  audioSelect.addEventListener('change', () => {
    if (!hls || !hlsQualityMode) return;
    const track = Number(audioSelect.value);
    if (Number.isInteger(track) && track >= 0 && track < (hls.audioTracks || []).length) {
      hls.audioTrack = track;
    }
  });
  volume.addEventListener('input', () => setVolume(volume.value));
  volumeButton.addEventListener('click', () => {
    video.muted = !video.muted;
    setVolume(video.muted ? 0 : (video.volume || 1));
  });
  speed.addEventListener('click', () => {
    const rates = [1, 1.25, 1.5, 1.75, 2, .5, .75];
    const next = rates[(rates.indexOf(video.playbackRate) + 1) % rates.length];
    video.playbackRate = next;
    speed.textContent = next + '×';
  });
  fullscreen.addEventListener('click', () => {
    if (document.fullscreenElement) document.exitFullscreen?.();
    else shell.requestFullscreen?.();
  });
  pip.addEventListener('click', async () => {
    try {
      if (document.pictureInPictureElement) await document.exitPictureInPicture();
      else if (document.pictureInPictureEnabled && video.requestPictureInPicture) await video.requestPictureInPicture();
    } catch {}
  });
  retry.addEventListener('click', () => load());
  nativeFallbackButton.addEventListener('click', activateNativeFallback);
  shell.addEventListener('mousemove', showControls);
  shell.addEventListener('pointerdown', showControls);
  shell.addEventListener('touchstart', showControls, { passive: true });
  shell.addEventListener('mouseleave', () => {
    clearTimeout(hideControlsTimer);
    if (!video.paused) shell.classList.remove('controls-visible');
  });
  shell.addEventListener('keydown', e => {
    if (e.target.matches('input,select,button,a')) return;
    if (e.code === 'Space') { e.preventDefault(); togglePlay(); }
    else if (e.code === 'ArrowRight') video.currentTime = Math.min(video.duration || 0, video.currentTime + 10);
    else if (e.code === 'ArrowLeft') video.currentTime = Math.max(0, video.currentTime - 10);
    else if (e.code === 'ArrowUp') setVolume(Math.min(1, video.volume + .05));
    else if (e.code === 'ArrowDown') setVolume(Math.max(0, video.volume - .05));
  });
  shell.tabIndex = 0;
  load();

  return () => {
    destroyed = true;
    clearTimeout(hideControlsTimer);
    clearTimeout(startupTimer);
    clearTimeout(stallTimer);
    clearHls();
    video.pause();
    video.removeAttribute('src');
    video.load();
    root.replaceChildren();
  };
}
