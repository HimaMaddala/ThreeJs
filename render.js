import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'vite';

// Resumable 1-second chunk renderer for full 36s export (30 fps = 1,080 frames).
// Local preview:
//   node render.js
// Google Colab T4 GPU (1080x1920):
//   node render.js --cloud --width=1080 --height=1920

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
let isCloud = false;
let width = 540;
let height = 960;
let fps = 30;
let duration = 36;
let startSec = 0;
let endSec = duration;
let crf = null;
let framesDirName = null;
let outputFileName = null;
let audioPathArg = 'audio/final_mix.wav';
let skipStitch = false;

for (const a of args) {
  if (a === '--cloud') isCloud = true;
  else if (a.startsWith('--width=')) width = Number(a.slice(8));
  else if (a.startsWith('--w=')) width = Number(a.slice(4));
  else if (a.startsWith('--height=')) height = Number(a.slice(9));
  else if (a.startsWith('--h=')) height = Number(a.slice(4));
  else if (a.startsWith('--fps=')) fps = Number(a.slice(6));
  else if (a.startsWith('--start=')) startSec = Number(a.slice(8));
  else if (a.startsWith('--end=')) endSec = Number(a.slice(6));
  else if (a.startsWith('--crf=')) crf = Number(a.slice(6));
  else if (a.startsWith('--frames=')) framesDirName = a.slice(9);
  else if (a.startsWith('--out=')) outputFileName = a.slice(6);
  else if (a.startsWith('--audio=')) audioPathArg = a.slice(8);
  else if (a === '--no-stitch') skipStitch = true;
}

if (crf === null) crf = width >= 1080 || isCloud ? 18 : 20;
if (!framesDirName) framesDirName = width >= 1080 || isCloud ? 'frames_final' : 'frames_preview';
if (!outputFileName) {
  outputFileName =
    width >= 1080 || isCloud ? 'output_jungle_8steps_1080p.mp4' : 'output_jungle_8steps_preview.mp4';
}

const framesRoot = path.resolve(framesDirName);
fs.mkdirSync(framesRoot, { recursive: true });

// Skip launching Vite/Chromium entirely if all chunks already have 30 PNGs
let missingChunks = 0;
for (let sec = startSec; sec < endSec; sec++) {
  const secDir = path.join(framesRoot, `sec_${String(sec).padStart(2, '0')}`);
  const count = fs.existsSync(secDir)
    ? fs.readdirSync(secDir).filter((f) => f.endsWith('.png')).length
    : 0;
  if (count < fps) missingChunks++;
}

