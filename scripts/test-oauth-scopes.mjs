import { chromium } from 'playwright';

const baseUrl = process.env.VEYRO_BASE_URL || 'https://veyro-pk4d.onrender.com';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  const result = await page.evaluate(async () => {
    const yt = await import('/src/youtube.js');
    const readScope = yt.YOUTUBE_READ_SCOPE;
    const writeScope = yt.YOUTUBE_WRITE_SCOPE;

    yt.setIdentityToken('identity-token');
    yt.setToken('read-token', readScope);
    const readOnly = {
      signedIn: yt.isSignedIn(),
      canRead: yt.hasYouTubeAccess(false),
      canWrite: yt.hasYouTubeAccess(true)
    };

    yt.setToken('write-token', writeScope);
    const writeOnly = {
      canRead: yt.hasYouTubeAccess(false),
      canWrite: yt.hasYouTubeAccess(true)
    };

    yt.setToken('combined-token', readScope + ' ' + writeScope);
    const combined = {
      canRead: yt.hasYouTubeAccess(false),
      canWrite: yt.hasYouTubeAccess(true)
    };

    yt.setToken(null);
    const cleared = {
      signedIn: yt.isSignedIn(),
      canRead: yt.hasYouTubeAccess(false),
      canWrite: yt.hasYouTubeAccess(true)
    };
    return { readOnly, writeOnly, combined, cleared };
  });

  const checks = [
    ['read-only grant permits reads', result.readOnly.signedIn && result.readOnly.canRead && !result.readOnly.canWrite],
    ['write grant permits reads and writes', result.writeOnly.canRead && result.writeOnly.canWrite],
    ['combined GIS scopes are parsed', result.combined.canRead && result.combined.canWrite],
    ['clearing token removes YouTube access', result.cleared.signedIn && !result.cleared.canRead && !result.cleared.canWrite]
  ];
  for (const [label, ok] of checks) console.log((ok ? 'PASS' : 'FAIL') + ' ' + label);
  console.log(JSON.stringify(result, null, 2));
  if (checks.some(([, ok]) => !ok)) process.exitCode = 1;
} finally {
  await browser.close();
}
