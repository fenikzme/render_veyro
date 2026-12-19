import * as yt from './youtube.js';
import {downloadStatus,bindDownloadButton} from './downloader.js';
import {routingStatus} from './routing.js';
import {mountPlayer} from './player.js';

const $ = s => document.querySelector(s);
const content = $('#content'), title = $('#pageTitle'), eyebrow = $('#eyebrow'), notice = $('#notice');
let page = 'home', activeVideo = null, activeChannel = null, searchText = '', nextPage = null;
let pageVersion = 0, playerCleanup = null;
let signedInUser = null;
let playlistsCache = [], subsCache = [], googleLoaded = false;
let saved = new Set(JSON.parse(localStorage.getItem('veyro:saved') || '[]'));
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const ago = s => { if (!s) return ''; const d = Math.max(0, Date.now() - new Date(s).getTime()), days = Math.floor(d / 86400000); return days < 1 ? 'сегодня' : days < 30 ? days + ' дн. назад' : days < 365 ? Math.floor(days / 30) + ' мес. назад' : Math.floor(days / 365) + ' г. назад'; };
const compact = n => n ? new Intl.NumberFormat('ru-RU',{notation:'compact'}).format(Number(n)) : '';
function toast(s) { const t = $('#toast'); t.textContent = '✓  ' + s; t.hidden = false; clearTimeout(toast.timer); toast.timer = setTimeout(() => t.hidden = true, 3200); }
function loading() { content.innerHTML = '<div class="loading-state"><span class="spinner"></span>Загружаем данные YouTube…</div>'; }
function error(e) { notice.innerHTML = '<div class="error-banner">⚠ ' + esc(e.message || e) + ' <button id="dismissError" aria-label="Закрыть">×</button></div>'; $('#dismissError').onclick = () => notice.innerHTML = ''; }
function clearNotice() { notice.innerHTML = ''; }
function setPage(p, heading) {
  if (page === 'watch' && p !== 'watch') {
    playerCleanup?.();
    playerCleanup = null;
  }
  page = p;
  pageVersion++;
  document.querySelectorAll('.nav-item').forEach(b => b.classList.toggle('selected', b.dataset.page === p));
  $('#regionWrap').hidden = p !== 'home';
  title.textContent = heading || ({home:'Для вас',explore:'Обзор',subscriptions:'Подписки',saved:'Сохранённое',playlists:'Плейлисты',settings:'Настройки',search:'Результаты: ' + searchText,watch:'Просмотр',channel:activeChannel?.title || 'Канал'}[p] || 'Veyro');
  eyebrow.textContent = p === 'home' ? 'ВАШЕ ПРОСТРАНСТВО' : 'YOUTUBE · VEYRO';
  clearNotice();
}
function imageUrl(url) { return url ? '/api/image?url=' + encodeURIComponent(url) + (localStorage.getItem('veyro:vpn') === 'on' ? '&route=proxy' : '') : ''; }