if (missingChunks > 0) {
  const server = await createServer({
    server: { host: '127.0.0.1', port: 0 },
    logLevel: 'warn',
  });
  await server.listen();
  const address = server.httpServer.address();
  const baseUrl = `http://127.0.0.1:${address.port}`;

  const chromium = await loadChromium();
  let browser;
  try {
    if (isCloud) {
      browser = await chromium.launch({
        headless: true,
        channel: 'chromium',
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--ignore-gpu-blocklist',
          '--use-gl=angle',
          '--use-angle=gl-egl',
          '--enable-webgl',
        ],
      });
    } else {
      const execPath = findCachedChromium();
      browser = await chromium.launch({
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
    }

    const page = await browser.newPage({
      viewport: { width, height },
      deviceScaleFactor: 1,
    });
    const errors = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error') errors.push(msg.text());
    });
    page.on('pageerror', (err) => errors.push(err.message));

    await page.goto(`${baseUrl}/?render=1&w=${width}&h=${height}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(() => window.__READY__ === true, { timeout: 60000 });

    // Log active WebGL GPU renderer so cloud users can confirm T4 EGL acceleration
    const gpuInfo = await page.evaluate(() => {
      const gl = window.__JUNGLE_DEBUG__?.renderer?.getContext?.();
      if (!gl) return { vendor: 'unknown', renderer: 'unknown' };
      const debugInfo = gl.getExtension('WEBGL_debug_renderer_info');
      if (debugInfo) {
        return {
          vendor: gl.getParameter(debugInfo.UNMASKED_VENDOR_WEBGL),
          renderer: gl.getParameter(debugInfo.UNMASKED_RENDERER_WEBGL),
        };
      }
      return {
        vendor: gl.getParameter(gl.VENDOR),
        renderer: gl.getParameter(gl.RENDERER),
      };
    });
    console.log(`WebGL Vendor:   ${gpuInfo.vendor}`);
    console.log(`WebGL Renderer: ${gpuInfo.renderer}`);
    console.log(`Export Target:  ${width}x${height} @ ${fps}fps, mode=${isCloud ? 'cloud-egl' : 'local'}`);

    const overallStart = Date.now();
    let chunksDone = 0;

    for (let sec = startSec; sec < endSec; sec++) {
      const secDir = path.join(framesRoot, `sec_${String(sec).padStart(2, '0')}`);
      fs.mkdirSync(secDir, { recursive: true });

      const existing = fs.readdirSync(secDir).filter((f) => f.endsWith('.png')).length;
      if (existing >= fps) {
        console.log(`Chunk sec_${String(sec).padStart(2, '0')}: complete (${existing}/${fps}), skipped`);
        continue;
      }

      const chunkStart = Date.now();
      let renderedCount = 0;

      for (let f = 0; f < fps; f++) {
        const globalFrame = sec * fps + f;
        const outPath = path.join(secDir, `frame_${String(globalFrame).padStart(4, '0')}.png`);
        if (fs.existsSync(outPath)) continue;

        const t = globalFrame / fps;
        const dataUrl = await page.evaluate((timeSec) => {
          window.render(timeSec);
          const canvas = window.__JUNGLE_DEBUG__?.renderer?.domElement;
          const gl = window.__JUNGLE_DEBUG__?.renderer?.getContext?.();
          if (gl && gl.finish) gl.finish();
          return canvas.toDataURL('image/png');
        }, t);

        const base64 = dataUrl.slice('data:image/png;base64,'.length);
        fs.writeFileSync(outPath, Buffer.from(base64, 'base64'));
        renderedCount++;
      }

      chunksDone++;
      const chunkSec = ((Date.now() - chunkStart) / 1000).toFixed(1);
      const elapsedSec = ((Date.now() - overallStart) / 1000).toFixed(1);
      const remaining = missingChunks - chunksDone;
      const avgPerChunk = (Date.now() - overallStart) / chunksDone / 1000;
      const eta = Math.round(remaining * avgPerChunk);
      console.log(
        `Chunk sec_${String(sec).padStart(2, '0')}: rendered ${renderedCount} frame(s) in ${chunkSec}s (elapsed ${elapsedSec}s, ETA ~${eta}s)`
      );
    }

    if (errors.length > 0) {
      throw new Error('Browser errors detected:\n' + errors.join('\n'));
    }
  } finally {
    if (browser) await browser.close();
    await server.close();
  }
} else {
  console.log(`All ${endSec - startSec} chunk folders already complete in ${framesRoot}.`);
}

if (!skipStitch && startSec === 0 && endSec === duration) {
  const listPath = path.join(framesRoot, 'concat_list.txt');
  const lines = [];
  const totalFrames = duration * fps;
  for (let f = 0; f < totalFrames; f++) {
    const sec = Math.floor(f / fps);
    const framePath = path
      .join(framesRoot, `sec_${String(sec).padStart(2, '0')}`, `frame_${String(f).padStart(4, '0')}.png`)
      .replace(/\\/g, '/');
    if (!fs.existsSync(framePath)) {
      throw new Error(`Missing frame before stitch: ${framePath}`);
    }
    lines.push(`file '${framePath}'`);
    lines.push(`duration ${(1 / fps).toFixed(8)}`);
  }
  fs.writeFileSync(listPath, lines.join('\n'));

  const outMp4 = path.resolve(outputFileName);
  const audioFull = path.resolve(audioPathArg);
  const hasAudio = fs.existsSync(audioFull);

  const ffmpegArgs = [
    '-y',
    '-f',
    'concat',
    '-safe',
    '0',
    '-i',
    listPath,
    ...(hasAudio ? ['-i', audioFull] : []),
    '-fps_mode',
    'cfr',
    '-r',
    String(fps),
    '-frames:v',
    String(totalFrames),
    '-c:v',
    'libx264',
    '-pix_fmt',
    'yuv420p',
    '-crf',
    String(crf),
    ...(hasAudio ? ['-c:a', 'aac', '-b:a', '192k', '-shortest'] : []),
    '-t',
    String(duration),
    '-movflags',
    '+faststart',
    outMp4,
  ];

  execFileSync('ffmpeg', ffmpegArgs, { stdio: 'inherit' });
  console.log(`Stitched video: ${outMp4}${hasAudio ? ` (muxed ${audioFull})` : ' (silent — audio missing)'}`);
}
