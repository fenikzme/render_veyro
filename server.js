import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Agent, ProxyAgent, fetch as undiciFetch } from 'undici';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 10000);

// Optional outbound proxy for all server-side fetch() requests.
// Keep credentials in Render environment variables; never log the URL.
const OUTBOUND_PROXY_URL = (process.env.OUTBOUND_PROXY_URL || '').trim();
let proxyDispatcher = null;
const directDispatcher = new Agent();
if (OUTBOUND_PROXY_URL) {
  let proxyUrl;
  try { proxyUrl = new URL(OUTBOUND_PROXY_URL); }
  catch { throw new Error('OUTBOUND_PROXY_URL is not a valid URL.'); }
  if (!['http:', 'https:'].includes(proxyUrl.protocol) || !proxyUrl.hostname || !proxyUrl.port) {
    throw new Error('OUTBOUND_PROXY_URL must be an HTTP(S) proxy URL with a host and port.');
  }
  proxyDispatcher = new ProxyAgent(OUTBOUND_PROXY_URL);
}
function wantsProxy(req, url) {
  const requested = req.headers['x-veyro-route'] === 'proxy' || url?.searchParams?.get('route') === 'proxy';
  // Never send YouTube OAuth bearer tokens or API-key requests through an untrusted public relay.
  if (url?.pathname?.startsWith('/api/youtube/') || url?.pathname === '/api/image') return false;
  // Invidious HLS manifests and their signed media segments are tied to the
  // outbound IP that created the URL. Keep player API requests and every
  // subsequent stream-relay request on the same configured proxy egress;
  // direct-first fallback can silently change IP and invalidate signatures.
  const mediaRequest = url?.pathname?.startsWith('/api/player/') || url?.pathname === '/api/stream';
  if (mediaRequest && proxyDispatcher) return true;
  return requested;
}
async function routedFetch(target, init, req, url) {
  const useProxy = wantsProxy(req, url);
  if (useProxy && !proxyDispatcher) throw new Error('Встроенный VPN недоступен: серверный узел не настроен.');
  if (useProxy) return undiciFetch(target, { ...init, dispatcher: proxyDispatcher });

  const canFallback = Boolean(proxyDispatcher) &&
    (url?.pathname?.startsWith('/api/player/') || url?.pathname === '/api/stream');
  try {
    const direct = await undiciFetch(target, { ...init, dispatcher: directDispatcher });
    if (!canFallback || direct.ok || (direct.status < 500 && direct.status !== 403 && direct.status !== 429)) return direct;
    console.warn('[media-route] direct upstream rejected request; retrying through proxy ' +
      JSON.stringify({ path: url.pathname, status: direct.status }));
    if (direct.body) await direct.body.cancel().catch(() => {});
    return await undiciFetch(target, { ...init, dispatcher: proxyDispatcher });
  } catch (error) {
    if (!canFallback) throw error;
    console.warn('[media-route] direct fetch failed; retrying through proxy ' +
      JSON.stringify({ path: url.pathname, code: error?.cause?.code || error?.code || null }));
    return await undiciFetch(target, { ...init, dispatcher: proxyDispatcher });
  }
}
const ALLOWED = new Set(['search', 'videos', 'videos/rate', 'channels', 'playlistItems', 'playlists', 'subscriptions']);
const TYPES = { '.html':'text/html; charset=utf-8', '.js':'text/javascript; charset=utf-8', '.css':'text/css; charset=utf-8', '.svg':'image/svg+xml', '.png':'image/png', '.jpg':'image/jpeg', '.webp':'image/webp', '.json':'application/json; charset=utf-8' };

function send(res, status, data, type='application/json; charset=utf-8') {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(typeof data === 'string' ? data : JSON.stringify(data));
}

