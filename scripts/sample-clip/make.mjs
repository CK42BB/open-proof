// SPDX-License-Identifier: AGPL-3.0-only
// Makes the sample project's 20-second clip (apps/server/assets/sample-clip.webm) from original
// frames drawn here, so every pixel is ours. VP9 in WebM: royalty-free and played by current
// Chromium, Firefox and Safari. Needs ffmpeg with libvpx-vp9 on the developer's machine only;
// the server never runs this and the image never contains ffmpeg (ADR 0008).
// Usage: node scripts/sample-clip/make.mjs
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';

const ROOT = path.resolve(new URL('../..', import.meta.url).pathname);
const sharp = createRequire(path.join(ROOT, 'apps/server/package.json'))('sharp');
const OUT = path.join(ROOT, 'apps/server/assets/sample-clip.webm');
const W = 640;
const H = 360;
const FPS = 24;
const SECONDS = 20;
const FONT = `font-family="'Helvetica Neue', Helvetica, Arial, sans-serif"`;

// Four scenes of five seconds: the story of a loaf, for a fictional bakery.
const SCENES = [
  { title: 'Meadowlark Bakery', line: 'Baked before sunrise', bg: ['#1f2a44', '#e9a56b'] },
  { title: 'Stone-milled flour', line: 'From farms within 40 km', bg: ['#f3e3c3', '#d9b382'] },
  { title: 'Forty-eight hours', line: 'Slow dough, deep flavour', bg: ['#e7d2b0', '#b9824f'] },
  { title: 'Open daily from 7', line: '12 Mill Lane', bg: ['#2f4a3a', '#8fb996'] },
];

const ease = (x) => 0.5 - Math.cos(Math.PI * Math.min(1, Math.max(0, x))) / 2;

function frame(n) {
  const t = n / FPS;
  const i = Math.min(SCENES.length - 1, Math.floor(t / 5));
  const s = SCENES[i];
  const local = t - i * 5;
  const fadeIn = ease(local / 0.6);
  const fadeOut = 1 - ease((local - 4.4) / 0.6);
  const alpha = Math.min(fadeIn, fadeOut).toFixed(3);
  const sunY = 300 - ease(t / SECONDS) * 220;
  const loafX = -160 + ((t * 40) % (W + 320));
  const dark = i === 0 || i === 3;
  const ink = dark ? '#fdf6ec' : '#3b2614';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
    <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="${s.bg[0]}"/><stop offset="1" stop-color="${s.bg[1]}"/></linearGradient></defs>
    <rect width="${W}" height="${H}" fill="url(#g)"/>
    <circle cx="${W * 0.78}" cy="${sunY}" r="54" fill="#ffd27a" opacity=".9"/>
    <g transform="translate(${loafX} 270)">
      <ellipse cx="80" cy="30" rx="80" ry="34" fill="#c98a4b" stroke="#5a3519" stroke-width="4"/>
      <path d="M30 18 q12 -14 24 0 M66 12 q12 -14 24 0 M102 18 q12 -14 24 0" fill="none" stroke="#5a3519" stroke-width="4" stroke-linecap="round"/>
    </g>
    <rect x="0" y="318" width="${W}" height="42" fill="#000" opacity=".18"/>
    <g opacity="${alpha}">
      <text x="48" y="140" ${FONT} font-size="44" font-weight="800" fill="${ink}">${s.title}</text>
      <text x="48" y="186" ${FONT} font-size="24" fill="${ink}" opacity=".9">${s.line}</text>
    </g>
    <text x="${W - 16}" y="346" ${FONT} font-size="14" text-anchor="end" fill="#ffffff" opacity=".85">${String(Math.floor(t)).padStart(2, '0')}:${String(n % FPS).padStart(2, '0')}</text>
  </svg>`;
}

const dir = mkdtempSync(path.join(tmpdir(), 'sample-clip-'));
try {
  for (let n = 0; n < FPS * SECONDS; n++)
    await sharp(Buffer.from(frame(n)))
      .png()
      .toFile(path.join(dir, `f${String(n).padStart(4, '0')}.png`));
  mkdirSync(path.dirname(OUT), { recursive: true });
  execFileSync(
    'ffmpeg',
    [
      '-y',
      '-loglevel',
      'error',
      '-framerate',
      String(FPS),
      '-i',
      path.join(dir, 'f%04d.png'),
      '-c:v',
      'libvpx-vp9',
      '-b:v',
      '0',
      '-crf',
      '38',
      '-row-mt',
      '1',
      '-pix_fmt',
      'yuv420p',
      '-g',
      String(FPS * 2),
      OUT,
    ],
    { stdio: 'inherit' },
  );
  console.log(`${path.relative(ROOT, OUT)}: ${Math.round(statSync(OUT).size / 1024)} KB`);

  // The previews a browser would make (packages/shared/src/media.ts): a poster 10% in and one
  // scrub thumbnail a second (160 × 90, 10 to a row), so the sample's frame comments work
  // before anyone opens the clip.
  const at = (ms, file, width) =>
    execFileSync('ffmpeg', [
      '-y',
      '-loglevel',
      'error',
      '-ss',
      String(ms / 1000),
      '-i',
      OUT,
      '-frames:v',
      '1',
      ...(width ? ['-vf', `scale=${width}:-2`] : []),
      '-q:v',
      '4',
      file,
    ]);
  at(SECONDS * 100, path.join(path.dirname(OUT), 'sample-clip-poster.jpg'));
  const tiles = [];
  for (let i = 0; i < SECONDS; i++) {
    const f = path.join(dir, `t${i}.jpg`);
    at(i * 1000 + 500, f, 160);
    tiles.push({ input: f, left: (i % 10) * 160, top: Math.floor(i / 10) * 90 });
  }
  await sharp({ create: { width: 1600, height: 180, channels: 3, background: '#000000' } })
    .composite(tiles)
    .jpeg({ quality: 80 })
    .toFile(path.join(path.dirname(OUT), 'sample-clip-sprite-0.jpg'));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