function vpnEnabled() { return localStorage.getItem('veyro:vpn') === 'on'; }
let vpnAvailable = false;
function updateVpnButton() {
  const button = $('#vpnToggle');
  if (!button) return;
  button.textContent = vpnEnabled() ? 'VPN · ВКЛ' : 'VPN · ВЫКЛ';
  button.classList.toggle('vpn-active', vpnEnabled());
  button.disabled = !vpnAvailable;
  button.title = vpnAvailable ? 'Маршрутизация запросов Veyro через облачный узел' : 'На сервере не настроен узел VPN';
}
async function checkVpnAvailability() {
  try {
    const response = await fetch('/api/proxy-status', { cache: 'no-store' });
    const status = await response.json();
    vpnAvailable = Boolean(status.vpnAvailable);
  } catch { vpnAvailable = false; }
  updateVpnButton();
}
function cards(videos) {
  if (!videos.length) return '<div class="empty-state"><div class="empty-icon">▱</div><h3>Здесь пока пусто</h3><p>Попробуйте другой раздел или поисковый запрос.</p></div>';
  return '<div class="video-grid">' + videos.map(v => { const candidates = [...(v.thumbnails || [])].sort((a,b)=>(a.width||0)-(b.width||0)).reverse().map(t=>t.url).filter(Boolean); const unique=[...new Set([...candidates, 'https://i.ytimg.com/vi/'+encodeURIComponent(v.id)+'/hqdefault.jpg', 'https://i.ytimg.com/vi/'+encodeURIComponent(v.id)+'/mqdefault.jpg', 'https://i.ytimg.com/vi/'+encodeURIComponent(v.id)+'/default.jpg'])]; return '<article class="video-card"><button class="thumb" data-video="' + esc(v.id) + '" aria-label="Открыть ' + esc(v.title) + '"><img loading="lazy" data-fallbacks="' + esc(JSON.stringify(unique)) + '" data-fallback-index="0" src="' + esc(imageUrl(unique[0] || '')) + '" alt=""><span class="play-hover">▶</span></button><div class="video-info"><button class="avatar" data-channel="' + esc(v.channelId) + '">' + esc((v.channelTitle || 'Y')[0].toUpperCase()) + '</button><div class="video-copy"><button class="video-title" data-video="' + esc(v.id) + '">' + esc(v.title) + '</button><button class="channel-name" data-channel="' + esc(v.channelId) + '">' + esc(v.channelTitle) + '</button><div class="video-meta">' + (v.views ? compact(v.views) + ' просмотров · ' : '') + ago(v.publishedAt) + '</div></div><button class="dots" data-save="' + esc(v.id) + '" title="Сохранить">' + (saved.has(v.id) ? '▣' : '＋') + '</button></div></article>'; }).join('') + '</div>';
}
function apiSetupPrompt() { return '<div class="setup-banner"><div class="setup-icon">◉</div><div><b>Подключение YouTube Data API</b><p>Добавьте YOUTUBE_API_KEY в переменные окружения сервиса Render. Veyro не показывает вымышленные карточки.</p></div><button data-page="settings">Настроить →</button></div>'; }
async function loadHome() {
  setPage('home');
  const requestVersion = pageVersion;
  loading();
  try {
    const videos = await yt.popular($('#region').value);
    if (requestVersion !== pageVersion) return;
    content.innerHTML = cards(videos);
  } catch (e) {
    if (requestVersion !== pageVersion) return;
    error(e);
    content.innerHTML = apiSetupPrompt();
  }
}
async function doSearch(q, token) {
  if (!q.trim()) return;
  searchText = q;
  setPage('search', 'Результаты: ' + q);
  const requestVersion = pageVersion;
  loading();
  try {
    const r = await yt.search(q, token);
    if (requestVersion !== pageVersion) return;
    nextPage = r.next;
    content.innerHTML = cards(r.items) + (nextPage ? '<button class="load-more" id="loadMore">Показать ещё</button>' : '');
  } catch (e) {
    if (requestVersion !== pageVersion) return;
    error(e);
    content.innerHTML = '';
  }
}
async function openVideo(id) {
  playerCleanup?.();
  playerCleanup = null;
  history.replaceState({v:id}, '', '/?v=' + encodeURIComponent(id));
  setPage('watch');
  const requestVersion = pageVersion;
  loading();
  try {
    const video = await yt.video(id);
    if (requestVersion !== pageVersion) return;
    if (!video) throw new Error('Видео не найдено или недоступно.');
    activeVideo = video;
    renderWatch();
  } catch (e) {
    if (requestVersion === pageVersion) error(e);
  }
}
function renderWatch() {
  const v = activeVideo;
  content.innerHTML = '<section class="watch-layout"><div class="watch-main"><div class="player-wrap" id="veyroPlayer"></div><h2 class="watch-title">' + esc(v.title) + '</h2><div class="watch-channel-row"><button class="channel-avatar large" data-channel="' + esc(v.channelId) + '">' + esc((v.channelTitle || 'Y')[0].toUpperCase()) + '</button><div class="watch-channel"><b>' + esc(v.channelTitle) + '</b><span>Канал YouTube</span></div><button class="subscribe-btn" id="subscribeBtn">Подписаться</button></div><div class="watch-actions" aria-label="Действия с видео"><button id="likeBtn" type="button"><span>♡</span> Нравится</button><button id="shareBtn" type="button"><span>↗</span> Поделиться</button><button id="saveBtn" type="button"><span>▱</span> ' + (saved.has(v.id) ? 'Сохранено' : 'Сохранить') + '</button><button id="downloadBtn" type="button"><span>↓</span> Скачать</button><button id="playlistBtn" type="button"><span>☷</span> В плейлист</button></div><div id="playlistChooser"></div><div class="description-box"><b>Описание</b><p>' + compact(v.views) + ' просмотров · ' + ago(v.publishedAt) + '</p><p>' + esc(v.description) + '</p></div></div><aside class="watch-recommendations"><h3>Другие видео</h3><div id="watchRecommendations" class="recommendation-list"><div class="loading-state">Подбираем видео…</div></div></aside></section>';
  const renderVersion = pageVersion;
  const playerRoot = $('#veyroPlayer');
  mountPlayer(playerRoot, v.id).then(cleanup => {
    if (page === 'watch' && renderVersion === pageVersion && playerRoot.isConnected) playerCleanup = cleanup;
    else cleanup();
  }).catch(e => { if (page === 'watch' && renderVersion === pageVersion) error(e); });
  yt.popular($('#region').value).then(items => {
    if (page !== 'watch' || renderVersion !== pageVersion) return;
    const target = $('#watchRecommendations');
    if (!target) return;
    const recommendations = items.filter(item => item.id !== v.id).slice(0, 12);
    target.innerHTML = recommendations.length ? recommendations.map(item => {
      const thumb = 'https://i.ytimg.com/vi/' + encodeURIComponent(item.id) + '/mqdefault.jpg';
      return '<button class="recommendation-card" data-video="' + esc(item.id) + '"><img loading="lazy" src="' + esc(imageUrl(thumb)) + '" alt=""><span><b>' + esc(item.title) + '</b><small>' + esc(item.channelTitle || 'YouTube') + (item.views ? ' · ' + compact(item.views) + ' просмотров' : '') + '</small></span></button>';
    }).join('') : '<p class="recommendation-empty">Пока нет рекомендаций.</p>';
  }).catch(() => {
    if (page !== 'watch' || renderVersion !== pageVersion) return;
    const target = $('#watchRecommendations');
    if (target) target.innerHTML = '<p class="recommendation-empty">Не удалось загрузить рекомендации.</p>';
  });
  $('#subscribeBtn').onclick = async () => { if (!yt.isSignedIn()) { await login(); return; } try { if (!await authorizeYouTube(true)) return; await yt.subscribe(v.channelId); toast('Подписка оформлена через YouTube.'); } catch (e) { toast(e.message); } };
  $('#likeBtn').onclick = async () => { if (!yt.isSignedIn()) { await login(); return; } try { if (!await authorizeYouTube(true)) return; await yt.like(v.id); toast('Оценка отправлена в YouTube.'); } catch (e) { toast(e.message); } };
  $('#shareBtn').onclick = async () => { const link = location.origin + '/?v=' + encodeURIComponent(v.id); try { await navigator.clipboard.writeText(link); toast('Ссылка скопирована.'); } catch { window.prompt('Ссылка на YouTube', link); } };
  $('#saveBtn').onclick = () => toggleSaved(v.id);
  bindDownloadButton($('#downloadBtn'), 'https://www.youtube.com/watch?v=' + encodeURIComponent(v.id), e => toast(e.message || 'Не удалось подключить загрузчик.'));
  $('#playlistBtn').onclick = renderPlaylistChooser;
}
function toggleSaved(id) { if (saved.has(id)) saved.delete(id); else saved.add(id); localStorage.setItem('veyro:saved', JSON.stringify([...saved])); if (activeVideo?.id === id && $('#saveBtn')) $('#saveBtn').innerHTML = '<span>▱</span> ' + (saved.has(id) ? 'Сохранено' : 'Сохранить'); toast(saved.has(id) ? 'Сохранено в Veyro' : 'Удалено из сохранённого'); }
async function renderPlaylistChooser() { const el = $('#playlistChooser'); if (!yt.isSignedIn()) { el.innerHTML = '<div class="inline-panel">Войдите через Google, чтобы добавлять видео в плейлисты YouTube.</div>'; return; } el.innerHTML = '<div class="inline-panel">Запрашиваем доступ к плейлистам…</div>'; try { if (!await authorizeYouTube(false)) return; playlistsCache = await yt.playlists(); el.innerHTML = '<div class="inline-panel"><b>Добавить в плейлист YouTube</b>' + (playlistsCache.map(p => '<button data-add-playlist="' + esc(p.id) + '">' + esc(p.title) + ' <span>Добавить</span></button>').join('') || '<p>Плейлисты не найдены.</p>') + '</div>'; } catch (e) { el.textContent = e.message; } }
async function openChannel(id) {
  if (!id) return;
  setPage('channel');
  const requestVersion = pageVersion;
  loading();
  try {
    const channel = await yt.channel(id);
    if (requestVersion !== pageVersion) return;
    if (!channel) throw new Error('Канал не найден.');
    const videos = channel.uploads ? await yt.uploads(channel.uploads) : [];
    if (requestVersion !== pageVersion) return;
    activeChannel = channel;
    title.textContent = channel.title;
    content.innerHTML = '<div class="channel-banner"></div><div class="channel-header"><div class="channel-avatar xl">' + esc(channel.title[0] || 'Y') + '</div><div><h2>' + esc(channel.title) + '</h2><p>' + esc(channel.customUrl || 'Канал YouTube') + ' · ' + compact(channel.statistics?.subscriberCount) + ' подписчиков</p></div><button class="subscribe-btn" id="channelSubscribe">Подписаться</button></div><p class="channel-description">' + esc(channel.description) + '</p><div class="section-label">Видео канала</div>' + cards(videos);
    $('#channelSubscribe').onclick = async () => {
      if (!yt.isSignedIn()) return login();
      try {
        if (!await authorizeYouTube(true)) return;
        await yt.subscribe(id);
        toast('Подписка оформлена.');
      } catch (e) { toast(e.message); }
    };
  } catch (e) {
    if (requestVersion === pageVersion) error(e);
  }
}
async function loadSaved() {
  setPage('saved');
  const requestVersion = pageVersion;
  loading();
  try {
    const rows = await Promise.all([...saved].map(id => yt.video(id)));
    if (requestVersion !== pageVersion) return;
    content.innerHTML = cards(rows.filter(Boolean));
  } catch (e) {
    if (requestVersion === pageVersion) error(e);
  }
}
async function loadSubscriptions() {
  setPage('subscriptions');
  const requestVersion = pageVersion;
  if (!yt.isSignedIn()) {
    content.innerHTML = '<div class="empty-state"><div class="empty-icon">♙</div><h3>Ваши подписки на YouTube</h3><p>Подключите Google-аккаунт, чтобы увидеть свои каналы.</p><button class="login-btn" id="connectBtn">Подключить аккаунт</button></div>';
    $('#connectBtn').onclick = login;
    return;
  }
  loading();
  try {
    if (!await authorizeYouTube(false) || requestVersion !== pageVersion) return;
    const subscriptions = await yt.subscriptions();
    if (requestVersion !== pageVersion) return;
    subsCache = subscriptions;
    const lists = await Promise.all(subsCache.slice(0,8).map(async channel => {
      const detail = await yt.channel(channel.id);
      return detail?.uploads ? yt.uploads(detail.uploads) : [];
    }));
    if (requestVersion !== pageVersion) return;
    content.innerHTML = cards(lists.flat().slice(0,24));
  } catch (e) {
    if (requestVersion === pageVersion) error(e);
  }
}
async function loadPlaylists() {
  setPage('playlists');
  const requestVersion = pageVersion;
  if (!yt.isSignedIn()) {
    content.innerHTML = '<div class="empty-state"><div class="empty-icon">☷</div><h3>Плейлисты YouTube</h3><p>Войдите, чтобы просматривать свои плейлисты.</p><button class="login-btn" id="connectBtn">Войти через Google</button></div>';
    $('#connectBtn').onclick = login;
    return;
  }
  loading();
  try {
    if (!await authorizeYouTube(false) || requestVersion !== pageVersion) return;
    const playlists = await yt.playlists();
    if (requestVersion !== pageVersion) return;
    playlistsCache = playlists;
    content.innerHTML = '<div class="playlist-list">' + playlistsCache.map(p => '<div class="playlist-row"><img src="' + esc(imageUrl(p.thumbnails?.at(-1)?.url || '')) + '" alt=""><span><b>' + esc(p.title) + '</b><small>Плейлист YouTube</small></span></div>').join('') + '</div>';
  } catch (e) {
    if (requestVersion === pageVersion) error(e);
  }
}
async function settings() {
  setPage('settings');
  const route = routingStatus(), dl = downloadStatus(), c = yt.config();
  content.innerHTML = '<section class="settings-page"><div class="settings-card vpn-settings-card"><div class="settings-card-head"><div class="settings-icon purple">◈</div><div><h3>Встроенный VPN Veyro</h3><p>Облачная маршрутизация запросов через выбранный серверный узел</p></div><span class="status-pill" id="vpnSettingsStatus">Проверяем…</span></div><div class="route-detail"><span>Режим</span><b>' + (vpnEnabled() ? 'Включён' : 'Выключен') + '</b></div><div class="route-detail"><span>Выходной узел</span><b>Render → настроенный прокси</b></div><p class="download-note">Режим влияет на поиск и передачу видеопотоков через серверный узел. Запросы Google API и миниатюры идут напрямую, чтобы не передавать токены аккаунта публичному прокси. Он не меняет системные настройки Android и не туннелирует трафик других приложений или сайтов.</p><div class="settings-actions"><button id="vpnSettingsToggle" class="secondary-btn">' + (vpnEnabled() ? 'Выключить VPN' : 'Включить VPN') + '</button><button id="vpnCheckBtn" class="secondary-btn">Проверить узел</button></div></div><div class="settings-card"><div class="settings-card-head"><div class="settings-icon">◉</div><div><h3>YouTube Data API через сервер Veyro</h3><p>Метаданные загружаются напрямую через YouTube Data API</p></div><span class="status-pill" id="proxyStatus">Проверяем…</span></div><p>API-ключ хранится на сервере Render в переменной <b>YOUTUBE_API_KEY</b>. Он не нужен в браузере и не сохраняется в localStorage.</p><div class="route-detail"><span>Маршрут API</span><b>/api/youtube/* → Google YouTube Data API</b></div><div class="route-detail"><span>Секрет API Key</span><b>Только сервер Render</b></div><label class="field-label" for="clientId">Google OAuth 2.0 Client ID</label><input class="settings-input" id="clientId" placeholder="Google OAuth Web Client ID" value="' + esc(c.clientId) + '"><div class="settings-actions"><button id="saveConfig">Сохранить OAuth Client ID</button><a href="https://dashboard.render.com/" target="_blank" rel="noreferrer">Render Environment Variables ↗</a><button class="secondary-btn" id="oauthLogin">' + (yt.isSignedIn() ? 'Аккаунт подключён' : 'Войти через Google') + '</button><button class="secondary-btn" id="logoutBtn">Отключить</button></div><p class="download-note">Вход через Google и доступ к YouTube разделены. Для просмотра подписок и плейлистов Veyro запрашивает только youtube.readonly. Разрешение youtube.force-ssl запрашивается отдельно лишь при подписке, оценке видео или добавлении видео в плейлист. Ключ API хранится на сервере Render; не публикуйте его в браузере или GitHub.</p></div><div class="settings-card"><div class="settings-card-head"><div class="settings-icon purple">◈</div><div><h3>Система маршрутизации</h3><p>Облачный видеошлюз Veyro</p></div><span class="status-pill ok">Серверный шлюз</span></div><p>' + esc(route.message) + '</p><div class="route-detail"><span>Что проксируется</span><b>Видеопотоки YouTube через Render Gateway</b></div><div class="route-detail"><span>Что не проксируется</span><b>Остальные сайты и системный трафик устройства</b></div><p class="download-note">Плеер получает совместимый видеопоток через Invidious/Piped, а затем передаёт его браузеру через /api/stream на Render. Внешнее соединение с источником выполняется с сервера Veyro (и через OUTBOUND_PROXY_URL, если он настроен). Это облачный шлюз только для видеоплеера, не VPN всего устройства.</p></div><div class="settings-card"><div class="settings-card-head"><div class="settings-icon amber">↓</div><div><h3>Скачивание через Vevioz</h3><p>Внешний Button SDK · форматы по доступности</p></div><span class="status-pill ok">SDK подключается</span></div><p>' + esc(dl.message) + '</p><div class="route-detail"><span>Передача данных аккаунта</span><b>Cookies и OAuth-токены не передаются</b></div><div class="route-detail"><span>Форматы и качество</span><b>Определяются ответом сервиса</b></div><p class="download-note">Скачивайте только материалы, которые разрешено сохранять.</p><div class="settings-actions"><a href="https://api.vevioz.com/" target="_blank" rel="noopener noreferrer">Документация Vevioz ↗</a></div></div><div class="settings-footer">Veyro Preview 0.5 · YouTube-клиент · Не связан с Google LLC.</div></section>';
  $('#saveConfig').onclick = () => { localStorage.setItem('veyro:clientId', $('#clientId').value.trim()); toast('OAuth Client ID сохранён.'); };
  $('#oauthLogin').onclick = login;
  $('#logoutBtn').onclick = logoutGoogle;
  try { const r = await fetch('/api/proxy-status',{cache:'no-store'}), status = await r.json(), pill = $('#proxyStatus'), vpnPill = $('#vpnSettingsStatus'); if (pill) { pill.textContent = status.configured ? 'API настроен' : 'Нужен серверный ключ'; pill.classList.toggle('ok', Boolean(status.configured)); } if (vpnPill) { vpnPill.textContent = status.vpnAvailable ? (vpnEnabled() ? 'VPN включён' : 'Узел готов') : 'Узел не настроен'; vpnPill.classList.toggle('ok', Boolean(status.vpnAvailable)); } } catch { if ($('#proxyStatus')) $('#proxyStatus').textContent = 'Сервер недоступен'; if ($('#vpnSettingsStatus')) $('#vpnSettingsStatus').textContent = 'Сервер недоступен'; }
}
function updateGoogleAccountUI() {
  const button = $('#loginBtn');
  if (!button) return;
  if (signedInUser) {
    const label = signedInUser.name || signedInUser.email || 'Google-аккаунт';
    button.textContent = '● ' + label;
    button.title = signedInUser.email || 'Аккаунт Google подключён';
    button.classList.add('account-connected');
  } else {
    button.textContent = '↗ Войти';
    button.title = 'Войти через Google';
    button.classList.remove('account-connected');
  }
}
function loadGoogle() { if (googleLoaded) return Promise.resolve(); return new Promise((resolve,reject) => { const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onload = () => { googleLoaded = true; resolve(); }; s.onerror = () => reject(new Error('Не удалось загрузить Google Sign-In.')); document.head.append(s); }); }
async function login() {
  let {clientId} = yt.config();
  try {
    // Prefer the centrally configured Web OAuth client; retain the local
    // setting as a backwards-compatible fallback for existing installations.
    const configResponse = await fetch('/api/auth/google/config', { cache: 'no-store' });
    if (configResponse.ok) {
      const config = await configResponse.json().catch(() => ({}));
      if (config.clientId) clientId = config.clientId;
    }
    if (!clientId) {
      toast('Google-вход ещё не настроен: добавьте GOOGLE_CLIENT_ID в Render.');
      return;
    }
    await loadGoogle();
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: 'openid email profile',
      callback: async response => {
        if (!response.access_token) { toast(response.error_description || 'Не удалось выполнить вход.'); return; }
        yt.setIdentityToken(response.access_token);
        try {
          const profileResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
            headers: { Authorization: 'Bearer ' + response.access_token },
            cache: 'no-store'
          });
          if (!profileResponse.ok) throw new Error('Google не вернул данные профиля.');
          signedInUser = await profileResponse.json();
          updateGoogleAccountUI();
          toast('Подключён аккаунт ' + (signedInUser.email || 'Google'));
          if (page === 'subscriptions') loadSubscriptions();
          if (page === 'playlists') loadPlaylists();
          if (page === 'settings') settings();
        } catch (error) {
          yt.setToken(null);
          signedInUser = null;
          updateGoogleAccountUI();
          toast(error.message || 'Не удалось загрузить профиль Google.');
        }
      }
    });
    // Force Google's native account chooser instead of silently reusing the last account.
    client.requestAccessToken({ prompt: 'select_account' });
  } catch (e) { toast(e.message); }
}
async function authorizeYouTube(write = false) {
  if (!yt.isSignedIn()) { await login(); return false; }
  if (yt.hasYouTubeAccess(write)) return true;
  await loadGoogle();
  let {clientId} = yt.config();
  try { const configResponse = await fetch('/api/auth/google/config', {cache: 'no-store'}); if (configResponse.ok) { const config = await configResponse.json().catch(() => ({})); if (config.clientId) clientId = config.clientId; } } catch {}
  if (!clientId) throw new Error('Google OAuth Client ID не настроен.');
  const requiredScope = write ? yt.YOUTUBE_WRITE_SCOPE : yt.YOUTUBE_READ_SCOPE;
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: requiredScope,
      include_granted_scopes: true,
      callback: response => {
        if (!response.access_token) {
          reject(new Error(response.error_description || 'Не удалось получить доступ к YouTube.'));
          return;
        }
        const grantedScopes = response.scope || requiredScope;
        yt.setToken(response.access_token, grantedScopes);
        if (!yt.hasYouTubeAccess(write)) {
          reject(new Error('Google не выдал запрошенное разрешение YouTube.'));
          return;
        }
        resolve(true);
      },
      error_callback: error => reject(new Error(error?.message || 'Не удалось открыть окно доступа YouTube.'))
    });
    client.requestAccessToken({prompt: 'consent'});
  });
}
async function restoreGoogleSession() {
  // Google GIS access tokens are intentionally kept in memory only. After a
  // reload, ask GIS for a token silently (no account chooser / consent prompt)
  // so the connected profile can be restored without persisting credentials.
  try {
    let {clientId} = yt.config();
    const configResponse = await fetch('/api/auth/google/config', {cache: 'no-store'});
    if (configResponse.ok) {
      const config = await configResponse.json().catch(() => ({}));
      if (config.clientId) clientId = config.clientId;
    }
    if (!clientId) return;
    await loadGoogle();
    await new Promise(resolve => {
      const client = google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: 'openid email profile',
        callback: async response => {
          if (!response.access_token) return resolve();
          yt.setIdentityToken(response.access_token);
          try {
            const profileResponse = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
              headers: {Authorization: 'Bearer ' + response.access_token},
              cache: 'no-store'
            });
            if (!profileResponse.ok) throw new Error('Google profile unavailable');
            signedInUser = await profileResponse.json();
            updateGoogleAccountUI();
            if (page === 'subscriptions') loadSubscriptions();
            if (page === 'playlists') loadPlaylists();
          } catch {
            yt.setIdentityToken(null);
            signedInUser = null;
            updateGoogleAccountUI();
          }
          resolve();
        },
        error_callback: () => resolve()
      });
      // Empty prompt allows GIS to reuse an existing Google authorization;
      // if it cannot, the user remains signed out and can choose Sign in.
      client.requestAccessToken({prompt: ''});
    });
  } catch {
    // Network restrictions or a revoked Google session must not block Veyro.
  }
}
function logoutGoogle() {
  const youtubeToken = yt.getYouTubeAccessToken?.();
  const identityToken = yt.getIdentityAccessToken?.();
  if (window.google?.accounts?.oauth2?.revoke) {
    if (youtubeToken) google.accounts.oauth2.revoke(youtubeToken, () => {});
    if (identityToken && identityToken !== youtubeToken) google.accounts.oauth2.revoke(identityToken, () => {});
  }
  yt.setToken(null);
  yt.setIdentityToken(null);
  signedInUser = null;
  updateGoogleAccountUI();
  toast('Google-аккаунт отключён от Veyro.');
}
function explore() { setPage('explore'); content.innerHTML = '<div class="topic-chips">' + ['Музыка','Технологии','Игры','Наука','Документальные фильмы','Спорт','История'].map(x => '<button data-topic="' + x + '">' + x + '</button>').join('') + '</div><div class="empty-state"><div class="empty-icon">◈</div><h3>Найдите что-нибудь интересное</h3><p>Выберите тему или воспользуйтесь поиском YouTube.</p></div>'; }
function navigate(p) { if (p === 'home') loadHome(); else if (p === 'explore') explore(); else if (p === 'subscriptions') loadSubscriptions(); else if (p === 'saved') loadSaved(); else if (p === 'playlists') loadPlaylists(); else if (p === 'settings') settings(); }
document.addEventListener('error', e => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.dataset.fallbacks) return;
  let candidates = [];
  try { candidates = JSON.parse(img.dataset.fallbacks); } catch { return; }
  const next = Number(img.dataset.fallbackIndex || 0) + 1;
  if (next >= candidates.length) { img.dataset.fallbacks = ''; img.classList.add('thumb-unavailable'); return; }
  img.dataset.fallbackIndex = String(next);
  img.src = imageUrl(candidates[next]);
}, true);
document.addEventListener('click', async e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.id === 'vpnCheckBtn') {
    const status = $('#vpnSettingsStatus');
    if (status) status.textContent = 'Проверяем соединение…';
    b.disabled = true;
    try {
      const response = await fetch('/api/route-check?route=proxy', { cache: 'no-store' });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(typeof result.error === 'string' ? result.error : (result.error?.message || result.error?.code || 'Проверка не пройдена') + (result.code ? ' · ' + result.code : ''));
      if (status) { status.textContent = 'Узел работает · ' + result.ip; status.classList.add('ok'); }
      toast('Прокси-маршрут отвечает. Внешний IP: ' + result.ip);
    } catch (error) {
      if (status) { status.textContent = 'Ошибка узла'; status.classList.remove('ok'); }
      toast('Проверка VPN не прошла: ' + (error.message || error));
    } finally { b.disabled = false; }
    return;
  }
  if (b.id === 'vpnToggle' || b.id === 'vpnSettingsToggle') {
    if (!vpnAvailable) { toast('Серверный узел VPN пока не настроен.'); return; }
    localStorage.setItem('veyro:vpn', vpnEnabled() ? 'off' : 'on');
    updateVpnButton();
    if ($('#vpnSettingsStatus')) $('#vpnSettingsStatus').textContent = vpnEnabled() ? 'VPN включён' : 'Узел готов';
    if ($('#vpnSettingsToggle')) $('#vpnSettingsToggle').textContent = vpnEnabled() ? 'Выключить VPN' : 'Включить VPN';
    toast(vpnEnabled() ? 'Встроенный VPN включён для запросов Veyro.' : 'Встроенный VPN выключен.');
    if (page === 'watch' && activeVideo) renderWatch();
    return;
  }
  if (b.dataset.page) { navigate(b.dataset.page); return; }
  if (b.dataset.video) { openVideo(b.dataset.video); return; }
  if (b.dataset.channel) { openChannel(b.dataset.channel); return; }
  if (b.dataset.save) { toggleSaved(b.dataset.save); return; }
  if (b.dataset.topic) { $('#searchInput').value = b.dataset.topic; doSearch(b.dataset.topic); return; }
  if (b.dataset.addPlaylist) { try { if (!await authorizeYouTube(true)) return; await yt.addToPlaylist(b.dataset.addPlaylist, activeVideo.id); toast('Видео добавлено в плейлист.'); $('#playlistChooser').innerHTML = ''; } catch (e) { toast(e.message); } return; }
  if (b.id === 'loadMore' && nextPage) {
    const requestVersion = pageVersion;
    const old = content.querySelector('.video-grid')?.outerHTML || '';
    b.disabled = true;
    try {
      const r = await yt.search(searchText,nextPage);
      if (requestVersion !== pageVersion || page !== 'search') return;
      nextPage = r.next;
      content.innerHTML = old + cards(r.items) + (nextPage ? '<button class="load-more" id="loadMore">Показать ещё</button>' : '');
    } catch (e) {
      if (requestVersion === pageVersion) {
        b.disabled = false;
        error(e);
      }
    }
  }
});
$('#searchForm').addEventListener('submit', e => { e.preventDefault(); doSearch($('#searchInput').value); });
$('#region').addEventListener('change', loadHome);
$('#loginBtn').onclick = () => signedInUser ? settings() : login();
updateGoogleAccountUI();
restoreGoogleSession();
checkVpnAvailability();
const initialVideo = new URLSearchParams(location.search).get('v');
if (initialVideo && /^[a-zA-Z0-9_-]{11}$/.test(initialVideo)) openVideo(initialVideo);
$('#notifications').onclick = () => toast('Уведомления пока не подключены.');
$('#menuToggle').onclick = () => $('#sidebar').classList.toggle('collapsed');
if (!initialVideo || !/^[a-zA-Z0-9_-]{11}$/.test(initialVideo)) loadHome();