async function readBody(req) {
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > 1024 * 1024) throw new Error('Request body too large'); chunks.push(chunk); }
  return Buffer.concat(chunks);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (url.pathname === '/api/auth/google/config') {
      if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed.' } });
      // OAuth client IDs are public identifiers, not secrets. Keep the canonical
      // value in Render so users do not have to paste it into browser settings.
      return send(res, 200, { clientId: process.env.GOOGLE_CLIENT_ID || '' });
    }
    if (url.pathname === '/api/proxy-status') {
      return send(res, 200, { configured: Boolean(process.env.YOUTUBE_API_KEY), mode: 'render-media-gateway', mediaGatewayAvailable: true, outboundProxyConfigured: Boolean(OUTBOUND_PROXY_URL), vpnAvailable: Boolean(proxyDispatcher), outboundProxyMode: OUTBOUND_PROXY_URL ? 'configured' : 'direct', message: process.env.YOUTUBE_API_KEY ? 'YouTube Data API proxy is configured.' : 'Set YOUTUBE_API_KEY in Render environment variables.' });
    }
    if (url.pathname === '/api/route-check') {
      if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed.' } });
      const route = url.searchParams.get('route') === 'proxy' ? 'proxy' : 'direct';
      if (route === 'proxy' && !proxyDispatcher) return send(res, 503, { ok: false, route, error: 'Серверный узел не настроен.' });
      let probe;
      try {
        probe = await routedFetch('https://api.ipify.org?format=json', { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(10000) }, req, url);
      } catch (error) {
        return send(res, 502, { ok: false, route, error: error?.message || 'Fetch failed', code: error?.cause?.code || error?.code || null, cause: error?.cause?.name || null });
      }
      if (!probe.ok) return send(res, 502, { ok: false, route, error: 'Узел не ответил: HTTP ' + probe.status });
      const result = await probe.json().catch(() => ({}));
      if (!result.ip) return send(res, 502, { ok: false, route, error: 'Не удалось определить внешний IP узла.' });
      return send(res, 200, { ok: true, route, ip: result.ip });
    }
    if (url.pathname === '/api/stream') {
      if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: { message: 'Method not allowed.' } });
      const raw = url.searchParams.get('url');
      if (!raw || raw.length > 8192) return send(res, 400, { error: { message: 'Stream URL is missing or too long.' } });
      let target;
      try { target = new URL(raw); } catch { return send(res, 400, { error: { message: 'Invalid stream URL.' } }); }
      const allowedHost = host => host === 'googlevideo.com' || host.endsWith('.googlevideo.com') || host === 'c.youtube.com' || host.endsWith('.c.youtube.com') || host === 'proxy.piped.private.coffee' || host === 'player.odycdn.com' || host === 'yt.chocolatemoo53.com' || host.endsWith('.chocolatemoo53.com') || host === 'inv.nadeko.net' || host === 'invidious.nerdvpn.de' || host === 'invidious.privacyredirect.com' || host === 'www.youtube.com';
      const allowedStreamUrl = value => {
        if (value.protocol !== 'https:' || !allowedHost(value.hostname)) return false;
        if (value.hostname === 'www.youtube.com') return value.pathname.startsWith('/api/manifest/') || value.pathname.startsWith('/videoplayback');
        if (value.hostname === 'c.youtube.com' || value.hostname.endsWith('.c.youtube.com')) return /^\/videoplayback(?:\/|$)/i.test(value.pathname);
        return true;
      };
      if (!allowedStreamUrl(target)) { console.warn('[stream-relay] blocked target', target.hostname, target.pathname.split('/').slice(0, 3).join('/')); return send(res, 403, { error: { message: 'Stream host or path is not allowed.' } }); }
      const isInvidiousHost = host => host === 'yt.chocolatemoo53.com' || host.endsWith('.chocolatemoo53.com') || host === 'inv.nadeko.net' || host === 'invidious.nerdvpn.de' || host === 'invidious.privacyredirect.com';
      // Keep HLS variant and its signed media playlist on the same Invidious egress.
      // local=true makes Invidious emit its local playlist/proxy URLs instead of
      // direct GoogleVideo URLs bound to a different egress IP.
      if (isInvidiousHost(target.hostname) && /^\/api\/manifest\/hls_variant\//i.test(target.pathname)) {
        target.searchParams.set('local', 'true');
      }
      const viaInvidiousProxy = isInvidiousHost(target.hostname) && /^\/videoplayback(?:\/|$)/i.test(target.pathname);
      const requestOrigin = viaInvidiousProxy ? target.origin : 'https://www.youtube.com';
      const headers = {
        'User-Agent': req.headers['user-agent'] || 'Mozilla/5.0',
        'Accept': '*/*',
        'Referer': requestOrigin + '/',
        'Origin': requestOrigin
      };
      if (req.headers.range) headers.Range = req.headers.range;
      if (req.headers['if-range']) headers['If-Range'] = req.headers['if-range'];
      const upstream = await routedFetch(target, { method: req.method, headers, redirect: 'follow' }, req, url);
      let finalUrl;
      try { finalUrl = new URL(upstream.url); } catch { return send(res, 502, { error: { message: 'Invalid upstream stream response.' } }); }
      if (!allowedStreamUrl(finalUrl)) { console.warn('[stream-relay] blocked redirect', finalUrl.hostname, finalUrl.pathname.split('/').slice(0, 3).join('/'));
        await upstream.body?.cancel();
        return send(res, 502, { error: { message: 'Stream redirected to an untrusted host.' } });
      }
      const upstreamType = upstream.headers.get('content-type') || 'application/octet-stream';
      if (!upstream.ok) {
        const errorBody = await upstream.clone().text().catch(() => '');
        // Log only host/path and a short response excerpt; never log signed query strings.
        console.warn('[stream-relay] upstream rejected media request ' + JSON.stringify({
          status: upstream.status,
          host: finalUrl.hostname,
          path: finalUrl.pathname.slice(0, 180),
          body: errorBody.replace(/\\s+/g, ' ').slice(0, 180)
        }));
        res.setHeader('X-Veyro-Upstream-Status', String(upstream.status));
        res.setHeader('X-Veyro-Upstream-Host', finalUrl.hostname);
      }
      const isHlsManifest = /mpegurl/i.test(upstreamType) || /\.m3u8(?:$|\?)/i.test(finalUrl.pathname);
      if (isHlsManifest && req.method !== 'HEAD') {
        const manifest = await upstream.text();
        const routeSuffix = wantsProxy(req, url) ? '&route=proxy' : '';
        // Invidious HLS playlists point directly at GoogleVideo. Their URLs
        // are signed for the Invidious instance's egress IP; fetch them via
        // that same instance's /videoplayback proxy to avoid HTTP 403.
        // The HLS manifest may itself be hosted on a GoogleVideo edge.
        // The API response's instance is the only correct proxy origin for
        // signed chunks; using target.origin sends them straight back to YouTube.
        // Prefer the host that actually served the manifest. Invidious may
        // redirect HLS variant/playlist requests to its Companion; the signed
        // segments are bound to that egress, so proxying them through the API
        // instance instead can still produce HTTP 403.
        let manifestProxyOrigin = isInvidiousHost(finalUrl.hostname) ? finalUrl.origin : target.origin;
        const instanceParam = url.searchParams.get('instance');
        if (instanceParam && !isInvidiousHost(finalUrl.hostname)) {
          try {
            const instanceUrl = new URL(instanceParam);
            if (instanceUrl.protocol === 'https:' && isInvidiousHost(instanceUrl.hostname) &&
                instanceUrl.pathname === '/' && !instanceUrl.search && !instanceUrl.hash) {
              manifestProxyOrigin = instanceUrl.origin;
            }
          } catch {}
        }
        console.info('[stream-relay] HLS manifest route ' + JSON.stringify({
          requestedHost: target.hostname,
          finalHost: finalUrl.hostname,
          proxyHost: new URL(manifestProxyOrigin).hostname
        }));
        const relay = value => {
          try {
            let resolved = new URL(value, finalUrl);
            // The HLS variant manifest points its media playlist at
            // www.youtube.com. Route that playlist back through the same
            // Invidious instance with local=true; Invidious then emits
            // /videoplayback URLs carrying the original host parameter.
            if (resolved.protocol === 'https:' && resolved.hostname === 'www.youtube.com' &&
                /^\/api\/manifest\/hls_playlist\//i.test(resolved.pathname)) {
              const localPlaylist = new URL(resolved.pathname + resolved.search, manifestProxyOrigin);
              localPlaylist.searchParams.set('local', 'true');
              resolved = localPlaylist;
            }
            if (resolved.protocol === 'https:' &&
                (resolved.hostname === 'googlevideo.com' || resolved.hostname.endsWith('.googlevideo.com') ||
                 resolved.hostname === 'c.youtube.com' || resolved.hostname.endsWith('.c.youtube.com')) &&
                /^\/videoplayback(?:\/|$)/i.test(resolved.pathname)) {
              // Mirror Invidious' local HLS playlist rewrite: decode the
              // path pairs and pass the exact original GoogleVideo hostname
              // as "host". Without it Invidious guesses from fvip/mn and can
              // select a different edge, which rejects the signed segment.
              const rawPath = resolved.pathname
                .replace(/^\/videoplayback\/?/i, '')
                .replace(/\/$/, '')
                .replace(/mime\/([^/]+)\/([^/]+)/g, 'mime/$1%2F$2');
              const parts = rawPath ? rawPath.split('/') : [];
              const params = new URLSearchParams(resolved.search);
              for (let i = 0; i + 1 < parts.length; i += 2) {
                const key = decodeURIComponent(parts[i]);
                const value = decodeURIComponent(parts[i + 1].replace(/\+/g, '%20'));
                if (key) params.set(key, value);
              }
              const chunkHost = params.get('hls_chunk_host') || '';
              const fvip = chunkHost.match(/r(\d+)---/i)?.[1];
              if (fvip && !params.has('fvip')) params.set('fvip', fvip);
              params.set('host', resolved.hostname);
              params.delete('local');
              const proxied = new URL(manifestProxyOrigin + '/videoplayback');
              proxied.search = params.toString();
              resolved = proxied;
            }
            if (!allowedStreamUrl(resolved)) return value;
            return '/api/stream?url=' + encodeURIComponent(resolved.href) + routeSuffix;
          } catch { return value; }
        };
        const rewritten = manifest
          .replace(/URI="([^"]+)"/g, (match, value) => 'URI="' + relay(value) + '"')
          .split(/\r?\n/)
          .map(line => {
            const trimmed = line.trim();
            if (!trimmed || trimmed.startsWith('#')) return line;
            return relay(trimmed);
          })
          .join('\n');
        res.writeHead(upstream.status, {
          'Content-Type': 'application/vnd.apple.mpegurl; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff'
        });
        return res.end(rewritten);
      }
      // Some public Invidious instances intermittently answer signed HLS
      // segment requests with HTTP 200 but an empty body. Passing that through
      // makes hls.js report fragParsingError and permanently stalls playback.
      // Buffer only video segment responses so an empty response can be retried
      // on the same egress before it reaches the browser.
      let segmentBytes = null;
      if (/^\\/videoplayback(?:\\/|$)/i.test(target.pathname) && req.method === 'GET') {
        for (let attempt = 0; attempt < 3; attempt++) {
          segmentBytes = Buffer.from(await upstream.arrayBuffer());
          if (segmentBytes.length > 0) break;
          if (attempt < 2) {
            console.warn('[stream-relay] empty HLS segment; retrying ' + JSON.stringify({
              host: finalUrl.hostname, attempt: attempt + 1, status: upstream.status
            }));
            upstream = await routedFetch(target, { method: req.method, headers, redirect: 'follow' }, req, url);
            if (!upstream.ok) break;
          }
        }
        if (!segmentBytes.length) {
          console.warn('[stream-relay] empty HLS segment after retries ' + JSON.stringify({
            host: finalUrl.hostname, status: upstream.status
          }));
          return send(res, 502, { error: { message: 'Upstream returned an empty HLS segment.' } });
        }
      }
      const responseHeaders = {
        'Content-Type': upstreamType,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Accept-Ranges': upstream.headers.get('accept-ranges') || 'bytes',
        'X-Veyro-Upstream-Host': finalUrl.hostname,
        'X-Veyro-Upstream-Status': String(upstream.status)
      };
      const upstreamLength = upstream.headers.get('content-length');
      if (upstreamLength !== null) responseHeaders['X-Veyro-Upstream-Length'] = upstreamLength;
      for (const name of ['content-length','content-range']) {
        const value = upstream.headers.get(name);
        if (value) responseHeaders[name] = value;
      }
      res.writeHead(upstream.status, responseHeaders);
      if (req.method === 'HEAD' || (!upstream.body && !segmentBytes)) return res.end();
      if (segmentBytes) {
        res.setHeader('Content-Length', String(segmentBytes.length));
        return res.end(segmentBytes);
      }
      const { Readable } = await import('node:stream');
      Readable.fromWeb(upstream.body).on('error', () => res.destroy()).pipe(res);
      return;
    }
    if (url.pathname.startsWith('/api/player/')) {
      if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed.' } });
      const parts = url.pathname.split('/').filter(Boolean);
      const provider = parts[2], id = parts[3] || '';
      if (!['invidious','piped'].includes(provider) || !/^[a-zA-Z0-9_-]{6,20}$/.test(id)) return send(res, 400, { error: { message: 'Invalid player request.' } });
      const safeHttps = value => { try { const u = new URL(value); return u.protocol === 'https:' ? u : null; } catch { return null; } };
      const getJson = async (target, ms=9000) => {
        const r = await routedFetch(target, { headers:{Accept:'application/json'}, signal:AbortSignal.timeout(ms), redirect:'error' }, req, url);
        const contentType = (r.headers.get('content-type') || 'unknown').split(';')[0];
        const body = await r.text();
        if (!r.ok) throw new Error('Upstream HTTP ' + r.status + ' (' + contentType + ')');
        if (!contentType.includes('json')) {
          const preview = body.replace(/\\s+/g, ' ').slice(0, 100);
          throw new Error('Upstream returned non-JSON (' + contentType + '): ' + (preview || 'empty response'));
        }
        try { return JSON.parse(body); }
        catch { throw new Error('Upstream returned invalid JSON (' + contentType + ').'); }
      };
      const instances = [];
      let lastError = 'No candidate instances found.';
      const failures = [];
      if (provider === 'invidious') {
        // Known public instance with a working API and HLS endpoint; keep it as a fallback if the directory is unreachable.
        instances.push('https://yt.chocolatemoo53.com', 'https://inv.nadeko.net', 'https://invidious.nerdvpn.de', 'https://invidious.privacyredirect.com');
        if (process.env.INVIDIOUS_INSTANCES) instances.push(...process.env.INVIDIOUS_INSTANCES.split(','));
        try {
          const list = await getJson('https://api.invidious.io/instances.json?sort_by=health', 7000);
          for (const entry of Array.isArray(list) ? list : []) {
            const meta = entry[1] || {}, base = safeHttps(meta.uri || ('https://' + entry[0]));
            if (base && meta.type === 'https' && meta.api !== false) instances.push(base.origin);
          }
        } catch (error) { lastError = 'Instance directory: ' + (error.message || 'request failed'); }
      } else {
        instances.push('https://api.piped.private.coffee', 'https://pipedapi.kavin.rocks', 'https://pipedapi.adminforge.de', 'https://pipedapi.privacyredirect.com', 'https://pipedapi.in.projectsegfau.lt');
        if (process.env.PIPED_INSTANCES) instances.push(...process.env.PIPED_INSTANCES.split(','));
        try {
          const list = await getJson('https://piped-instances.kavin.rocks/', 7000);
          for (const item of Array.isArray(list) ? list : []) {
            const base = safeHttps(typeof item === 'string' ? item : (item.api_url || item.apiUrl || item.url));
            if (base) instances.push(base.origin);
          }
        } catch (error) { lastError = 'Instance directory: ' + (error.message || 'request failed'); }
      }
      const bases = [...new Set(instances.map(safeHttps).filter(Boolean).map(u => u.origin))].slice(0, 7);
      // Query instances concurrently. The old sequential loop could spend
      // 10 seconds on every dead instance before reaching the one healthy host;
      // Render then returned 502 even though a usable instance existed.
      // Keep each request bounded and collect every successful fallback.
      const collected = [];
      const results = await Promise.allSettled(bases.map(async base => {
        const data = provider === 'invidious'
          ? await getJson(base + '/api/v1/videos/' + encodeURIComponent(id) + '?local=true', 16000)
          : await getJson(base + '/streams/' + encodeURIComponent(id), 16000);
        const raw = provider === 'invidious' ? (data.formatStreams || []) : (data.videoStreams || []).filter(s => !s.videoOnly);
        const streams = raw.filter(s => safeHttps(s.url)).map(s => ({
          provider, url: s.url, quality: s.qualityLabel || s.quality || s.resolution || 'Авто',
          container: s.container || s.format || s.type || s.mimeType || 'video',
          instance: base
        }));
        if (provider === 'invidious' && !streams.length && safeHttps(data.hlsUrl)) {
          streams.push({ provider, url: data.hlsUrl, quality: 'Авто · HLS', container: 'HLS', instance: base });
        }
        if (!streams.length) throw new Error('API returned no supported video streams for this video ID.');
        return streams;
      }));
      results.forEach((result, index) => {
        if (result.status === 'fulfilled') collected.push(...result.value);
        else {
          const failure = bases[index] + ': ' + (result.reason?.message || 'request failed');
          failures.push(failure);
          lastError = failure;
        }
      });
      if (collected.length) {
        const unique = [...new Map(collected.map(stream => [stream.url, stream])).values()];
        return send(res, 200, { provider, streams: unique, instancesChecked: bases.length, instancesWithStreams: new Set(unique.map(s => s.instance)).size });
      }
      const diagnostic = { provider, candidates: bases, failures, lastError };
      if (url.searchParams.get('debug') === '1') return send(res, 200, { ok: false, ...diagnostic });
      return send(res, 502, { error: { message: 'Нет доступного потока от ' + provider + '.', detail: lastError } });
    }
    if (url.pathname === '/api/image') {
      if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed.' } });
      const raw = url.searchParams.get('url');
      if (!raw || raw.length > 2048) return send(res, 400, { error: { message: 'Image URL is missing or too long.' } });
      let target;
      try { target = new URL(raw); } catch { return send(res, 400, { error: { message: 'Invalid image URL.' } }); }
      const imageHosts = new Set(['i.ytimg.com', 'img.youtube.com', 'yt3.ggpht.com', 'yt3.googleusercontent.com']);
      const videoThumbPath = /^\/(vi|vi_webp|an_webp|a|sb)\//.test(target.pathname);
      const channelImagePath = target.hostname === 'yt3.ggpht.com' || target.hostname === 'yt3.googleusercontent.com';
      const safeImagePath = !target.pathname.includes('..') && !/%2f|%5c/i.test(target.pathname) && target.pathname.length < 1024;
      if (target.protocol !== 'https:' || !imageHosts.has(target.hostname) || !safeImagePath || (!videoThumbPath && !channelImagePath)) {
        return send(res, 403, { error: { message: 'Image host or path is not allowed.' } });
      }
      const upstream = await routedFetch(target, { headers: { Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' }, signal: AbortSignal.timeout(12000) }, req, url);
      const type = upstream.headers.get('content-type') || '';
      if (!upstream.ok || !type.startsWith('image/')) return send(res, upstream.status || 502, { error: { message: 'Thumbnail source unavailable.' } });
      const bytes = Buffer.from(await upstream.arrayBuffer());
      if (bytes.length > 5 * 1024 * 1024) return send(res, 413, { error: { message: 'Image is too large.' } });
      res.writeHead(200, { 'Content-Type': type, 'Content-Length': bytes.length, 'Cache-Control': 'public, max-age=86400, stale-while-revalidate=604800', 'X-Content-Type-Options': 'nosniff' });
      return res.end(bytes);
    }
    if (url.pathname.startsWith('/api/youtube/')) {
      if (!process.env.YOUTUBE_API_KEY) return send(res, 503, { error: { message: 'Server API key is not configured.' } });
      const endpoint = url.pathname.slice('/api/youtube/'.length).replace(/^\/+|\/+$/g, '');
      if (!ALLOWED.has(endpoint)) return send(res, 404, { error: { message: 'YouTube API endpoint is not allowed.' } });
      if (!['GET', 'POST'].includes(req.method)) return send(res, 405, { error: { message: 'Method not allowed.' } });
      const upstream = new URL(`https://www.googleapis.com/youtube/v3/${endpoint}`);
      for (const [key, value] of url.searchParams) upstream.searchParams.append(key, value);
      upstream.searchParams.set('key', process.env.YOUTUBE_API_KEY);
      const headers = { Accept: 'application/json' };
      if (req.headers.authorization) headers.Authorization = req.headers.authorization;
      let body;
      if (req.method === 'POST') { headers['Content-Type'] = req.headers['content-type'] || 'application/json'; body = await readBody(req); }
      const response = await routedFetch(upstream, { method: req.method, headers, body }, req, url);
      const payload = await response.text();
      return send(res, response.status, payload, response.headers.get('content-type') || 'application/json; charset=utf-8');
    }
    let pathname = decodeURIComponent(url.pathname);
    if (pathname === '/') pathname = '/index.html';
    const file = path.resolve(ROOT, `.${pathname}`);
    if (!file.startsWith(ROOT + path.sep) && file !== ROOT) return send(res, 403, 'Forbidden', 'text/plain; charset=utf-8');
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) return send(res, 404, 'Not found', 'text/plain; charset=utf-8');
    const content = await readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream', 'X-Content-Type-Options': 'nosniff' });
    res.end(content);
  } catch (error) {
    send(res, error.message === 'Request body too large' ? 413 : 500, { error: { message: error.message || 'Internal server error' } });
  }
});
server.listen(PORT, '0.0.0.0', () => console.log(`Veyro listening on ${PORT}`));
