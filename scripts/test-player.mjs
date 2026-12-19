import { chromium } from 'playwright';
import { mkdir, writeFile } from 'node:fs/promises';

const baseUrl = (process.env.VEYRO_BASE_URL || 'https://veyro-pk4d.onrender.com').replace(/\/$/, '');
const videoId = process.env.VEYRO_TEST_VIDEO_ID || 'aqz-KE-bpKQ';
const timeoutMs = Number(process.env.VEYRO_TEST_TIMEOUT_MS || 120000);
const startedAt = new Date().toISOString();
const report = {
  startedAt, baseUrl, videoId, passed: false,
  checks: [], streamResponses: [], mediaEvents: [], requestFailures: [], consoleErrors: [], pageErrors: [], failure: null
};
const safeUrl = value => {
  try { const u = new URL(value); return u.origin + u.pathname; }
  catch { return String(value).slice(0, 180); }
};
const check = (name, ok, detail = '') => report.checks.push({ name, ok: Boolean(ok), detail });

let browser;
try {
  const health = await fetch(baseUrl + '/api/proxy-status', { signal: AbortSignal.timeout(15000) });
  check('service-health', health.ok, 'HTTP ' + health.status);
  if (!health.ok) throw new Error('Veyro service health check failed: HTTP ' + health.status);

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('console', message => {
    if (message.type() === 'error') report.consoleErrors.push(message.text().slice(0, 500));
  });
  page.on('pageerror', error => report.pageErrors.push(String(error.message).slice(0, 500)));
  page.on('response', async response => {
    const url = response.url();
    if (!url.includes('/api/stream')) return;
    const headers = response.headers();
    const item = {
      status: response.status(), url: safeUrl(url),
      contentType: headers['content-type'] || '',
      contentLength: headers['content-length'] || null,
      contentRange: headers['content-range'] || null,
      upstreamStatus: headers['x-veyro-upstream-status'] || null,
      upstreamHost: headers['x-veyro-upstream-host'] || null,
      upstreamLength: headers['x-veyro-upstream-length'] || null
    };
    try {
      const bytes = await response.body();
      item.bodyBytes = bytes.length;
      item.firstBytesHex = bytes.subarray(0, 12).toString('hex');
    } catch (error) { item.bodyReadError = String(error.message).slice(0, 160); }
    report.streamResponses.push(item);
  });
  page.on('requestfailed', request => {
    if (request.url().includes('/api/stream')) report.requestFailures.push({ url: safeUrl(request.url()), error: request.failure()?.errorText || 'unknown' });
  });

  const moduleResponse = await fetch(baseUrl + '/src/player.js', { signal: AbortSignal.timeout(15000) });
  const moduleType = moduleResponse.headers.get('content-type') || '';
  const moduleSource = await moduleResponse.text();
  check('player-module-load', moduleResponse.ok && /javascript/i.test(moduleType),
    'HTTP ' + moduleResponse.status + ' · ' + moduleType);
  check('player-module-export', moduleSource.includes('export async function mountPlayer'),
    'mountPlayer export present=' + moduleSource.includes('export async function mountPlayer'));
  if (!moduleResponse.ok || !/javascript/i.test(moduleType) || !moduleSource.includes('export async function mountPlayer')) {
    throw new Error('Player module did not load as JavaScript.');
  }

  const nav = await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  check('homepage-load', Boolean(nav && nav.ok()), 'HTTP ' + (nav?.status() ?? 'no response'));
  if (!nav?.ok()) throw new Error('Homepage did not load.');

  await page.evaluate(async id => {
    const root = document.createElement('div');
    root.id = 'veyro-automated-smoke-player';
    root.style.cssText = 'position:fixed;left:0;top:0;width:960px;z-index:999999;background:#000';
    document.body.appendChild(root);
    const module = await import('/src/player.js');
    await module.mountPlayer(root, id);
    const video = root.querySelector('video');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    const attempt = () => video.play().catch(() => {});
    video.addEventListener('loadedmetadata', attempt);
    video.addEventListener('canplay', attempt);
    for (const event of ['loadstart','loadedmetadata','loadeddata','canplay','playing','waiting','stalled','suspend','error','emptied']) {
      video.addEventListener(event, () => window.__veyroMediaEvents.push({event, time: video.currentTime, readyState: video.readyState, networkState: video.networkState, error: video.error?.code || null}));
    }
    window.__veyroMediaEvents = [];
    video.addEventListener('playing', () => { window.__veyroSmokePlaying = true; });
    window.__veyroSmokeVideo = video;
    attempt();
  }, videoId);

  const deadline = Date.now() + timeoutMs;
  let playback = false;
  while (Date.now() < deadline) {
    playback = await page.evaluate(() => {
      const v = window.__veyroSmokeVideo;
      return Boolean(v && !v.paused && v.currentTime > 0.25);
    }).catch(() => false);
    if (playback) break;
    await page.waitForTimeout(1000);
  }
  const startupUi = playback ? await page.evaluate(() => {
    const root = document.querySelector('#veyro-automated-smoke-player');
    return {
      readyState: window.__veyroSmokeVideo?.readyState ?? 0,
      currentTime: window.__veyroSmokeVideo?.currentTime ?? 0,
      videoWidth: window.__veyroSmokeVideo?.videoWidth ?? 0,
      overlayHidden: root?.querySelector('.veyro-player-overlay')?.hidden ?? false,
      retryHidden: root?.querySelector('.vp-retry')?.hidden ?? false
    };
  }) : null;
  check('first-frame-overlay-cleared',
    Boolean(playback && startupUi?.currentTime > 0 && startupUi.videoWidth > 0 && startupUi.overlayHidden && startupUi.retryHidden),
    JSON.stringify(startupUi));

  const interactions = playback ? await page.evaluate(async () => {
    const video = window.__veyroSmokeVideo;
    const root = document.querySelector('#veyro-automated-smoke-player');
    const result = {};
    if (!video || !root) return { error: 'Player elements not found' };

    const speedButton = root.querySelector('.vp-speed');
    if (speedButton) {
      const before = video.playbackRate;
      speedButton.click();
      result.speed = { before, after: video.playbackRate, ok: video.playbackRate !== before };
      video.playbackRate = 1;
    }

    if (Number.isFinite(video.duration) && video.duration > 8) {
      const target = Math.min(video.duration - 2, Math.max(5, video.currentTime + 4));
      const before = video.currentTime;
      video.currentTime = target;
      await new Promise(resolve => {
        const timer = setTimeout(resolve, 2500);
        video.addEventListener('seeked', () => { clearTimeout(timer); resolve(); }, { once: true });
      });
      result.seek = { before, target, after: video.currentTime, ok: Math.abs(video.currentTime - target) < 3 };
    } else {
      result.seek = { skipped: true, reason: 'Duration unavailable or too short' };
    }

    const quality = root.querySelector('.vp-quality');
    if (quality && !quality.disabled && quality.options.length > 1) {
      const numericHeight = option => Number(String(option.textContent || '').match(/(\d{3,4})p/i)?.[1] || 0);
      const manualOptions = Array.from(quality.options).filter(option => option.value !== '-1' && numericHeight(option) > 0);
      const medium = [...manualOptions].filter(option => numericHeight(option) <= 480)
        .sort((a, b) => numericHeight(b) - numericHeight(a))[0] ||
        [...manualOptions].sort((a, b) => numericHeight(b) - numericHeight(a))[0];
      const mediumHeight = medium ? numericHeight(medium) : 0;
      const lower = [...manualOptions].filter(option => numericHeight(option) < mediumHeight)
        .sort((a, b) => numericHeight(b) - numericHeight(a))[0];
      const sequence = [medium, lower, Array.from(quality.options).find(option => option.value === '-1')]
        .filter(Boolean);
      result.quality = { options: quality.options.length, transitions: [] };
      for (const target of sequence) {
        const previous = quality.value;
        const beforeTime = video.currentTime;
        const wasPlaying = !video.paused;
        const expectedHeight = target.value === '-1' ? null : numericHeight(target);
        quality.value = target.value;
        quality.dispatchEvent(new Event('change', { bubbles: true }));
        // Wait for the actual decoded rendition, not just the select's value.
        const transitionDeadline = Date.now() + 25000;
        while (Date.now() < transitionDeadline) {
          const timeAdvanced = !wasPlaying || (!video.paused && video.currentTime > beforeTime + 1);
          const resolutionReady = expectedHeight === null || video.videoHeight === expectedHeight;
          if (timeAdvanced && resolutionReady) break;
          await new Promise(resolve => setTimeout(resolve, 500));
        }
        const afterTime = video.currentTime;
        const mediaError = video.error ? { code: video.error.code, message: video.error.message } : null;
        const resolutionMatches = expectedHeight === null ||
          (video.videoHeight > 0 && video.videoHeight === expectedHeight);
        const transition = {
          from: previous, to: target.value, label: target.textContent,
          expectedHeight, beforeTime, afterTime, wasPlaying, pausedAfter: video.paused,
          videoWidth: video.videoWidth, videoHeight: video.videoHeight,
          resolutionMatches, readyState: video.readyState, mediaError,
          ok: quality.value === target.value &&
            (!wasPlaying || (!video.paused && afterTime > beforeTime + 1)) &&
            resolutionMatches
        };
        result.quality.transitions.push(transition);
        if (!transition.ok) break;
      }
      result.quality.ok = result.quality.transitions.length === sequence.length &&
        result.quality.transitions.every(item => item.ok);
    } else {
      result.quality = { skipped: true, reason: 'Only one selectable quality is exposed by this stream' };
    }

    const audio = root.querySelector('.vp-audio');
    if (audio && !audio.disabled && audio.options.length > 1) {
      const previous = audio.value;
      const alternate = Array.from(audio.options).find(option => option.value !== previous);
      audio.value = alternate?.value ?? previous;
      audio.dispatchEvent(new Event('change', { bubbles: true }));
      await new Promise(resolve => setTimeout(resolve, 1000));
      result.audio = { previous, selected: audio.value, options: audio.options.length, ok: audio.value !== previous };
    } else {
      result.audio = { skipped: true, reason: 'Stream exposes fewer than two selectable audio tracks' };
    }
    return result;
  }) : { skipped: true, reason: 'Playback did not start; controls not exercised against unloaded media' };

  check('playback-speed-control', interactions.skipped || Boolean(interactions.speed?.ok),
    interactions.speed ? JSON.stringify(interactions.speed) : 'Speed control unavailable');
  check('seek-control', interactions.skipped || interactions.seek?.skipped || Boolean(interactions.seek?.ok),
    JSON.stringify(interactions.seek));
  check('quality-control', interactions.skipped || interactions.quality?.skipped || Boolean(interactions.quality?.ok),
    JSON.stringify(interactions.quality));
  check('audio-track-control', interactions.skipped || interactions.audio?.skipped || Boolean(interactions.audio?.ok),
    JSON.stringify(interactions.audio));
  report.interactions = interactions;
  check('no-uncaught-page-errors', report.pageErrors.length === 0,
    report.pageErrors.join(' | ') || 'No uncaught page errors');

  const state = await page.evaluate(() => {
    const v = window.__veyroSmokeVideo;
    return v ? {
      currentTime: v.currentTime, paused: v.paused, readyState: v.readyState,
      networkState: v.networkState, error: v.error ? { code: v.error.code, message: v.error.message } : null,
      diagnostics: ''
    } : null;
  });
  check('player-mounted', Boolean(state), state ? 'Player video element created' : 'No video element');
  check('playback-started', playback, state ? JSON.stringify({ currentTime: state.currentTime, readyState: state.readyState, error: state.error }) : 'No video state');
  const successfulStreams = report.streamResponses.filter(x => x.status >= 200 && x.status < 300);
  const failedStreams = report.streamResponses.filter(x => x.status >= 400);
  check('stream-relay-responded', successfulStreams.length > 0,
    successfulStreams.length + ' successful / ' + failedStreams.length + ' failed stream requests');
  check('stream-failures-recovered', failedStreams.length === 0 || playback,
    failedStreams.length ? failedStreams.map(x => x.status + ' ' + x.url).join('; ') + (playback ? ' (playback recovered)' : '') : 'No HTTP errors from stream relay');

  // Independently verify the recovery path with all custom stream APIs unavailable.
  const fallbackPage = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await fallbackPage.route('**/api/player/**', route => route.fulfill({
    status: 502,
    contentType: 'application/json',
    body: JSON.stringify({ error: { message: 'Automated fallback test: source unavailable' } })
  }));
  await fallbackPage.goto(baseUrl + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await fallbackPage.evaluate(async id => {
    const root = document.createElement('div');
    root.id = 'veyro-fallback-smoke-player';
    root.style.cssText = 'position:fixed;inset:0;z-index:999999;background:#000';
    document.body.appendChild(root);
    await (await import('/src/player.js')).mountPlayer(root, id);
  }, videoId);
  let fallback = { available: false, iframeVisible: false, originMatches: false, frameLoaded: false };
  try {
    await fallbackPage.waitForSelector('.vp-native-fallback-button:not([hidden])', { timeout: 20000 });
    fallback.available = true;
    await fallbackPage.locator('.vp-native-fallback-button').click();
    await fallbackPage.waitForSelector('iframe.vp-native-frame:not([hidden])', { timeout: 5000 });
    await fallbackPage.waitForTimeout(5000);
    const frame = fallbackPage.frames().find(item => item.url().includes('youtube-nocookie.com/embed/'));
    fallback = await fallbackPage.evaluate(id => {
      const iframe = document.querySelector('.vp-native-frame');
      const src = iframe?.src || '';
      return {
        available: true,
        iframeVisible: Boolean(iframe && !iframe.hidden),
        originMatches: new URL(src).searchParams.get('origin') === location.origin,
        expectedVideo: src.includes('/embed/' + id)
      };
    }, videoId);
    fallback.frameLoaded = Boolean(frame && frame.url().includes('/embed/' + videoId));
    fallback.frameText = (await frame?.locator('body').innerText().catch(() => '') || '').slice(0, 180);
  } catch (error) {
    fallback.error = String(error.message || error).slice(0, 240);
  }
  report.fallback = fallback;
  check('native-youtube-fallback',
    Boolean(fallback.available && fallback.iframeVisible && fallback.originMatches && fallback.expectedVideo && fallback.frameLoaded && !String(fallback.frameText || '').includes('Error 153')),
    JSON.stringify(fallback));
  await fallbackPage.close();

  report.mediaEvents = await page.evaluate(() => window.__veyroMediaEvents || []).catch(() => []);
  report.playerState = state;
  report.passed = report.checks.every(item => item.ok);
  if (!report.passed) report.failure = 'One or more player smoke checks failed.';
} catch (error) {
  report.failure = error?.stack || String(error);
} finally {
  if (browser) await browser.close().catch(() => {});
  report.finishedAt = new Date().toISOString();
  await mkdir('artifacts', { recursive: true });
  await writeFile('artifacts/player-smoke.json', JSON.stringify(report, null, 2) + '\n');
  console.log(JSON.stringify(report, null, 2));
}
if (!report.passed) process.exitCode = 1;
