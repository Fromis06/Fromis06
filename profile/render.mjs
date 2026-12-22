// Draws every animated contribution-square card (light & dark) into profile/cards/ and writes README.md.
import { createHash } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';
import * as icons from 'simple-icons';
import subsetFont from 'subset-font';

const root = new URL('../', import.meta.url);
const config = JSON.parse(await readFile(new URL('profile/config.json', root), 'utf8'));

/* ---------- colours (Go-Cyan / Ice-Teal + Amber-Gold milestone accent) ---------- */

const THEMES = {
  light: {
    card: '#F4FAFC',
    border: '#CBE1EB',
    text: '#0B1D2A',
    sub: '#4E6E80',
    sq: ['#DFEEF4', '#98DFF0', '#38C0E0', '#0095BD', '#005A78'],
    hi: '#D97706',
    hiSoft: '#FDE68A',
  },
  dark: {
    card: '#0B1117',
    border: '#1E3040',
    text: '#EAF6FA',
    sub: '#7E9BB0',
    sq: ['#14202C', '#0C4A60', '#0B81A3', '#00C2E8', '#68EBFF'],
    hi: '#FFB84D',
    hiSoft: '#4A3416',
  },
};

function toHsl(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (!d) return [0, 0, l];
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, d / (1 - Math.abs(2 * l - 1)), l];
}

function fromHsl(h, s, l) {
  const f = (n) => {
    const k = (n + h / 30) % 12;
    const c = l - s * Math.min(l, 1 - l) * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(c * 255).toString(16).padStart(2, '0');
  };
  return `#${f(0)}${f(8)}${f(4)}`.toUpperCase();
}

if (config.accent) {
  const shift = toHsl(config.accent)[0] - toHsl('#00C2E8')[0];
  const turn = (hex) => {
    const [h, s, l] = toHsl(hex);
    return fromHsl((h + shift + 360) % 360, s, l);
  };
  for (const t of Object.values(THEMES)) {
    for (const key of ['card', 'border', 'text', 'sub']) t[key] = turn(t[key]);
    t.sq = t.sq.map(turn);
  }
}

