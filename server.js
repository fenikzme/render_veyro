import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT || 10000);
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
    if (url.pathname === '/api/proxy-status') {
      return send(res, 200, { configured: Boolean(process.env.YOUTUBE_API_KEY), mode: 'server-side-youtube-data-api-proxy', message: process.env.YOUTUBE_API_KEY ? 'YouTube Data API proxy is configured.' : 'Set YOUTUBE_API_KEY in Render environment variables.' });
    }
    if (url.pathname === '/api/image') {
      if (req.method !== 'GET') return send(res, 405, { error: { message: 'Method not allowed.' } });
      const raw = url.searchParams.get('url');
      if (!raw || raw.length > 2048) return send(res, 400, { error: { message: 'Image URL is missing or too long.' } });
      let target;
      try { target = new URL(raw); } catch { return send(res, 400, { error: { message: 'Invalid image URL.' } }); }
      const imageHosts = new Set(['i.ytimg.com', 'img.youtube.com', 'yt3.ggpht.com']);
      if (target.protocol !== 'https:' || !imageHosts.has(target.hostname) || /^\/(vi|vi_webp|an_webp|a)\//.test(target.pathname) === false) {
        return send(res, 403, { error: { message: 'Image host or path is not allowed.' } });
      }
      const upstream = await fetch(target, { headers: { Accept: 'image/avif,image/webp,image/apng,image/*,*/*;q=0.8' }, signal: AbortSignal.timeout(12000) });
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
      const response = await fetch(upstream, { method: req.method, headers, body });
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
