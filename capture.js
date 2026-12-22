import fs from 'node:fs';
import path from 'node:path';
import { createServer } from 'vite';

// Verification screenshot capture script using Playwright + Vite programmatic server.
// Usage:
//   node capture.js                          -> captures renders/step_00.png at t=2.0
//   node capture.js step_01=6.5 step_01_done=7.8
//   node capture.js --w=1080 --h=1920 step_00=2.0

async function loadChromium() {
  try {
    const pw = await import('playwright');
    return pw.chromium;
  } catch {
    const pwc = await import('playwright-core');
    return pwc.chromium;
  }
}

function findCachedChromium() {
  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) return undefined;
  const base = path.join(localAppData, 'ms-playwright');
  if (!fs.existsSync(base)) return undefined;
  const dirs = fs
    .readdirSync(base)
    .filter((d) => d.startsWith('chromium-'))
    .sort()
    .reverse();
  for (const d of dirs) {
    const candidate = path.join(base, d, 'chrome-win', 'chrome.exe');
    if (fs.existsSync(candidate)) return candidate;
    const candidate64 = path.join(base, d, 'chrome-win64', 'chrome.exe');
    if (fs.existsSync(candidate64)) return candidate64;
  }
  return undefined;
}

const args = process.argv.slice(2);
let width = 540;
let height = 960;
let stageOverride = null;
const targets = [];

for (const a of args) {
  if (a.startsWith('--w=')) width = Number(a.slice(4));
  else if (a.startsWith('--h=')) height = Number(a.slice(4));
  else if (a.startsWith('--stage=')) stageOverride = Number(a.slice(8));
  else if (a.includes('=')) {
    const [name, tStr] = a.split('=');
    targets.push({ name: name.replace(/\.png$/i, ''), t: Number(tStr) });
  }
}

if (targets.length === 0) {
  targets.push({ name: 'step_00', t: 2.0 });
}

const outDir = path.resolve('renders');
fs.mkdirSync(outDir, { recursive: true });

const server = await createServer({
  server: { host: '127.0.0.1', port: 0 },
  logLevel: 'warn',
});
await server.listen();
const address = server.httpServer.address();
const baseUrl = `http://127.0.0.1:${address.port}`;

const chromium = await loadChromium();
const execPath = findCachedChromium();
const browser = await chromium.launch({
  headless: true,
  ...(execPath ? { executablePath: execPath } : {}),
  args: [
    '--no-sandbox',
    '--disable-setuid-sandbox',
    '--disable-dev-shm-usage',
    '--enable-webgl',
    '--ignore-gpu-blocklist',
    '--use-gl=angle',
    '--use-angle=swiftshader-webgl',
    '--enable-unsafe-swiftshader',
  ],
});

try {
  const page = await browser.newPage({
    viewport: { width, height },
    deviceScaleFactor: 1,
  });

  const errors = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`);
  });
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });

  const stageQuery = stageOverride !== null ? `&stage=${stageOverride}` : '';
  await page.goto(`${baseUrl}/?render=1&w=${width}&h=${height}${stageQuery}`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => window.__READY__ === true, { timeout: 25000 });

  for (const target of targets) {
    await page.evaluate((t) => {
      window.render(t);
      const gl = window.__JUNGLE_DEBUG__?.renderer?.getContext?.();
      if (gl && gl.finish) gl.finish();
    }, target.t);
    await page.waitForTimeout(60);

    const outPath = path.join(outDir, `${target.name}.png`);
    await page.screenshot({ path: outPath, fullPage: false });
    console.log(`Saved ${outPath} (t=${target.t.toFixed(2)}s, ${width}x${height})`);
  }

  if (errors.length > 0) {
    console.error('Browser errors detected:\n' + errors.join('\n'));
    process.exitCode = 1;
  }
} finally {
  await browser.close();
  await server.close();
}
