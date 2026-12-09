// Headless Chromium for look.mjs and lods.mjs: a page served from this folder that can load the GLB and three.js.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const THREE_DIR = path.join(HERE, '..', 'node_modules', 'three');

export async function launch() {
  try { return await chromium.launch(); } catch (e) {
    if (!/Executable doesn't exist/.test(e.message)) throw e;
    // Playwright wants a browser build that isn't downloaded: use the newest one that is.
    const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), '.cache', 'ms-playwright');
    const found = (fs.existsSync(cache) ? fs.readdirSync(cache) : [])
      .map(d => [d, d.startsWith('chromium_headless_shell-') ? path.join(cache, d, 'chrome-headless-shell-linux64', 'chrome-headless-shell') : d.startsWith('chromium-') ? path.join(cache, d, 'chrome-linux64', 'chrome') : null])
      .filter(([, p]) => p && fs.existsSync(p))
      .sort((a, b) => (b[0].includes('headless') - a[0].includes('headless')) || (+b[0].split('-').pop() - +a[0].split('-').pop()));
    const exe = process.env.GLB_AUTHOR_CHROME || found[0]?.[1];
    if (!exe) throw new Error('no Chromium found: run `npx playwright install chromium-headless-shell` in the skill folder');
    return chromium.launch({ executablePath: exe });
  }
}

// A page at http://look.local/<html> with /model.glb = file and /three/… = the skill's three.js. `init` lands in
// window[global] before the page's scripts run. Returns { page, errors }.
export async function openPage(browser, html, file, global, init) {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
  await page.route('http://look.local/**', route => {
    const u = new URL(route.request().url()).pathname;
    let p, type = 'application/octet-stream';
    if (u === `/${html}`) { p = path.join(HERE, html); type = 'text/html'; }
    else if (u === '/model.glb') p = path.resolve(file);
    else if (u.startsWith('/three/')) { p = path.join(THREE_DIR, u.slice(7)); type = 'text/javascript'; }
    if (!p || !fs.existsSync(p)) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ status: 200, contentType: type, body: fs.readFileSync(p) });
  });
  await page.addInitScript(([g, o]) => { window[g] = o; }, [global, init]);
  return { page, errors };
}
