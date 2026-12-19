const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function getStreams(provider, id) {
  const vpn = localStorage.getItem('veyro:vpn') === 'on';
  const response = await fetch('/api/player/' + provider + '/' + encodeURIComponent(id), { cache: 'no-store', headers: { 'X-Veyro-Route': vpn ? 'proxy' : 'direct' } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !Array.isArray(data.streams)) throw new Error(data?.error?.detail || data?.error?.message || provider + ' недоступен');
  return data.streams.filter(item => {
    try {
      const u = new URL(item.url);
      return u.protocol === 'https:' && (u.hostname === 'googlevideo.com' || u.hostname.endsWith('.googlevideo.com') || u.hostname === 'proxy.piped.private.coffee' || u.hostname === 'player.odycdn.com') && !/audio/i.test(item.container || '');
    } catch { return false; }
  });
}

export async function mountPlayer(root, id) {
  if (!root || !/^[a-zA-Z0-9_-]{11}$/.test(String(id || ''))) {
    if (root) root.textContent = 'Некорректный идентификатор видео.';
    return () => {};
  }

  let destroyed = false;
  root.innerHTML = '<div class="veyro-player"><div class="player-overlay"><span class="player-spinner"></span><b>Ищем видеопоток через Piped…</b><small>Запросы выполняются через сервер Veyro</small></div><video controls playsinline preload="metadata"></video><div class="player-toolbar"><span id="veyroSource">Veyro Gateway</span><select id="veyroQuality" aria-label="Качество" disabled><option>Авто</option></select><button id="veyroRetry" type="button">Повторить</button></div></div>';
  const video = root.querySelector('video');
  const overlay = root.querySelector('.player-overlay');
  const sourceLabel = root.querySelector('#veyroSource');
  const quality = root.querySelector('#veyroQuality');
  const retry = root.querySelector('#veyroRetry');
  let activeUrls = [];

  const showError = message => {
    if (destroyed) return;
    overlay.innerHTML = '<b>Не удалось получить видеопоток</b><small>' + esc(message) + '</small><small>Серверный шлюз работает, но источник не отдал совместимый поток.</small>';
    overlay.hidden = false;
  };

  async function load() {
    if (destroyed) return;
    overlay.hidden = false;
    overlay.innerHTML = '<span class="player-spinner"></span><b>Подключаемся к найденному потоку…</b><small>Маршрут: браузер → Render → внешний источник</small>';
    video.pause();
    video.removeAttribute('src');
    video.load();
    quality.disabled = true;
    quality.innerHTML = '<option>Авто</option>';
    let failures = [];
    for (const provider of ['piped', 'invidious']) {
      try {
        const streams = await getStreams(provider, id);
        if (!streams.length) throw new Error('Нет совместимых MP4-потоков Google Video');
        streams.sort((a,b) => {
          const qa = Number(String(a.quality).match(/\d+/)?.[0] || 0);
          const qb = Number(String(b.quality).match(/\d+/)?.[0] || 0);
          return qb - qa;
        });
        const routeParam = localStorage.getItem('veyro:vpn') === 'on' ? '&route=proxy' : '';
        activeUrls = streams.map(s => ({ label: s.quality || 'Авто', url: '/api/stream?url=' + encodeURIComponent(s.url) + routeParam, provider }));
        quality.innerHTML = activeUrls.map((s,i) => '<option value="' + i + '">' + esc(s.label) + '</option>').join('');
        quality.disabled = activeUrls.length < 2;
        sourceLabel.textContent = 'Через Render · ' + provider;
        video.src = activeUrls[0].url;
        video.load();
        overlay.hidden = true;
        video.play().catch(() => {});
        return;
      } catch (e) { failures.push(provider + ': ' + (e.message || 'ошибка')); }
    }
    // If server-side extractors are blocked by YouTube bot checks, fall back
    // to the official embedded player in the visitor's own browser session.
    if (!destroyed) {
      video.hidden = true;
      quality.hidden = true;
      sourceLabel.textContent = 'Официальный YouTube-плеер';
      overlay.hidden = false;
      overlay.innerHTML = '<div style="width:100%;aspect-ratio:16/9;position:relative;background:#000"><iframe title="YouTube video player" src="https://www.youtube-nocookie.com/embed/' + encodeURIComponent(id) + '?playsinline=1&rel=0" style="position:absolute;inset:0;width:100%;height:100%;border:0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share" referrerpolicy="strict-origin-when-cross-origin" allowfullscreen></iframe></div><small>Серверные источники недоступны. Пробуем официальный плеер YouTube в твоём браузере.</small><small>Если YouTube попросит подтвердить вход, это ограничение самого YouTube.</small><a href="https://www.youtube.com/watch?v=' + encodeURIComponent(id) + '" target="_blank" rel="noopener noreferrer" style="color:inherit;text-decoration:underline">Открыть видео на YouTube</a>';
    }
  }

  quality.addEventListener('change', () => {
    const selected = activeUrls[Number(quality.value)];
    if (!selected) return;
    const time = video.currentTime || 0;
    const wasPlaying = !video.paused;
    video.src = selected.url;
    video.load();
    video.currentTime = time;
    if (wasPlaying) video.play().catch(() => {});
  });
  retry.addEventListener('click', load);
  video.addEventListener('error', () => {
    if (!destroyed && video.currentSrc) showError('Ошибка передачи данных через Render. Попробуйте другой источник или повторите попытку.');
  });
  load();

  return () => {
    destroyed = true;
    video.pause();
    video.removeAttribute('src');
    video.load();
    root.replaceChildren();
  };
}
