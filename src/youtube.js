const BASE = '/api/youtube';
export const YOUTUBE_READ_SCOPE = 'https://www.googleapis.com/auth/youtube.readonly';
export const YOUTUBE_WRITE_SCOPE = 'https://www.googleapis.com/auth/youtube.force-ssl';
let token = null;
let tokenScopes = new Set();
let identityToken = null;
export const config = () => ({ clientId: localStorage.getItem('veyro:clientId') || '' });
export const setToken = (value, scopes = '') => {
  token = value || null;
  tokenScopes = new Set(token ? String(scopes || '').split(/\\s+/).filter(Boolean) : []);
};
export const setIdentityToken = value => { identityToken = value || null; };
export const isSignedIn = () => Boolean(identityToken || token);
export const hasYouTubeAccess = (write = false) => Boolean(token && (
  write ? tokenScopes.has(YOUTUBE_WRITE_SCOPE) :
    (tokenScopes.has(YOUTUBE_READ_SCOPE) || tokenScopes.has(YOUTUBE_WRITE_SCOPE))
));
export const getAccessToken = () => token || identityToken;
export const getYouTubeAccessToken = () => token;
export const getIdentityAccessToken = () => identityToken;

async function request(path, params = {}, { method = 'GET', body, auth = false } = {}) {
  const url = new URL(`${BASE}/${path}`, window.location.origin);
  Object.entries(params).forEach(([name, value]) => { if (value !== undefined && value !== null) url.searchParams.set(name, String(value)); });
  const headers = { Accept: 'application/json', 'X-Veyro-Route': localStorage.getItem('veyro:vpn') === 'on' ? 'proxy' : 'direct' };
  if (auth && token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const reason = data?.error?.errors?.[0]?.reason;
    if (reason === 'quotaExceeded') throw new Error('Дневная квота YouTube API исчерпана.');
    throw new Error(data?.error?.message || `Veyro API: ${response.status}`);
  }
  return data;
}
const thumbnails = snippet => Object.values(snippet?.thumbnails || {}).filter(Boolean).sort((a, b) => (a.width || 0) - (b.width || 0));
const mapVideo = item => ({ id: item.id?.videoId || item.id, title: item.snippet?.title || 'Без названия', channelId: item.snippet?.channelId || '', channelTitle: item.snippet?.channelTitle || 'YouTube', description: item.snippet?.description || '', publishedAt: item.snippet?.publishedAt || '', thumbnails: thumbnails(item.snippet), views: item.statistics?.viewCount });
const mapChannel = item => ({ id: item.id?.channelId || item.id, title: item.snippet?.title || 'Канал', description: item.snippet?.description || '', thumbnails: thumbnails(item.snippet), customUrl: item.snippet?.customUrl });
export async function popular(region = 'FI') { const data = await request('videos', { part: 'snippet,statistics', chart: 'mostPopular', regionCode: region, maxResults: 24 }); return (data.items || []).map(mapVideo); }
export async function search(query, pageToken) { const data = await request('search', { part: 'snippet', type: 'video', q: query, maxResults: 24, pageToken, videoEmbeddable: 'true' }); return { items: (data.items || []).map(mapVideo), next: data.nextPageToken }; }
export async function video(id) { const data = await request('videos', { part: 'snippet,statistics,contentDetails', id }); return data.items?.[0] ? mapVideo(data.items[0]) : null; }
export async function channel(id) { const data = await request('channels', { part: 'snippet,statistics,contentDetails', id }); const item = data.items?.[0]; return item ? { ...mapChannel(item), statistics: item.statistics, uploads: item.contentDetails?.relatedPlaylists?.uploads } : null; }
export async function uploads(playlistId) { const data = await request('playlistItems', { part: 'snippet,contentDetails', playlistId, maxResults: 24 }); return (data.items || []).map(item => mapVideo({ id: item.contentDetails.videoId, snippet: item.snippet })); }
export async function subscriptions() { const data = await request('subscriptions', { part: 'snippet', mine: 'true', maxResults: 50 }, { auth: true }); return (data.items || []).map(item => mapChannel({ id: item.snippet.resourceId.channelId, snippet: item.snippet })); }
export async function subscribe(channelId) { await request('subscriptions', { part: 'snippet' }, { method: 'POST', auth: true, body: { snippet: { resourceId: { kind: 'youtube#channel', channelId } } } }); }
export async function like(id, rating = 'like') { await request('videos/rate', { id, rating }, { method: 'POST', auth: true }); }
export async function playlists() { const data = await request('playlists', { part: 'snippet', mine: 'true', maxResults: 50 }, { auth: true }); return (data.items || []).map(item => ({ id: item.id, title: item.snippet.title, description: item.snippet.description, thumbnails: thumbnails(item.snippet) })); }
export async function addToPlaylist(playlistId, videoId) { await request('playlistItems', { part: 'snippet' }, { method: 'POST', auth: true, body: { snippet: { playlistId, resourceId: { kind: 'youtube#video', videoId } } } }); }
