import { chromium } from 'playwright';

const baseUrl = process.env.VEYRO_BASE_URL || 'https://veyro-pk4d.onrender.com';
const browser = await chromium.launch({ headless: true });
try {
  const page = await browser.newPage();
  await page.route('**/api/youtube/**', async route => {
    await new Promise(resolve => setTimeout(resolve, 2500));
    await route.fulfill({
      status: 502,
      contentType: 'application/json',
      body: JSON.stringify({ error: { message: 'Automated navigation-race test delay' } })
    });
  });

  await page.goto(baseUrl + '/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(250);
  await page.locator('button[data-page="settings"]').click();
  await page.waitForTimeout(3200);

  const state = await page.evaluate(() => ({
    pageTitle: document.querySelector('#pageTitle')?.textContent || '',
    settingsVisible: Boolean(document.querySelector('.settings-page')),
    readScopeVisible: document.body.innerText.includes('youtube.readonly'),
    writeScopeVisible: document.body.innerText.includes('youtube.force-ssl'),
    homeContentOverwroteSettings: Boolean(document.querySelector('.setup-banner') || document.querySelector('.video-grid'))
  }));

  const ok = state.pageTitle === 'Настройки' && state.settingsVisible &&
    state.readScopeVisible && state.writeScopeVisible && !state.homeContentOverwroteSettings;
  console.log((ok ? 'PASS' : 'FAIL') + ' slow home request cannot overwrite Settings');
  console.log(JSON.stringify(state, null, 2));
  if (!ok) process.exitCode = 1;
} finally {
  await browser.close();
}