const mix = (a, b, t) =>
  '#' +
  [1, 3, 5]
    .map((i) =>
      Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('');

/* ---------- data loading ---------- */

function random(seed) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function sampleData() {
  const rnd = random(42);
  const weeks = [];
  const day = new Date('2025-12-21T00:00:00Z');
  let total = 0;
  for (let w = 0; w < 53; w++) {
    const week = [];
    for (let d = 0; d < 7; d++) {
      const run = w >= 28 && w <= 29;
      const count = run || rnd() > 0.55 ? 1 + Math.floor(rnd() * 8) : 0;
      total += count;
      week.push({ date: day.toISOString().slice(0, 10), count, level: count ? Math.min(4, Math.ceil(count / 2)) : 0 });
      day.setUTCDate(day.getUTCDate() + 1);
    }
    weeks.push(week);
  }
  return {
    sample: true,
    stats: { commits: 400, pullRequests: 15, issues: 6, stars: 25, repos: 12, followers: 5 },
    languages: { Go: 40, Python: 25, JavaScript: 20, Swift: 10, C: 5 },
    total,
    weeks,
  };
}

let data;
try {
  data = JSON.parse(await readFile(new URL('profile/data/github.json', root), 'utf8'));
} catch (error) {
  if (error.code !== 'ENOENT') throw error;
  data = sampleData();
}

let ankiHistory = null;
try {
  ankiHistory = JSON.parse(await readFile(new URL('anki_history.json', root), 'utf8'));
} catch {
  ankiHistory = null;
}

/* ---------- SVG & font helpers ---------- */

const fonts = Object.fromEntries(
  await Promise.all(
    [
      ['400', 'Regular'],
      ['700', 'Bold'],
    ].map(async ([weight, name]) => [
      weight,
      await readFile(new URL(`node_modules/jetbrains-mono/fonts/webfonts/JetBrainsMono-${name}.woff2`, root)),
    ]),
  ),
);

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const num = (n) => Number(n.toFixed(2));
const fmt = (n) => n.toLocaleString('en-US');

function card(w, h, theme, cycle) {
  const used = { 400: new Set(), 700: new Set() };
  const c = {
    w,
    h,
    theme,
    cycle,
    body: [],
    defs: [],
    css: [],
    add: (s) => c.body.push(s),
    rect(x, y, width, height, fill, extra = '', r = 3) {
      return `<rect x="${num(x)}" y="${num(y)}" width="${num(width)}" height="${num(height)}" rx="${r}" fill="${fill}"${extra}/>`;
    },
    text(x, y, value, { size = 20, fill = theme.text, bold = false, anchor = 'start', extra = '' } = {}) {
      const weight = bold ? 700 : 400;
      for (const ch of String(value)) used[weight].add(ch);
      return `<text x="${num(x)}" y="${num(y)}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}"${extra}>${esc(value)}</text>`;
    },
    anim: (name, delay, cls = '') => ` class="a ${name}${cls}" style="animation-delay:${num(delay)}s"`,
    async finish(label) {
      const faces = [];
      for (const weight of [400, 700]) {
        if (!used[weight].size) continue;
        const sub = await subsetFont(fonts[weight], [...used[weight]].join(''), { targetFormat: 'woff2' });
        faces.push(`@font-face{font-family:M;font-weight:${weight};src:url(data:font/woff2;base64,${sub.toString('base64')}) format('woff2')}`);
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${esc(label)}">
<style>${faces.join('')}
text{font-family:M,monospace;white-space:pre;font-variant-ligatures:none}
.a{animation-duration:${cycle}s;animation-iteration-count:infinite;animation-fill-mode:backwards;transform-box:fill-box;transform-origin:center}
.pop{animation-name:pop}.fade{animation-name:fade}.drop{animation-name:drop}.flip{animation-name:flip}.rise{animation-name:rise}
@keyframes pop{0%{opacity:0;transform:scale(0)}4%{opacity:1;transform:scale(1.14)}6%,88%{opacity:1;transform:scale(1)}93%,100%{opacity:0;transform:scale(0)}}
@keyframes fade{0%{opacity:0}5%,88%{opacity:1}93%,100%{opacity:0}}
@keyframes drop{0%{opacity:0;transform:translateY(-54px)}5%{opacity:1;transform:translateY(3px)}7%,88%{opacity:1;transform:none}93%,100%{opacity:0;transform:none}}
@keyframes rise{0%{opacity:0;transform:translateY(24px) scaleY(.2)}5%,88%{opacity:1;transform:none}93%,100%{opacity:0;transform:translateY(24px) scaleY(.2)}}
@keyframes flip{0%{opacity:0;transform:scaleY(0)}6%,88%{opacity:1;transform:scaleY(1)}93%,100%{opacity:0;transform:scaleY(0)}}
${c.css.join('\n')}
@media (prefers-reduced-motion:reduce){*{animation:none!important}}
</style>
<defs>${c.defs.join('')}</defs>
<rect x="1" y="1" width="${w - 2}" height="${h - 2}" rx="18" fill="${theme.card}" stroke="${theme.border}" stroke-width="2"/>
${c.body.join('\n')}
</svg>
`;
    },
  };
  return c;
}

function sampleLabel(c) {
  if (!data.sample) return;
  c.add(c.rect(c.w - 174, 14, 158, 28, c.theme.card, ` stroke="${c.theme.border}"`, 6));
  c.add(c.text(c.w - 95, 34, 'Sample data', { size: 17, fill: c.theme.sub, anchor: 'middle' }));
}

const title = (c, value) => c.add(c.text(28, 44, value, { size: 24, bold: true }));

const wrap = (value, max, lines) => {
  const out = [''];
  for (const word of value.split(/\s+/)) {
    const last = out[out.length - 1];
    if (!last) out[out.length - 1] = word;
    else if (last.length + 1 + word.length <= max) out[out.length - 1] = `${last} ${word}`;
    else out.push(word);
  }
  if (out.length > lines) out.splice(lines - 1, Infinity, `${out[lines - 1].slice(0, max - 1)}…`);
  return out;
};

/* ---------- vector logos (strictly zero keyboard icons) ---------- */

const LINE_ICONS = {
  linkedin: '<rect x="2" y="2" width="20" height="20" rx="3"/><path d="M7 10v7M7 7v.01M11 17v-7M11 13c0-4 6-4 6 0v4"/>',
  email: '<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M3 7l9 7 9-7"/>',
  aws: '<path d="M6.5 16.5h11a4 4 0 0 0 .8-7.9A5.5 5.5 0 0 0 7.7 7.2 3.8 3.8 0 0 0 6.5 16.5Z"/><path d="M7 20c3.2 1.6 6.8 1.6 10 0"/><path d="M15.5 19.2l1.8.7-.6 1.8"/>',
  'sql server': '<ellipse cx="12" cy="5.5" rx="7.5" ry="3"/><path d="M4.5 5.5v6.5c0 1.65 3.36 3 7.5 3s7.5-1.35 7.5-3V5.5"/><path d="M4.5 12v6.5c0 1.65 3.36 3 7.5 3s7.5-1.35 7.5-3V12"/>',
  generic: '<path d="M8 6l-6 6 6 6M16 6l6 6-6 6M14 4l-4 16"/>',
};

const SLUGS = {
  'node.js': 'nodedotjs',
  'next.js': 'nextdotjs',
  'apache kafka': 'apachekafka',
  'vue.js': 'vuedotjs',
  'tailwind css': 'tailwindcss',
};

function logo(name, x, y, size, colour) {
  const key = name.toLowerCase();
  if (LINE_ICONS[key]) {
    return `<svg x="${num(x)}" y="${num(y)}" width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="${colour}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${LINE_ICONS[key]}</svg>`;
  }
  const slug = SLUGS[key] ?? key.replace(/\+/g, 'plus').replace(/\./g, 'dot').replace(/[^a-z0-9]/g, '');
  const icon = icons[`si${slug.charAt(0).toUpperCase()}${slug.slice(1)}`];
  const open = `<svg x="${num(x)}" y="${num(y)}" width="${size}" height="${size}" viewBox="0 0 24 24"`;
  if (icon) return `${open} fill="${colour}"><path d="${icon.path}"/></svg>`;
  return `${open} fill="none" stroke="${colour}" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round">${LINE_ICONS.generic}</svg>`;
}

/* ---------- 1. header (40x40 Shiba Pixel Mosaic + FROMIS06 Matrix + Live CDC Pipeline) ---------- */

async function portraitPixels() {
  const filePath = fileURLToPath(new URL(config.photo.file, root));
  const meta = await sharp(filePath).metadata();
  const minSide = Math.min(meta.width, meta.height);
  const crop = config.photo.crop ?? {
    x: Math.floor((meta.width - minSide) / 2),
    y: Math.floor((meta.height - minSide) / 2),
    size: minSide,
  };
  const size = 400;
  const image = sharp(filePath)
    .extract({
      left: Math.max(0, Math.min(crop.x, meta.width - 1)),
      top: Math.max(0, Math.min(crop.y, meta.height - 1)),
      width: Math.min(crop.size, meta.width - crop.x),
      height: Math.min(crop.size, meta.height - crop.y),
    })
    .resize(size, size)
    .removeAlpha();

  const grey = await image.clone().greyscale().sharpen({ sigma: 2.2, m1: 1.4, m2: 2.4 }).raw().toBuffer({ resolveWithObject: true });
  const step = size / 40;
  const cells = [];

  // Rounded squircle corner mask for a crisp pixel frame
  const inCorner = (r, c) => {
    const dr = Math.min(r, 39 - r);
    const dc = Math.min(c, 39 - c);
    return dr + dc < 3;
  };

  for (let row = 0; row < 40; row++) {
    for (let col = 0; col < 40; col++) {
      if (inCorner(row, col)) continue;
      let sum = 0;
      let n = 0;
      for (let y = row * step; y < (row + 1) * step; y++) {
        for (let x = col * step; x < (col + 1) * step; x++) {
          sum += grey.data[(y * size + x) * grey.info.channels];
          n++;
        }
      }
      cells.push({ col, row, lum: sum / n });
    }
  }

  // Boost local contrast so eyes, nose, fur contours and white cheeks stay vivid in 7 shades
  const lums = new Map(cells.map((c) => [c.row * 40 + c.col, c.lum]));
  const boosted = cells.map((c) => {
    const near = [];
    for (let y = -2; y <= 2; y++) {
      for (let x = -2; x <= 2; x++) {
        const v = lums.get((c.row + y) * 40 + c.col + x);
        if (v !== undefined) near.push(v);
      }
    }
    const mean = near.reduce((s, v) => s + v, 0) / near.length;
    return { ...c, lum: c.lum + 1.15 * (c.lum - mean) };
  });

  const sorted = boosted.map((c) => c.lum).sort((a, b) => a - b);
  const low = sorted[Math.floor(sorted.length * 0.02)];
  const high = sorted[Math.floor(sorted.length * 0.98)];
  return boosted.map((c) => ({
    ...c,
    light: Math.min(1, Math.max(0, (c.lum - low) / (high - low))) ** 1.22,
  }));
}

const PIXEL_FONT = {
  A: '01110 10001 10001 11111 10001 10001 10001',
  B: '11110 10001 10001 11110 10001 10001 11110',
  C: '01110 10001 10000 10000 10000 10001 01110',
  D: '11110 10001 10001 10001 10001 10001 11110',
  E: '11111 10000 10000 11110 10000 10000 11111',
  F: '11111 10000 10000 11110 10000 10000 10000',
  G: '01110 10001 10000 10111 10001 10001 01111',
  H: '10001 10001 10001 11111 10001 10001 10001',
  I: '11111 00100 00100 00100 00100 00100 11111',
  J: '00111 00010 00010 00010 00010 10010 01100',
  K: '10001 10010 10100 11000 10100 10010 10001',
  L: '10000 10000 10000 10000 10000 10000 11111',
  M: '10001 11011 10101 10101 10001 10001 10001',
  N: '10001 11001 10101 10011 10001 10001 10001',
  O: '01110 10001 10001 10001 10001 10001 01110',
  P: '11110 10001 10001 11110 10000 10000 10000',
  Q: '01110 10001 10001 10001 10101 10010 01101',
  R: '11110 10001 10001 11110 10100 10010 10001',
  S: '01111 10000 10000 01110 00001 00001 11110',
  T: '11111 00100 00100 00100 00100 00100 00100',
  U: '10001 10001 10001 10001 10001 10001 01110',
  V: '10001 10001 10001 10001 10001 01010 00100',
  W: '10001 10001 10001 10101 10101 10101 01010',
  X: '10001 10001 01010 00100 01010 10001 10001',
  Y: '10001 10001 01010 00100 00100 00100 00100',
  Z: '11111 00001 00010 00100 01000 10000 11111',
  0: '01110 10011 10101 10101 11001 10001 01110',
  1: '00100 01100 00100 00100 00100 00100 01110',
  2: '01110 10001 00001 00110 01000 10000 11111',
  3: '11110 00001 00001 01110 00001 00001 11110',
  4: '00010 00110 01010 10010 11111 00010 00010',
  5: '11111 10000 11110 00001 00001 10001 01110',
  6: '01110 10000 11110 10001 10001 10001 01110',
  7: '11111 00001 00010 00100 01000 01000 01000',
  8: '01110 10001 10001 01110 10001 10001 01110',
  9: '01110 10001 10001 01111 00001 00001 01110',
  ' ': '000 000 000 000 000 000 000',
  '-': '00000 00000 00000 11111 00000 00000 00000',
};

const portrait = await portraitPixels();

function header(theme, mode) {
  const c = card(1280, 440, theme, 13);
  const [sq0, a, b, d, e] = theme.sq;
  const ramp = [a, mix(a, b, 0.5), b, mix(b, d, 0.5), d, mix(d, e, 0.5), e];
  const occupied = new Map(portrait.map((p) => [`${p.col},${p.row}`, p]));

  // Subtle frame backing behind portrait
  c.add(c.rect(28, 32, 374, 374, mix(theme.card, theme.sq[0], 0.45), ` stroke="${theme.border}" stroke-width="1.5"`, 14));

  for (let row = 0; row < 40; row++) {
    for (let col = 0; col < 40; col++) {
      const p = occupied.get(`${col},${row}`);
      const x = 36 + col * 9;
      const y = 40 + row * 9;
      if (!p) {
        c.add(c.rect(x, y, 7.6, 7.6, sq0, '', 2));
      } else {
        const level = Math.min(6, Math.floor((mode === 'light' ? 1 - p.light : p.light) * 7));
        c.add(c.rect(x, y, 7.6, 7.6, ramp[level], c.anim('pop', (col + row) * 0.024), 2));
      }
    }
  }

  // Right telemetry strip
  c.css.push(
    '.pulse{animation:pulse 2.6s ease-in-out infinite}',
    '@keyframes pulse{0%,100%{opacity:1}50%{opacity:.28}}',
    '.noise{animation-name:noise}.lit{animation-name:lit}',
    '@keyframes noise{0%,14%{opacity:1}26%,92%{opacity:0}100%{opacity:1}}',
    '@keyframes lit{0%{opacity:0}4%,90%{opacity:1}96%,100%{opacity:0}}',
    '.pkt{animation:pkt 2.8s ease-in-out infinite}',
    '@keyframes pkt{0%,18%{opacity:.18;transform:scale(.82)}34%,52%{opacity:1;transform:scale(1.12)}70%,100%{opacity:.18;transform:scale(.82)}}',
  );

  c.add(c.rect(453, 38, 12, 12, theme.sq[3], ' class="pulse"', 3));
  c.add(c.text(475, 50, config.status, { size: 15, fill: theme.sq[3], bold: true }));
  c.add(c.text(1218, 50, config.location, { size: 15, fill: theme.sub, anchor: 'end' }));

  // 5x7 Pixel-Matrix Name (FROMIS06)
  const name = [...config.name.toUpperCase()].slice(0, 8);
  const lit = new Set();
  let width = 0;
  for (const ch of name) {
    const rows = (PIXEL_FONT[ch] ?? PIXEL_FONT[' ']).split(' ');
    rows.forEach((bits, row) => [...bits].forEach((bit, col) => bit === '1' && lit.add(`${width + col},${row}`)));
    width += rows[0].length + 1;
  }
  width -= 1;
  const cols = width + 4;
  const rows = 11;
  const step = Math.min(20, Math.floor(770 / cols));
  const gridW = cols * step;
  const gx = 453 + (765 - gridW) / 2;
  const gy = 76;
  const size = step - 2.6;
  const rnd = random(name.join('').length * 97 + 19);

  c.css.push(
    '.sweep{animation:sweep 13s linear infinite}',
    `@keyframes sweep{0%,38%{transform:translateX(0);opacity:1}58%{transform:translateX(${gridW + 240}px);opacity:1}59%,100%{opacity:0}}`,
  );

  for (let row = 0; row < rows; row++) {
    for (let col = 0; col < cols; col++) {
      const x = gx + col * step;
      const y = gy + row * step;
      c.add(c.rect(x, y, size, size, sq0, '', 2.5));
      const shade = theme.sq[Math.floor(rnd() * 4)];
      const isName = lit.has(`${col - 2},${row - 2}`);
      c.add(c.rect(x, y, size, size, shade, ` opacity="0" class="a noise" style="animation-delay:${num(rnd() * 0.35)}s"`, 2.5));
      if (isName) {
        c.add(c.rect(x, y, size, size, theme.sq[mode === 'light' ? 4 : 3], c.anim('lit', 1.8 + (col / cols) * 1.9), 2.5));
      }
    }
  }

  c.defs.push(
    `<linearGradient id="g"><stop offset="0" stop-color="#fff" stop-opacity="0"/><stop offset=".5" stop-color="#fff" stop-opacity=".6"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`,
    `<clipPath id="k">${[...lit]
      .map((key) => key.split(',').map(Number))
      .map(([col, row]) => `<rect x="${num(gx + (col + 2) * step)}" y="${num(gy + (row + 2) * step)}" width="${num(size)}" height="${num(size)}" rx="2.5"/>`)
      .join('')}</clipPath>`,
  );
  c.add(`<g clip-path="url(#k)"><rect class="sweep" x="${num(gx - 180)}" y="${num(gy)}" width="160" height="${rows * step}" fill="url(#g)" opacity="0"/></g>`);

  // Role & identity copy
  c.add(c.text(835, 290, `${config.displayName}  //  ${config.role}`, { size: 20, bold: true, anchor: 'middle' }));
  c.add(c.text(835, 322, config.subtitle, { size: 17, fill: theme.sub, anchor: 'middle' }));

  // Creative Twist: Animated Streaming CDC Pipeline bar (PG_WAL -> PRISMIO -> SINK_OK)
  const py = 356;
  // Source Node (x=453..565, w=112)
  c.add(c.rect(453, py, 112, 42, sq0, ` stroke="${theme.border}" stroke-width="1.5"`, 8));
  c.add(c.rect(468, py + 15, 11, 11, theme.sq[2], '', 2.5));
  c.add(c.text(487, py + 26, 'PG_WAL', { size: 15, bold: true }));

  // Stream 1 (10 packet squares, x=583..738)
  for (let i = 0; i < 10; i++) {
    const sx = 583 + i * 16;
    c.add(c.rect(sx, py + 15, 11, 11, sq0, '', 2.5));
    c.add(c.rect(sx, py + 15, 11, 11, theme.sq[3], ` class="pkt" style="animation-delay:${num(i * 0.14)}s"`, 2.5));
  }

  // Center Hub Node (PRISMIO_CDC, x=756..912, w=156)
  c.add(c.rect(756, py, 156, 42, mix(theme.card, theme.sq[1], 0.35), ` stroke="${theme.sq[3]}" stroke-width="1.8"`, 8));
  c.add(c.rect(771, py + 15, 11, 11, theme.sq[3], ' class="pulse"', 2.5));
  c.add(c.text(790, py + 26, 'PRISMIO_CDC', { size: 15, bold: true, fill: theme.sq[4] }));

  // Stream 2 (10 packet squares, x=930..1085)
  for (let i = 0; i < 10; i++) {
    const sx = 930 + i * 16;
    c.add(c.rect(sx, py + 15, 11, 11, sq0, '', 2.5));
    c.add(c.rect(sx, py + 15, 11, 11, i === 9 ? theme.hi : theme.sq[4], ` class="pkt" style="animation-delay:${num(1.25 + i * 0.14)}s"`, 2.5));
  }

  // Sink Node (x=1102..1218, w=116)
  c.add(c.rect(1102, py, 116, 42, sq0, ` stroke="${theme.border}" stroke-width="1.5"`, 8));
  c.add(c.rect(1117, py + 15, 11, 11, theme.hi, ' class="pulse"', 2.5));
  c.add(c.text(1136, py + 26, 'SINK_OK', { size: 15, bold: true }));

  return c.finish(`${config.name} (${config.displayName}), ${config.role}, ${config.location}`);
}

/* ---------- 2. about (Dual-Branch git log --graph --all) ---------- */

function about(theme) {
  const rows = config.about;
  const rowGap = 58;
  const topY = 96;
  const h = topY + rows.length * rowGap + 18;
  const c = card(1280, h, theme, 12);

  title(c, '$ git log --graph --all --oneline');
  // Top-right branch legend
  c.add(c.rect(1022, 29, 13, 13, theme.sq[3], '', 3));
  c.add(c.text(1042, 41, 'main', { size: 16, fill: theme.sub }));
  c.add(c.rect(1108, 29, 13, 13, theme.hi, '', 3));
  c.add(c.text(1128, 41, 'discipline', { size: 16, fill: theme.sub }));

  const trunkLen = (rows.length - 1) * rowGap;
  c.css.push(
    `.trunk{stroke-dasharray:${trunkLen};animation:trunk 12s linear infinite backwards}`,
    `@keyframes trunk{0%{stroke-dashoffset:${trunkLen}}${num((rows.length * 0.55 * 100) / 12)}%,88%{stroke-dashoffset:0}93%,100%{stroke-dashoffset:${trunkLen}}}`,
    '.fork{stroke-dasharray:180;animation:fork 12s linear infinite backwards}',
    '@keyframes fork{0%,12%{stroke-dashoffset:180}36%,88%{stroke-dashoffset:0}93%,100%{stroke-dashoffset:180}}',
  );

  // Main trunk line
  c.add(`<path class="trunk" d="M48 ${topY}v${trunkLen}" stroke="${theme.sq[2]}" stroke-width="3.5" fill="none"/>`);

  // Fork/merge curves for discipline branch commits
  rows.forEach((r, i) => {
    if (r.branch !== 'discipline') return;
    const y = topY + i * rowGap;
    const yPrev = y - rowGap;
    const yNext = y + rowGap;
    const d = `M48 ${yPrev} C48 ${yPrev + 34}, 84 ${y - 34}, 84 ${y} C84 ${y + 34}, 48 ${yNext - 34}, 48 ${yNext}`;
    c.add(`<path class="fork" d="${d}" stroke="${theme.hi}" stroke-width="3" fill="none" opacity="0.9"/>`);
  });

  rows.forEach(({ branch, ref, message, date }, i) => {
    const y = topY + i * rowGap;
    const isAlt = branch === 'discipline';
    const nodeX = isAlt ? 84 : 48;
    const accent = isAlt ? theme.hi : theme.sq[3];
    const hash = createHash('sha1').update(message).digest('hex').slice(0, 7);
    const refText = ref ? `(${ref}) ` : '';

    c.add(`<g${c.anim('fade', i * 0.52)}>`);
    c.add(c.rect(nodeX - 9, y - 9, 18, 18, i === 0 ? theme.sq[4] : accent, '', 4));
    c.add(c.text(118, y + 7, hash, { size: 20, fill: accent, bold: true }));
    let x = 118 + 8 * 12.2;
    if (refText) {
      c.add(c.text(x, y + 7, refText, { size: 20, bold: true, fill: accent }));
      x += refText.length * 12.2;
    }
    const maxChars = Math.floor((1115 - x) / 12);
    const short = message.length > maxChars ? `${message.slice(0, maxChars - 1)}…` : message;
    c.add(c.text(x, y + 7, short, { size: 20 }));
    c.add(c.text(1248, y + 7, date, { size: 18, fill: theme.sub, anchor: 'end' }));
    c.add('</g>');
  });

  return c.finish(`About: ${rows.map((r) => `${r.message} (${r.date})`).join('; ')}`);
}

/* ---------- 3. stack (4-Layer Architectural Bento Matrix) ---------- */

function stack(theme) {
  const tools = config.stack.slice(0, 16);
  const rowsCount = Math.ceil(tools.length / 8);
  const c = card(1280, 82 + rowsCount * 158, theme, 12);
  title(c, '$ ls --group-by=layer stack/');

  const layerColor = {
    CORE: theme.sq[3],
    DATA: theme.sq[2],
    INFRA: theme.hi,
    APP: theme.sq[4],
  };

  // Top-right layer legend
  const layers = ['CORE', 'DATA', 'INFRA', 'APP'];
  layers.forEach((layer, idx) => {
    const lx = 890 + idx * 92;
    c.add(c.rect(lx, 29, 11, 11, layerColor[layer], '', 2.5));
    c.add(c.text(lx + 17, 40, layer, { size: 14, fill: theme.sub, bold: true }));
  });

  tools.forEach((item, i) => {
    const tool = typeof item === 'string' ? { name: item, layer: 'CORE' } : item;
    const col = i % 8;
    const row = Math.floor(i / 8);
    const x = 30 + col * 154;
    const y = 72 + row * 158;
    const lColor = layerColor[tool.layer] ?? theme.sq[3];
    const borderAttr = tool.primary ? ` stroke="${theme.sq[3]}" stroke-width="1.8"` : ` stroke="${theme.border}" stroke-width="1"`;

    c.add(`<g${c.anim('flip', (col + row * 2) * 0.11)}>`);
    c.add(c.rect(x, y, 142, 144, theme.sq[0], borderAttr, 14));
    // Layer dot + tag at top of tile
    c.add(c.rect(x + 12, y + 12, 8, 8, lColor, '', 2));
    c.add(c.text(x + 25, y + 20, tool.layer, { size: 11, fill: theme.sub, bold: true }));
    if (tool.primary) {
      c.add(c.rect(x + 122, y + 12, 8, 8, theme.hi, '', 2));
    }
    c.add(logo(tool.name, x + 46, y + 38, 50, theme.text));
    const fontSize = tool.name.length > 10 ? 15 : tool.name.length > 8 ? 17 : 19;
    c.add(c.text(x + 71, y + 123, tool.name, { size: fontSize, bold: !!tool.primary, anchor: 'middle' }));
    c.add('</g>');
  });

  return c.finish(`Stack: ${tools.map((t) => (typeof t === 'string' ? t : t.name)).join(', ')}`);
}

/* ---------- 4. stats (Log-Scale Falling Towers with Peak Cap Highlight) ---------- */

function stats(theme) {
  const c = card(630, 360, theme, 11);
  title(c, '$ gh stats --log-scale');
  const items = [
    ['commits', 'commits'],
    ['pullRequests', 'PRs'],
    ['issues', 'issues'],
    ['stars', 'stars'],
    ['repos', 'repos'],
  ];
  const max = Math.max(1, ...items.map(([key]) => data.stats[key]));
  items.forEach(([key, label], i) => {
    const value = data.stats[key];
    const blocks = value ? Math.max(1, Math.round((Math.log10(value + 1) / Math.log10(max + 1)) * 10)) : 0;
    const x = 40 + i * 114;
    const isTop = value === max && value > 0;
    for (let b = 0; b < blocks; b++) {
      const isCap = b === blocks - 1;
      const fill = isCap && isTop ? theme.hi : isCap ? theme.sq[4] : theme.sq[1 + Math.min(3, Math.floor((b / 10) * 4))];
      for (let k = 0; k < 3; k++) {
        c.add(c.rect(x + 8 + k * 26, 290 - b * 19, 23, 16, fill, c.anim('drop', i * 0.28 + b * 0.11)));
      }
    }
    c.add(
      c.text(x + 46, 290 - blocks * 19 + 4, fmt(value), {
        size: 24,
        bold: true,
        fill: isTop ? theme.hi : theme.text,
        anchor: 'middle',
        extra: c.anim('fade', i * 0.28 + blocks * 0.11),
      }),
    );
    c.add(c.text(x + 46, 336, label, { size: 19, fill: theme.sub, anchor: 'middle' }));
  });
  sampleLabel(c);
  return c.finish(`Stats${data.sample ? ' (sample data)' : ''}: ${items.map(([key, label]) => `${fmt(data.stats[key])} ${label}`).join(', ')}`);
}

/* ---------- 5. languages (10x10 Diagonal-Wave Mosaic Matrix) ---------- */

function languageShares() {
  const excluded = new Set((config.excludeLanguages ?? []).map((s) => s.toLowerCase()));
  const sorted = Object.entries(data.languages)
    .filter(([name]) => !excluded.has(name.toLowerCase()))
    .sort((a, b) => b[1] - a[1]);
  const top = sorted.slice(0, 5);
  const rest = sorted.slice(5).reduce((sum, [, v]) => sum + v, 0);
  if (rest) top.push(['Other', rest]);
  const total = top.reduce((sum, [, v]) => sum + v, 0);
  if (!total) return [];
  const shares = top.map(([name, v]) => ({ name, exact: (v / total) * 100, squares: Math.floor((v / total) * 100) }));
  const left = 100 - shares.reduce((sum, s) => sum + s.squares, 0);
  [...shares]
    .sort((a, b) => (b.exact % 1) - (a.exact % 1))
    .slice(0, left)
    .forEach((s) => s.squares++);
  return shares;
}

function languages(theme) {
  const c = card(630, 360, theme, 12);
  title(c, '$ cloc --matrix 10x10');
  const shares = languageShares();
  const colours = [theme.sq[4], theme.sq[3], theme.hi, theme.sq[2], theme.sq[1], mix(theme.sub, theme.card, 0.35)];
  const squares = shares.flatMap((s, i) => Array(s.squares).fill(colours[i]));

  for (let i = 0; i < 100; i++) {
    const col = i % 10;
    const row = Math.floor(i / 10);
    const x = 28 + col * 28;
    const y = 66 + row * 28;
    c.add(c.rect(x, y, 24, 24, theme.sq[0], '', 4));
    if (squares[i]) {
      const diagDelay = (col + row) * 0.12 + col * 0.02;
      c.add(c.rect(x, y, 24, 24, squares[i], c.anim('pop', diagDelay), 4));
    }
  }

  shares.forEach((s, i) => {
    const y = 90 + i * 46;
    c.add(c.rect(330, y - 16, 18, 18, colours[i], '', 4));
    const displayName = s.name.length > 13 ? `${s.name.slice(0, 12)}…` : s.name;
    c.add(c.text(358, y, displayName, { size: 20, bold: i === 0 }));
    c.add(c.text(602, y, s.exact < 1 ? '<1%' : `${Math.round(s.exact)}%`, { size: 20, fill: theme.sub, anchor: 'end' }));
    // Mini proportion bar underneath each legend item
    c.add(c.rect(358, y + 9, 244, 4, theme.sq[0], '', 2));
    c.add(c.rect(358, y + 9, Math.max(6, (244 * s.exact) / 100), 4, colours[i], c.anim('fade', 0.4 + i * 0.2), 2));
  });

  if (!shares.length) c.add(c.text(330, 190, 'No languages yet', { size: 20, fill: theme.sub }));
  sampleLabel(c);
  return c.finish(`Languages${data.sample ? ' (sample data)' : ''}: ${shares.map((s) => `${s.name} ${Math.round(s.exact)}%`).join(', ')}`);
}

/* ---------- 6. EXCLUSIVE: Anki Japanese Learning Telemetry Card ---------- */

function ankiCard(theme) {
  const c = card(1280, 290, theme, 13);
  title(c, '$ anki --stats --lang=ja --window=30d');
  c.add(c.rect(998, 25, 252, 26, theme.sq[0], ` stroke="${theme.border}"`, 6));
  c.add(c.text(1124, 43, 'SPACED REPETITION // LIVE', { size: 13, fill: theme.hi, bold: true, anchor: 'middle' }));

  const entries = ankiHistory
    ? Object.entries(ankiHistory)
        .map(([date, m]) => ({ date, reviews: m.review_count || 0, ms: m.total_time_ms || 0, ok: m.success_count || 0 }))
        .sort((a, b) => a.date.localeCompare(b.date))
    : [];

  const totalReviews = entries.reduce((s, d) => s + d.reviews, 0);
  const totalMs = entries.reduce((s, d) => s + d.ms, 0);
  const totalOk = entries.reduce((s, d) => s + d.ok, 0);
  const totalHours = totalMs / (1000 * 60 * 60);
  const retention = totalReviews > 0 ? (totalOk / totalReviews) * 100 : 0;
  const pace = totalReviews > 0 ? totalMs / totalReviews / 1000 : 0;
  const peak = Math.max(1, ...entries.map((d) => d.reviews));

  // Pad to 35 days (7 cols x 5 rows) ending at the latest recorded date
  const padded = [...entries];
  while (padded.length < 35) padded.unshift({ date: '', reviews: 0, ms: 0, ok: 0 });
  const grid35 = padded.slice(-35);

  const heatColor = (n) => {
    if (n === 0) return theme.sq[0];
    if (n < 40) return theme.sq[1];
    if (n < 100) return theme.sq[2];
    if (n < 180) return theme.sq[3];
    return theme.hi; // Peak hardcore study days glow gold!
  };

  // Left: 7x5 Heatmap Grid
  c.add(c.text(28, 78, '35-day review matrix', { size: 15, fill: theme.sub }));
  for (let col = 0; col < 7; col++) {
    for (let row = 0; row < 5; row++) {
      const idx = col * 5 + row;
      const dayData = grid35[idx];
      const x = 28 + col * 34;
      const y = 92 + row * 32;
      c.add(c.rect(x, y, 27, 27, heatColor(dayData.reviews), c.anim('pop', col * 0.1 + row * 0.05), 5));
    }
  }
  c.add(c.text(28, 268, '0', { size: 13, fill: theme.sub }));
  [theme.sq[0], theme.sq[1], theme.sq[2], theme.sq[3], theme.hi].forEach((colHex, i) => {
    c.add(c.rect(46 + i * 18, 256, 13, 13, colHex, '', 3));
  });
  c.add(c.text(142, 268, '180+ cards/day', { size: 13, fill: theme.sub }));

  // Vertical divider 1
  c.add(`<line x1="286" y1="68" x2="286" y2="268" stroke="${theme.border}" stroke-width="1.5"/>`);

  // Center: 21-day Stacked-Square Velocity Equalizer
  c.add(c.text(312, 78, `daily review pulse (peak: ${fmt(peak)} cards)`, { size: 15, fill: theme.sub }));
  const pulse21 = grid35.slice(-21);
  pulse21.forEach((d, i) => {
    const blocks = d.reviews ? Math.max(1, Math.round((d.reviews / peak) * 10)) : 0;
    const x = 312 + i * 22;
    const isPeak = d.reviews === peak && d.reviews > 0;
    // Empty base tick
    c.add(c.rect(x, 236, 16, 6, theme.sq[0], '', 2));
    for (let b = 0; b < blocks; b++) {
      const fill = isPeak && b === blocks - 1 ? theme.hi : b >= 7 ? theme.hi : theme.sq[1 + Math.min(3, Math.floor((b / 9) * 4))];
      c.add(c.rect(x, 224 - b * 14, 16, 11, fill, c.anim('rise', 0.25 + i * 0.06 + b * 0.04), 2.5));
    }
  });
  c.add(c.text(312, 268, 'last 21 days  ·  each peak bar = max focus session', { size: 13, fill: theme.sub }));

  // Vertical divider 2
  c.add(`<line x1="794" y1="68" x2="794" y2="268" stroke="${theme.border}" stroke-width="1.5"/>`);

  // Right: 4 Telemetry Readouts + Retention 10-Square Gauge
  const metrics = [
    ['TOTAL REVIEWS', `${fmt(totalReviews)} cards`, theme.sq[3]],
    ['TIME INVESTED', `${totalHours.toFixed(1)} hrs`, theme.text],
    ['RETENTION RATE', `${retention.toFixed(1)}%`, theme.hi],
    ['AVERAGE PACE', `${pace.toFixed(1)}s / card`, theme.text],
  ];

  metrics.forEach(([label, val, color], i) => {
    const y = 96 + i * 48;
    c.add(`<g${c.anim('fade', 0.5 + i * 0.3)}>`);
    c.add(c.text(822, y, label, { size: 14, fill: theme.sub, bold: true }));
    c.add(c.text(1248, y, val, { size: 22, fill: color, bold: true, anchor: 'end' }));
    if (i === 2) {
      // 10-square retention gauge
      const litCount = Math.round(retention / 10);
      for (let g = 0; g < 10; g++) {
        c.add(c.rect(982 + g * 16, y - 13, 12, 12, g < litCount ? theme.hi : theme.sq[0], '', 3));
      }
    }
    if (i < 3) {
      c.add(`<line x1="822" y1="${y + 16}" x2="1248" y2="${y + 16}" stroke="${theme.border}" stroke-width="1" opacity="0.65"/>`);
    }
    c.add('</g>');
  });

  return c.finish(`Anki Japanese 30-day stats: ${fmt(totalReviews)} reviews, ${totalHours.toFixed(1)} hrs, ${retention.toFixed(1)}% retention, ${pace.toFixed(1)}s per card`);
}

/* ---------- 7. streak (Full-Year Matrix + Gold Longest Streak) ---------- */

function streaks() {
  const days = data.weeks.flat();
  let longest = [];
  let run = [];
  for (const d of days) {
    run = d.count ? [...run, d] : [];
    if (run.length > longest.length) longest = run;
  }
  const past = days.at(-1)?.count ? days : days.slice(0, -1);
  let start = past.length;
  while (start && past[start - 1].count) start--;
  return { longest, current: past.slice(start) };
}

const fmtDate = (date) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
const range = (run) => (!run.length ? 'no active days' : run.length === 1 ? fmtDate(run[0].date) : `${fmtDate(run[0].date)} – ${fmtDate(run.at(-1).date)}`);

function streak(theme) {
  const c = card(1280, 330, theme, 14);
  title(c, '$ git log --since="1 year ago" --streak');
  const { longest, current } = streaks();
  const inLongest = new Map(longest.map((d, i) => [d.date, i]));
  const step = Math.min(0.14, 4 / Math.max(1, longest.length));

  c.css.push(
    '.day{animation-name:day}',
    '@keyframes day{0%{opacity:0;transform:scale(0)}3%{opacity:1;transform:scale(1.45)}6%,74%{opacity:1;transform:scale(1)}80%,100%{opacity:0;transform:scale(1)}}',
  );

  data.weeks.forEach((week, w) => {
    const first = new Date(`${week[0].date}T00:00:00Z`);
    if (w && first.getUTCDate() <= 7 && w < data.weeks.length - 2) {
      c.add(c.text(28 + w * 16, 100, first.toLocaleDateString('en-US', { month: 'short', timeZone: 'UTC' }), { size: 16, fill: theme.sub }));
    }
    for (const d of week) {
      const x = 28 + w * 16;
      const y = 114 + new Date(`${d.date}T00:00:00Z`).getUTCDay() * 16;
      c.add(c.rect(x, y, 13, 13, theme.sq[d.level], c.anim('pop', w * 0.032 + (y - 114) / 420), 2.5));
      if (inLongest.has(d.date)) {
        c.add(
          c.rect(
            x,
            y,
            13,
            13,
            theme.hi,
            ` stroke="${theme.text}" stroke-width="1.4"${c.anim('day', 2.8 + inLongest.get(d.date) * step)}`,
            2.5,
          ),
        );
      }
    }
  });

  // Legend
  c.add(c.rect(28, 252, 13, 13, theme.hi, ` stroke="${theme.text}" stroke-width="1.2"`, 2.5));
  c.add(c.text(49, 264, 'amber outlined squares = longest streak', { size: 16, fill: theme.sub }));

  // Vertical divider
  c.add(`<line x1="890" y1="68" x2="890" y2="292" stroke="${theme.border}" stroke-width="1.5"/>`);

  const blocks = [
    ['total contributions', fmt(data.total), data.weeks.length ? range([data.weeks[0][0], data.weeks.at(-1).at(-1)]) : '', theme.sq[3]],
    ['current streak', `${current.length} ${current.length === 1 ? 'day' : 'days'}`, range(current), theme.sq[4]],
    ['longest streak', `${longest.length} ${longest.length === 1 ? 'day' : 'days'}`, range(longest), theme.hi],
  ];

  blocks.forEach(([label, value, dates, accent], i) => {
    const y = 78 + i * 82;
    c.add(`<g${c.anim('fade', 0.6 + i * 0.45)}>`);
    c.add(c.text(916, y, label, { size: 16, fill: theme.sub }));
    c.add(c.text(916, y + 32, value, { size: 29, bold: true, fill: accent }));
    c.add(c.text(916, y + 54, dates, { size: 15, fill: theme.sub }));
    c.add('</g>');
  });

  sampleLabel(c);
  return c.finish(
    `${data.sample ? 'Sample data: ' : ''}${fmt(data.total)} contributions, current streak ${current.length} ${current.length === 1 ? 'day' : 'days'}, longest streak ${longest.length} ${longest.length === 1 ? 'day' : 'days'}`,
  );
}

/* ---------- 8. projects (Heading + 4 Indexed Hardware-Style Cards) ---------- */

function projectsHeading(theme) {
  const c = card(1280, 88, theme, 10);
  c.add(c.text(28, 53, '$ ls -la projects/', { size: 25, bold: true }));
  for (let i = 0; i < 24; i++) {
    const fill = i % 6 === 5 ? theme.hi : theme.sq[1 + (i % 4)];
    c.add(c.rect(820 + i * 18, 37, 14, 14, fill, c.anim('pop', i * 0.075), 3));
  }
  return c.finish('Projects');
}

const LANGUAGE_COLOURS = {
  TypeScript: '#3178C6',
  JavaScript: '#F1E05A',
  Python: '#3572A5',
  Java: '#B07219',
  HTML: '#E34C26',
  CSS: '#663399',
  Dart: '#00B4AB',
  Go: '#00ADD8',
  Rust: '#DEA584',
  Swift: '#F05138',
  C: '#555555',
  'C++': '#F34B7D',
  'Jupyter Notebook': '#DA5B0B',
};

function project(theme, p, idx) {
  const c = card(630, 256, theme, 11);
  const nameSize = Math.min(25, Math.floor(470 / (p.name.length * 0.6)));
  const indexLabel = String(idx + 1).padStart(2, '0');

  c.add(c.rect(28, 30, 16, 16, idx === 0 ? theme.hi : theme.sq[3], c.anim('pop', 0), 3.5));
  c.add(c.text(56, 45, p.name, { size: nameSize, bold: true, extra: c.anim('fade', 0.18) }));

  // Top-right module index badge
  c.add(c.rect(552, 22, 50, 30, theme.sq[0], ` stroke="${theme.border}"`, 6));
  c.add(c.text(577, 43, indexLabel, { size: 16, fill: theme.sq[3], bold: true, anchor: 'middle' }));

  wrap(p.description, 47, 3).forEach((line, i) =>
    c.add(c.text(28, 92 + i * 29, line, { size: 19, fill: theme.sub, extra: c.anim('fade', 0.45 + i * 0.22) })),
  );

  let x = 28;
  p.tags.slice(0, 3).forEach((tag, i) => {
    const width = tag.length * 10.2 + 22;
    c.add(
      `<g${c.anim('pop', 1.2 + i * 0.18)}>${c.rect(x, 174, width, 28, theme.sq[0], ` stroke="${theme.border}"`, 6)}${c.text(x + width / 2, 193, tag, { size: 16, anchor: 'middle' })}</g>`,
    );
    x += width + 10;
  });

  c.add(c.rect(28, 221, 14, 14, LANGUAGE_COLOURS[p.language] ?? theme.sq[3], c.anim('pop', 1.8), 3));
  c.add(c.text(52, 234, p.language, { size: 18, extra: c.anim('fade', 1.9) }));
  c.add(c.text(602, 234, 'OPEN ->', { size: 15, fill: theme.sq[3], bold: true, anchor: 'end', extra: c.anim('fade', 2.1) }));

  return c.finish(`${p.name}: ${p.description}`);
}

/* ---------- 9. links (GitHub, LinkedIn, LeetCode, Email) ---------- */

const LINKS = [
  ['github', 'GitHub'],
  ['linkedin', 'LinkedIn'],
  ['leetcode', 'LeetCode'],
  ['email', 'Email'],
];

function link(theme, key, label, index) {
  const c = card(300, 88, theme, 10);
  const width = 40 + label.length * 15.2;
  const x = (300 - width) / 2;
  c.add(c.rect(274, 14, 10, 10, index % 2 === 0 ? theme.sq[3] : theme.hi, c.anim('pop', index * 0.2), 2.5));
  c.add(`<g${c.anim('pop', index * 0.24)}>${logo(key, x, 29, 30, theme.sq[3])}</g>`);
  c.add(c.text(x + 40, 53, label, { size: 25, bold: true, extra: c.anim('fade', 0.28 + index * 0.24) }));
  return c.finish(label);
}

/* ---------- 10. footer (git push + 60-square bar + Resilience Quote) ---------- */

function footer(theme) {
  const c = card(1280, 206, theme, 10);
  c.add(c.text(28, 44, '$ git push origin main', { size: 23, bold: true, extra: c.anim('fade', 0) }));
  for (let i = 0; i < 60; i++) {
    const x = 28 + i * 20.5;
    const fill = i === 59 ? theme.hi : theme.sq[1 + Math.floor(i / 15)];
    c.add(c.rect(x, 64, 16, 28, theme.sq[0], '', 3));
    c.add(c.rect(x, 64, 16, 28, fill, c.anim('pop', 0.55 + i * 0.048), 3));
  }
  c.add(c.text(28, 126, 'Everything up-to-date', { size: 20, fill: theme.sq[3], bold: true, extra: c.anim('fade', 3.7) }));
  c.add(c.text(1252, 126, `${config.username} // auto-synced daily`, { size: 16, fill: theme.sub, anchor: 'end', extra: c.anim('fade', 3.9) }));
  c.add(`<line x1="28" y1="148" x2="1252" y2="148" stroke="${theme.border}" stroke-width="1.2" stroke-dasharray="6 6"/>`);
  c.add(c.text(640, 180, `"${config.quote}"`, { size: 16, fill: theme.sub, anchor: 'middle', extra: c.anim('fade', 4.1) }));
  return c.finish(`git push origin main: Everything up-to-date. ${config.quote}`);
}

/* ---------- write cards & README.md ---------- */

const cards = [
  ['header', header],
  ['about', about],
  ['stack', stack],
  ['stats', stats],
  ['languages', languages],
  ...(ankiHistory ? [['anki', ankiCard]] : []),
  ['streak', streak],
  ['projects', projectsHeading],
  ...config.projects.slice(0, 4).map((p, i) => [`project-${i + 1}`, (t) => project(t, p, i)]),
  ...LINKS.map(([key, label], i) => [`link-${key}`, (t) => link(t, key, label, i)]),
  ['footer', footer],
];

const outDir = new URL('profile/cards/', root);
await rm(outDir, { recursive: true, force: true });
await mkdir(outDir, { recursive: true });
const labels = {};

for (const [name, draw] of cards) {
  for (const [mode, theme] of Object.entries(THEMES)) {
    const svg = await draw(theme, mode);
    if (!svg.startsWith('<svg ') || !svg.trimEnd().endsWith('</svg>')) {
      throw new Error(`Invalid SVG generated for ${name}-${mode}`);
    }
    if (/keyboard|\u2328/i.test(svg)) {
      throw new Error(`Forbidden keyboard icon detected in ${name}-${mode}`);
    }
    labels[name] = svg.match(/aria-label="([^"]*)"/)[1];
    await writeFile(new URL(`${name}-${mode}.svg`, outDir), svg);
  }
}

const picture = (name, width) =>
  `<picture><source media="(prefers-color-scheme: dark)" srcset="profile/cards/${name}-dark.svg"><img src="profile/cards/${name}-light.svg" width="${width}" alt="${labels[name]}"></picture>`;
const linked = (name, width, url) => (url ? `<a href="${esc(url)}">${picture(name, width)}</a>` : picture(name, width));
const row = (...items) => `<p align="center">\n${items.join('\n')}\n</p>`;

const projectItems = config.projects.slice(0, 4).map((p, i) => linked(`project-${i + 1}`, '49%', p.url));
const projectRows = [];
for (let i = 0; i < projectItems.length; i += 2) projectRows.push(row(...projectItems.slice(i, i + 2)));

const href = (key) => {
  const value = config.links[key];
  return key === 'email' && value ? `mailto:${value}` : value;
};

const readmeParts = [
  '<!-- Generated by profile/render.mjs. Edit profile/config.json, not this file. -->',
  row(picture('header', '100%')),
  row(picture('about', '100%')),
  row(picture('stack', '100%')),
  row(picture('stats', '49%'), picture('languages', '49%')),
  ...(ankiHistory ? [row(picture('anki', '100%'))] : []),
  row(picture('streak', '100%')),
  row(picture('projects', '100%')),
  ...projectRows,
  row(...LINKS.map(([key]) => linked(`link-${key}`, '23%', href(key)))),
  row(picture('footer', '100%')),
];

await writeFile(new URL('README.md', root), `${readmeParts.join('\n\n')}\n`);
console.log(`Rendered ${cards.length * 2} cards${data.sample ? ' with sample data' : ''} and README.md.`);
