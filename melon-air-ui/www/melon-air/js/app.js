/**
 * Melon Air Core Application Shell, Shared UI Helpers & Page Registry.
 * Pure ES module, zero external CDN dependencies.
 */

import { ubus } from './ubus.js';
import { ViewCache } from './view-cache.js';
import { applyWireless, readHotspot, wifiAction } from './wireless.js';
import { lockMode, submitRequestedBands, submitLocks } from './cellular-lock.js';
import { mobilePages } from './pages/mobile.js';

export { ubus };

// ============ Shared Reactive State ============
export const state = {
  sysinfo: null,
  status: null,
  sig: null,
  cell: null,
  clients: [],
  cache: new ViewCache(), // Last confirmed view data, discarded on logout.
  smsUnread: 0,
  latestOtp: null,
  aiConfig: null,
  activePage: 'overview',
  theme: 'light',
  notifs: []
};

// An unknown value must never look like a confirmed "off" switch.
export function paintSwitch(el, value) {
  if (value == null || value === '') {
    el.disabled = true;
    el.setAttribute('aria-busy', 'true');
    el.removeAttribute('aria-checked');
    return;
  }
  // Polling must not unlock a switch disabled by an in-flight write.
  if (el.hasAttribute('aria-busy')) {
    el.removeAttribute('aria-busy');
    el.disabled = false;
  }
  const on = value === true || value === 1 || value === '1';
  el.classList.toggle('on', on);
  el.setAttribute('aria-checked', String(on));
}

// ============ Utility Helpers ============
export function escapeHtml(str) {
  if (str === null || str === undefined) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${(n / 1024 ** 3).toFixed(2)} GB`;
}

export function formatSpeed(bytesPerSec) {
  const n = Number(bytesPerSec) || 0;
  if (n < 1024) return `${Math.round(n)} B/s`;
  if (n < 1024 ** 2) return `${(n / 1024).toFixed(1)} KB/s`;
  return `${(n / 1024 ** 2).toFixed(1)} MB/s`;
}

export function formatMbps(bytesPerSec) {
  const mbps = ((Number(bytesPerSec) || 0) * 8) / 1_000_000;
  if (mbps >= 100) return `${mbps.toFixed(1)} Mbps`;
  if (mbps >= 1) return `${mbps.toFixed(2)} Mbps`;
  const kbps = ((Number(bytesPerSec) || 0) * 8) / 1000;
  return `${kbps.toFixed(0)} Kbps`;
}

export function ledTimeoutSeconds(data) {
  const value = data.timeout ?? data.auto_off;
  return value != null && value !== '' && Number.isFinite(Number(value)) ? Number(value) : null;
}

export function formatUptime(sec) {
  if (sec == null || sec === '') return '—';
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}天 ${h}小时`;
  if (h > 0) return `${h}小时 ${m}分`;
  return `${m}分钟`;
}

export function copyText(text, label = '内容') {
  const val = String(text ?? '');
  if (!val) return;
  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(val).catch(() => fallbackCopy(val));
  } else {
    fallbackCopy(val);
  }
  toast(`已复制${label}：${val.length > 24 ? val.slice(0, 24) + '…' : val}`, 'success');
}

function fallbackCopy(val) {
  const ta = document.createElement('textarea');
  ta.value = val;
  ta.style.position = 'fixed';
  ta.style.opacity = '0';
  document.body.appendChild(ta);
  ta.select();
  try { document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove();
}

// ============ Crisp Inline SVG Flags (Zero Emoji Tofu) ============
const FLAG_SVGS = {
  HK: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#DE2910"/><g fill="#fff" transform="translate(12,8)"><circle r="1.4" cy="-3.4"/><circle r="1.4" cx="3.2" cy="-1"/><circle r="1.4" cx="2" cy="2.8"/><circle r="1.4" cx="-2" cy="2.8"/><circle r="1.4" cx="-3.2" cy="-1"/></g></svg>',
  TW: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#FE0000"/><rect width="12" height="8" fill="#000095"/><circle cx="6" cy="4" r="2.2" fill="#fff"/></svg>',
  JP: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#fff"/><circle cx="12" cy="8" r="4.5" fill="#BC002D"/></svg>',
  SG: '<svg viewBox="0 0 24 16"><rect width="24" height="8" fill="#EF3340"/><rect y="8" width="24" height="8" fill="#fff"/><circle cx="5.2" cy="4" r="2.6" fill="#fff"/><circle cx="6.2" cy="4" r="2.2" fill="#EF3340"/><circle cx="8.6" cy="4" r="0.8" fill="#fff"/></svg>',
  US: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#fff"/><g fill="#B22234"><rect y="0" width="24" height="2"/><rect y="4" width="24" height="2"/><rect y="8" width="24" height="2"/><rect y="12" width="24" height="2"/><rect y="14.5" width="24" height="1.5"/></g><rect width="11" height="8.5" fill="#3C3B6E"/><g fill="#fff"><circle cx="2.5" cy="2.2" r="0.7"/><circle cx="5.5" cy="2.2" r="0.7"/><circle cx="8.5" cy="2.2" r="0.7"/><circle cx="4" cy="4.3" r="0.7"/><circle cx="7" cy="4.3" r="0.7"/><circle cx="2.5" cy="6.4" r="0.7"/><circle cx="5.5" cy="6.4" r="0.7"/><circle cx="8.5" cy="6.4" r="0.7"/></g></svg>',
  GB: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#012169"/><path d="M0 0L24 16M24 0L0 16" stroke="#fff" stroke-width="3"/><path d="M0 0L24 16M24 0L0 16" stroke="#C8102E" stroke-width="1.4"/><path d="M12 0V16M0 8H24" stroke="#fff" stroke-width="4.5"/><path d="M12 0V16M0 8H24" stroke="#C8102E" stroke-width="2.5"/></svg>',
  KR: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#fff"/><circle cx="12" cy="8" r="3.8" fill="#CD2E3A"/><path d="M8.2 8a3.8 3.8 0 0 0 7.6 0c0-1.1-1-1.9-1.9-1.9s-1.9.8-1.9 1.9-.9 1.9-1.9 1.9-1.9-.8-1.9-1.9z" fill="#0047A0"/><g stroke="#111" stroke-width="0.9"><line x1="4" y1="4.5" x2="6.5" y2="2.5"/><line x1="17.5" y1="2.5" x2="20" y2="4.5"/><line x1="4" y1="11.5" x2="6.5" y2="13.5"/><line x1="17.5" y1="13.5" x2="20" y2="11.5"/></g></svg>',
  DE: '<svg viewBox="0 0 24 16"><rect width="24" height="5.3" fill="#111"/><rect y="5.3" width="24" height="5.4" fill="#DD0000"/><rect y="10.7" width="24" height="5.3" fill="#FFCE00"/></svg>',
  FR: '<svg viewBox="0 0 24 16"><rect width="8" height="16" fill="#0055A4"/><rect x="8" width="8" height="16" fill="#fff"/><rect x="16" width="8" height="16" fill="#EF4135"/></svg>',
  NL: '<svg viewBox="0 0 24 16"><rect width="24" height="5.3" fill="#AE1C28"/><rect y="5.3" width="24" height="5.4" fill="#fff"/><rect y="10.7" width="24" height="5.3" fill="#21468B"/></svg>',
  CA: '<svg viewBox="0 0 24 16"><rect width="6" height="16" fill="#D80621"/><rect x="6" width="12" height="16" fill="#fff"/><rect x="18" width="6" height="16" fill="#D80621"/><polygon points="12,3.5 13.3,7 16,6.5 14,9 14.8,11 12,10 9.2,11 10,9 8,6.5 10.7,7" fill="#D80621"/></svg>',
  AU: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#00008B"/><rect width="11" height="7" fill="#012169"/><path d="M0 0L11 7M11 0L0 7" stroke="#fff" stroke-width="1.4"/><path d="M5.5 0V7M0 3.5H11" stroke="#C8102E" stroke-width="1.4"/><g fill="#fff"><circle cx="17" cy="4.5" r="1"/><circle cx="20" cy="7.5" r="0.9"/><circle cx="17.5" cy="11.5" r="1.1"/><circle cx="6" cy="11.5" r="1.4"/></g></svg>',
  CN: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#DE2910"/><circle cx="5.2" cy="4.6" r="1.8" fill="#FFDE00"/><g fill="#FFDE00"><circle cx="9.2" cy="2.4" r="0.6"/><circle cx="10.5" cy="4.2" r="0.6"/><circle cx="10.3" cy="6.4" r="0.6"/><circle cx="8.9" cy="7.8" r="0.6"/></g></svg>',
  RU: '<svg viewBox="0 0 24 16"><rect width="24" height="5.3" fill="#fff"/><rect y="5.3" width="24" height="5.4" fill="#0039A6"/><rect y="10.7" width="24" height="5.3" fill="#D52B1E"/></svg>',
  IN: '<svg viewBox="0 0 24 16"><rect width="24" height="5.3" fill="#FF9933"/><rect y="5.3" width="24" height="5.4" fill="#fff"/><rect y="10.7" width="24" height="5.3" fill="#138808"/><circle cx="12" cy="8" r="1.8" fill="none" stroke="#000080" stroke-width="0.7"/></svg>',
  VN: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#DA251D"/><polygon points="12,3.8 13.2,7.3 16.9,7.3 13.9,9.5 15,13 12,10.8 9,13 10.1,9.5 7.1,7.3 10.8,7.3" fill="#FFFF00"/></svg>',
  CH: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#D52B1E"/><rect x="10.2" y="3.5" width="3.6" height="9" fill="#fff"/><rect x="7.5" y="6.2" width="9" height="3.6" fill="#fff"/></svg>',
  TR: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#E30A17"/><circle cx="9.5" cy="8" r="3.6" fill="#fff"/><circle cx="10.7" cy="8" r="2.9" fill="#E30A17"/><circle cx="14.2" cy="8" r="1.1" fill="#fff"/></svg>',
  BR: '<svg viewBox="0 0 24 16"><rect width="24" height="16" fill="#009C3B"/><polygon points="12,2 21,8 12,14 3,8" fill="#FFDF00"/><circle cx="12" cy="8" r="3.2" fill="#002776"/></svg>'
};

const CC_PATTERNS = [
  ['HK', /香港|hong\s*kong|\bHK\b|🇭🇰/i],
  ['TW', /台湾|台灣|taiwan|\bTW\b|🇹🇼/i],
  ['JP', /日本|东京|大阪|tokyo|osaka|japan|\bJP\b|🇯🇵/i],
  ['SG', /新加坡|狮城|singapore|\bSG\b|🇸🇬/i],
  ['US', /美国|洛杉矶|硅谷|西雅图|圣何塞|united\s*states|america|\bUS\b|🇺🇸/i],
  ['GB', /英国|伦敦|united\s*kingdom|london|\bUK\b|\bGB\b|🇬🇧/i],
  ['KR', /韩国|首尔|korea|seoul|\bKR\b|🇰🇷/i],
  ['DE', /德国|法兰克福|germany|frankfurt|\bDE\b|🇩🇪/i],
  ['FR', /法国|巴黎|france|paris|\bFR\b|🇫🇷/i],
  ['NL', /荷兰|阿姆斯特丹|netherlands|\bNL\b|🇳🇱/i],
  ['CA', /加拿大|多伦多|温哥华|canada|\bCA\b|🇨🇦/i],
  ['AU', /澳洲|澳大利亚|悉尼|australia|\bAU\b|🇦🇺/i],
  ['RU', /俄罗斯|莫斯科|russia|\bRU\b|🇷🇺/i],
  ['IN', /印度|孟买|india|\bIN\b|🇮🇳/i],
  ['VN', /越南|vietnam|\bVN\b|🇻🇳/i],
  ['CH', /瑞士|switzerland|\bCH\b|🇨🇭/i],
  ['TR', /土耳其|turkey|\bTR\b|🇹🇷/i],
  ['BR', /巴西|brazil|\bBR\b|🇧🇷/i],
  ['CN', /中国|回国|china|\bCN\b|🇨🇳/i]
];

export function inferCountryCode(name = '') {
  const s = String(name);
  for (const [cc, rx] of CC_PATTERNS) {
    if (rx.test(s)) return cc;
  }
  return 'GL';
}

export function renderFlagSvg(cc) {
  const code = String(cc || 'GL').toUpperCase();
  const svg = FLAG_SVGS[code];
  if (svg) return `<span class="flag" title="${escapeHtml(code)}">${svg}</span>`;
  return `<span class="flag" title="${escapeHtml(code)}">${escapeHtml(code.slice(0, 2))}</span>`;
}

// ============ Shared Live Traffic Waveform SVG ============
export function renderWaveSvg(dlArr = [], ulArr = [], scaled = false) {
  const w = 480;
  const h = 88;
  const dl = dlArr.length >= 2 ? dlArr : [0, 0, 0, 0, 0, 0];
  const ul = ulArr.length >= 2 ? ulArr : dl.map(() => 0);
  const maxRate = Math.max(...dl);
  const tick = maxRate >= 80 ? 10 : maxRate >= 20 ? 5 : 1;
  const step = Math.max(1, Math.ceil(maxRate / (4 * tick))) * tick;
  const peak = scaled ? step * 4 : Math.max(10, ...dl, ...ul) * 1.15;

  const curve = (arr) => {
    const pts = arr.map((v, i) => [
      (i / (arr.length - 1)) * w,
      h - (Math.max(0, Number(v) || 0) / peak) * (h - 14) - 6
    ]);
    let d = `M${pts[0][0].toFixed(1)},${pts[0][1].toFixed(1)}`;
    for (let i = 0; i < pts.length - 1; i++) {
      const p0 = pts[Math.max(0, i - 1)];
      const p1 = pts[i];
      const p2 = pts[i + 1];
      const p3 = pts[Math.min(pts.length - 1, i + 2)];
      const cp1x = p1[0] + (p2[0] - p0[0]) / 6;
      const cp1y = Math.min(h - 2, Math.max(2, p1[1] + (p2[1] - p0[1]) / 6));
      const cp2x = p2[0] - (p3[0] - p1[0]) / 6;
      const cp2y = Math.min(h - 2, Math.max(2, p2[1] - (p3[1] - p1[1]) / 6));
      d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2[0].toFixed(1)},${p2[1].toFixed(1)}`;
    }
    return d;
  };

  if (scaled) {
    const ticks = [4, 3, 2, 1, 0].map(n => `<span>${n * step}</span>`).join('');
    const y = h - dl.at(-1) / peak * (h - 14) - 6;
    return `<div class="chart-axis num">${ticks}</div>
      <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="下载速率趋势，单位 Mbps">
        <path d="M0 8H480M0 26.5H480M0 45H480M0 63.5H480M0 82H480" stroke="var(--line-strong)" vector-effect="non-scaling-stroke"/>
        <path d="${curve(dl)}" fill="none" stroke="var(--brand)" stroke-width="2.4" vector-effect="non-scaling-stroke"/>
        <ellipse cx="480" cy="${y}" rx="6.2" ry="3.6" fill="var(--brand)" stroke="var(--surface)" vector-effect="non-scaling-stroke"/>
      </svg>`;
  }

  return `
    <svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">
      <path d="M0 16H480M0 38H480M0 60H480M0 82H480" stroke="var(--line)" stroke-dasharray="4 4"/>
      <path d="${curve(dl)}" fill="none" stroke="var(--brand)" stroke-width="2" vector-effect="non-scaling-stroke"/>
      <path d="${curve(ul)}" fill="none" stroke="var(--blue)" stroke-width="1.5" stroke-dasharray="4 3" vector-effect="non-scaling-stroke"/>
    </svg>`;
}

// ============ Pure-JS Scannable QR Code SVG Generator (Byte Mode, EC Level L) ============
const QR_VERSIONS = [
  // [version, size, dataCodewords, ecCodewords, alignPos[]]
  [1, 21, 19, 7, []],
  [2, 25, 34, 10, [6, 18]],
  [3, 29, 55, 15, [6, 22]],
  [4, 33, 80, 20, [6, 26]],
  [5, 37, 108, 26, [6, 30]],
  [6, 41, 136, 18, [6, 34]] // v6 has 2 blocks of (68,18)
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsRemainder(data, ecLen) {
  let poly = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(poly.length + 1).fill(0);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) {
      rem[j] ^= gfMul(poly[j + 1], factor);
    }
  }
  return rem;
}

function buildQrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const verDef = QR_VERSIONS.find(v => bytes.length + 3 <= v[2]) || QR_VERSIONS[QR_VERSIONS.length - 1];
  const [ver, size, totalData, ecPerBlock, align] = verDef;
  const maxBytes = totalData - 2;
  const payload = bytes.slice(0, maxBytes);

  // Bit stream: 0100 (byte mode) + 8-bit length + bytes + terminator + pad
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(payload.length, 8);
  for (const b of payload) pushBits(b, 8);
  for (let i = 0; i < 4 && bits.length < totalData * 8; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);
  const data = new Uint8Array(totalData);
  for (let i = 0; i < bits.length / 8; i++) {
    let byte = 0;
    for (let j = 0; j < 8; j++) byte = (byte << 1) | bits[i * 8 + j];
    data[i] = byte;
  }
  let padIdx = 0;
  for (let i = bits.length / 8; i < totalData; i++) {
    data[i] = (padIdx++ % 2 === 0) ? 0xec : 0x11;
  }

  // Error correction blocks (v1-5: 1 block, v6: 2 blocks)
  const blocks = ver === 6 ? 2 : 1;
  const blkLen = totalData / blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < blocks; b++) {
    const slice = data.slice(b * blkLen, (b + 1) * blkLen);
    dataBlocks.push(slice);
    ecBlocks.push(rsRemainder(slice, ecPerBlock));
  }
  const codewords = [];
  for (let i = 0; i < blkLen; i++) for (let b = 0; b < blocks; b++) codewords.push(dataBlocks[b][i]);
  for (let i = 0; i < ecPerBlock; i++) for (let b = 0; b < blocks; b++) codewords.push(ecBlocks[b][i]);

  // Matrix init (-1 = empty, 0 = white, 1 = black)
  const mat = Array.from({ length: size }, () => new Int8Array(size).fill(-1));
  const reserved = Array.from({ length: size }, () => new Uint8Array(size));
  const setMod = (r, c, v, res = true) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      mat[r][c] = v ? 1 : 0;
      if (res) reserved[r][c] = 1;
    }
  };

  // Finder patterns + separators
  const drawFinder = (tr, tc) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const on = inside && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setMod(tr + r, tc + c, on);
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setMod(6, i, i % 2 === 0);
    setMod(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  for (const ar of align) {
    for (const ac of align) {
      if ((ar === 6 && ac === 6) || (ar === 6 && ac === size - 7) || (ar === size - 7 && ac === 6)) continue;
      for (let r = -2; r <= 2; r++) {
        for (let c = -2; c <= 2; c++) {
          const on = Math.max(Math.abs(r), Math.abs(c)) !== 1;
          setMod(ar + r, ac + c, on);
        }
      }
    }
  }

  // Dark module & reserve format info
  setMod(size - 8, 8, 1);
  for (let i = 0; i < 9; i++) {
    if (i !== 6) {
      reserved[8][i] = 1;
      reserved[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i++) {
    reserved[8][size - 1 - i] = 1;
    reserved[size - 1 - i][8] = 1;
  }

  // Place data bits (mask 0: (r + c) % 2 === 0)
  let bitIdx = 0;
  let up = true;
  for (let col = size - 1; col > 0; col -= 2) {
    if (col === 6) col--;
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i;
      for (let dc = 0; dc < 2; dc++) {
        const c = col - dc;
        if (reserved[r][c]) continue;
        const cw = codewords[bitIdx >> 3] || 0;
        const bit = (cw >> (7 - (bitIdx & 7))) & 1;
        bitIdx++;
        mat[r][c] = bit ^ (((r + c) % 2 === 0) ? 1 : 0);
      }
    }
    up = !up;
  }

  // Format info for EC Level L (01) + Mask 0 (000) -> 15-bit BCH + XOR 0x5412 = 0x77c4
  const fmt = 0x77c4;
  const fbit = i => (fmt >> (14 - i)) & 1;
  const coords1 = [[8,0],[8,1],[8,2],[8,3],[8,4],[8,5],[8,7],[8,8],[7,8],[5,8],[4,8],[3,8],[2,8],[1,8],[0,8]];
  const coords2 = [[size-1,8],[size-2,8],[size-3,8],[size-4,8],[size-5,8],[size-6,8],[size-7,8],[8,size-8],[8,size-7],[8,size-6],[8,size-5],[8,size-4],[8,size-3],[8,size-2],[8,size-1]];
  for (let i = 0; i < 15; i++) {
    const v = fbit(i);
    mat[coords1[i][0]][coords1[i][1]] = v;
    mat[coords2[i][0]][coords2[i][1]] = v;
  }

  return mat;
}

export function renderQrSvg(text, size = 152) {
  const mat = buildQrMatrix(text);
  const n = mat.length;
  const q = 2; // quiet zone
  const total = n + q * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (mat[r][c] === 1) {
        d += `M${c + q},${r + q}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${size}" height="${size}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="#ffffff"/><path d="${d}" fill="#0f172a"/></svg>`;
}

// ============ Toasts, Event Banners & Notifications ============
let toastTimer = null;
export function toast(text, type = 'info') {
  const host = document.getElementById('toast-host');
  if (!host) return;
  host.innerHTML = '';
  const el = document.createElement('div');
  el.className = `toast-pill ${type}`;
  el.innerHTML = `<span class="toast-dot"></span><span>${escapeHtml(text)}</span>`;
  host.appendChild(el);
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.style.opacity = '0';
    el.style.transition = 'opacity 0.2s';
    setTimeout(() => el.remove(), 220);
  }, 2800);
}

export function eventBanner({ title, message, otp = '', actionLabel = '', onAction = null } = {}) {
  const host = document.getElementById('banner-host');
  if (!host) return;
  const el = document.createElement('div');
  el.className = 'event-banner';
  el.innerHTML = `
    <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;font-weight:700;margin-bottom:5px">
      <span style="display:flex;align-items:center;gap:7px"><span class="toast-dot"></span>${escapeHtml(title)}</span>
      <span style="font-size:11px;color:var(--subtle);cursor:pointer" data-close>关闭</span>
    </div>
    <div style="font-size:12px;color:var(--muted);line-height:1.5;margin-bottom:${otp || onAction ? '9px' : '0'}">${escapeHtml(message)}</div>
    ${otp ? `<div style="display:flex;justify-content:space-between;align-items:center"><span class="otp-code">${escapeHtml(otp)}</span><button class="btn primary sm" data-copy-otp>一键复制</button></div>` : ''}
    ${!otp && onAction ? `<div style="display:flex;justify-content:flex-end"><button class="btn primary sm" data-action>${escapeHtml(actionLabel || '查看')}</button></div>` : ''}
  `;
  el.querySelector('[data-close]')?.addEventListener('click', () => el.remove());
  el.querySelector('[data-copy-otp]')?.addEventListener('click', () => {
    copyText(otp, '验证码');
    el.remove();
  });
  el.querySelector('[data-action]')?.addEventListener('click', () => {
    onAction();
    el.remove();
  });
  host.prepend(el);
  setTimeout(() => { if (el.parentNode) el.remove(); }, 6500);
}

export function addNotification({ title, message, type = 'green', page = 'overview' }) {
  const now = new Date();
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  state.notifs.unshift({ time, title, message, type, page });
  if (state.notifs.length > 30) state.notifs.pop();
  const dot = document.getElementById('bell-dot');
  if (dot) dot.style.display = '';
  renderNotifs();
}

function renderNotifs() {
  const host = document.getElementById('notif-list');
  if (!host) return;
  if (!state.notifs.length) {
    host.innerHTML = '<div class="empty-state">暂无未读通知</div>';
    return;
  }
  host.innerHTML = state.notifs.map((n, idx) => `
    <div class="card" style="padding:12px 14px;cursor:pointer" data-notif-idx="${idx}">
      <div style="display:flex;justify-content:space-between;margin-bottom:4px;gap:8px">
        <span class="pill ${escapeHtml(n.type)}" style="font-size:11px;padding:1px 8px">${escapeHtml(n.title)}</span>
        <span style="font-size:11px;color:var(--subtle)">${escapeHtml(n.time)}</span>
      </div>
      <div style="font-size:12.5px;color:var(--muted)">${escapeHtml(n.message)}</div>
    </div>`).join('');
  host.querySelectorAll('[data-notif-idx]').forEach(el => {
    el.addEventListener('click', () => {
      const n = state.notifs[Number(el.dataset.notifIdx)];
      document.getElementById('notif-overlay')?.classList.remove('open');
      if (n?.page) navigate(n.page);
    });
  });
}

export function setSmsUnread(count) {
  const n = Math.max(0, Number(count) || 0);
  state.smsUnread = n;
  const badge = document.getElementById('nav-sms-badge');
  if (!badge) return;
  if (n > 0) {
    badge.textContent = String(n);
    badge.style.display = '';
  } else {
    badge.style.display = 'none';
  }
}

// ============ Modals: Confirm & Wi-Fi QR ============
export function confirmModal(optsOrTitle, legacyMsg, legacyOnOk) {
  const opts = typeof optsOrTitle === 'string'
    ? { title: optsOrTitle, message: legacyMsg || '', onOk: legacyOnOk }
    : (optsOrTitle || {});

  return new Promise(resolve => {
    const modal = document.getElementById('confirm-modal');
    const titleEl = document.getElementById('cf-title');
    const msgEl = document.getElementById('cf-msg');
    const okBtn = document.getElementById('cf-ok');
    const cancelBtn = document.getElementById('cf-cancel');

    titleEl.textContent = opts.title || '确认操作';
    msgEl.textContent = opts.message || '';
    okBtn.textContent = opts.confirmText || '确认执行';
    okBtn.className = opts.danger ? 'btn danger' : 'btn primary';
    modal.classList.add('open');

    const cleanup = (val) => {
      modal.classList.remove('open');
      okBtn.onclick = null;
      cancelBtn.onclick = null;
      if (val && typeof opts.onOk === 'function') opts.onOk();
      resolve(val);
    };
    okBtn.onclick = () => cleanup(true);
    cancelBtn.onclick = () => cleanup(false);
  });
}

let qrModalPayload = '';
let qrModalTimer = null;
let qrModalLeft = 0;

function hideQrModalCode() {
  if (qrModalTimer) { clearInterval(qrModalTimer); qrModalTimer = null; }
  qrModalLeft = 0;
  const host = document.getElementById('qr-svg-host');
  const btn = document.getElementById('qr-modal-toggle');
  const timerEl = document.getElementById('qr-modal-timer');
  if (host) {
    host.innerHTML = `<div class="qr-shield">
      <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
      <span>默认已隐藏</span>
    </div>`;
  }
  if (btn) btn.textContent = '显示二维码（60 秒）';
  if (timerEl) { timerEl.style.display = 'none'; timerEl.textContent = ''; }
}

function revealQrModalCode() {
  if (!qrModalPayload) return;
  if (qrModalTimer) { clearInterval(qrModalTimer); qrModalTimer = null; }
  const host = document.getElementById('qr-svg-host');
  const btn = document.getElementById('qr-modal-toggle');
  const timerEl = document.getElementById('qr-modal-timer');
  if (host) host.innerHTML = renderQrSvg(qrModalPayload, 156);
  qrModalLeft = 60;
  if (btn) btn.textContent = '立即隐藏';
  if (timerEl) {
    timerEl.style.display = '';
    timerEl.textContent = `${qrModalLeft}s 后自动隐藏`;
  }
  qrModalTimer = setInterval(() => {
    qrModalLeft--;
    if (qrModalLeft <= 0) {
      hideQrModalCode();
      return;
    }
    if (timerEl) timerEl.textContent = `${qrModalLeft}s 后自动隐藏`;
  }, 1000);
}

export function openQrModal({ ssid = 'Melon_Air_5G', password = '', hidden = false, auth = 'WPA' } = {}) {
  const esc = s => String(s || '').replace(/([\\;,:"])/g, '\\$1');
  const encType = password ? (auth || 'WPA') : 'nopass';
  qrModalPayload = `WIFI:T:${encType};S:${esc(ssid)};P:${esc(password)};H:${hidden ? 'true' : 'false'};;`;
  const caption = `${ssid} · ${password ? 'WPA2-PSK' : '开放网络'}${hidden ? ' · 已隐藏 SSID' : ''}`;
  const ssidEl = document.getElementById('qr-ssid');
  const noteEl = document.getElementById('qr-modal-note');
  if (ssidEl) ssidEl.textContent = caption;
  if (noteEl) {
    noteEl.textContent = state.cache?.portal?.enabled
      ? '已开启扫码准入审批：访客扫码连入后仍需审批并可设有效期。'
      : '二维码含 Wi-Fi 明文密码，展示 60 秒后自动隐藏；建议配合「扫码准入审批」防截图扩散。';
  }
  hideQrModalCode();
  document.getElementById('qr-modal')?.classList.add('open');
}

// ============ Event Logging ============
export function logEvent(type, msg) {
  ubus.call('melonair', 'event_log', { type: String(type || 'ui'), msg: String(msg || '') }, { suppressAuthPrompt: true }).catch(() => {});
}

// ============ Contextual HelpTip Dictionary & Popover ============
const HELP_TIPS = {
  cellular_rat: {
    title: '网络制式 (RAT)',
    desc: '决定基带优先驻留 5G 独立组网 (SA)、非独立组网 (NSA) 还是仅 4G LTE。SA 延迟最低且省电；若当地 5G 覆盖弱反复掉线，可切到 4G 稳定连接。',
    rec: '日常推荐：5G SA（或自动）',
    aiPrompt: '请结合我当前的 5G 信号指标（RSRP/SINR/制式）帮我判断是否应该保持当前网络制式，还是切换到 5G SA / 仅 4G？'
  },
  cellular_bands: {
    title: '蜂窝频段锁定 (Band Lock)',
    desc: '不同频段决定网速与穿墙能力：n78/n41 频宽大、速度最快；n28 (700MHz) 穿墙最强、远郊覆盖广但带宽较低。锁定后开机自动重放。',
    rec: '日常推荐：保持自动全频段，仅在基站乱切掉速时锁定 n78/n41',
    aiPrompt: '请结合当前驻留频段和信号质量，推荐最适合我的频段锁定策略（或是否保持自动全频段）。'
  },
  cellular_apn: {
    title: '接入点名称 (APN)',
    desc: '运营商移动数据通道标识，如联通 3gnet、电信 ctnet、移动 cmnet。一般自动识别即可，物联网卡或专网卡需按卡商要求填写。',
    rec: '日常推荐：保持运营商默认自动 APN',
    aiPrompt: '请检查我当前的 WAN 和 APN 状态，是否存在配置异常或优化空间？'
  },
  cellular_ttl: {
    title: '出站 TTL 固定伪装',
    desc: '路由器转发热点设备流量时默认会将 IP 包的 TTL 减 1，部分运营商借此识别热点共享并限速。固定出站 TTL 为 64 可让所有终端流量看起来如同手机本机发出。',
    rec: '日常推荐：开启并设为 64',
    aiPrompt: '请结合我当前的 TTL 设置与网络环境，说明是否需要开启 TTL 64 伪装？'
  },
  cellular_cell: {
    title: '邻区基站与射频指标 (RSRP / SINR)',
    desc: 'RSRP 为信号强度（-70 ~ -85 dBm 极佳，低于 -105 dBm 较弱）；SINR 为信噪比（>15 dB 极佳，<0 dB 干扰严重）。仅在主小区严重拥堵时才建议锁定邻区 PCI。',
    rec: '日常推荐：自动切换基站，勿随意锁小区',
    aiPrompt: '请帮我解读当前的主服务小区与邻区基站信号（RSRP/SINR），判断是否存在同频干扰或弱覆盖？'
  },
  wifi_channel: {
    title: '无线信道 (Channel)',
    desc: '周边路由器共用相同信道会产生同频干扰导致卡顿。2.4 GHz 仅有 1/6/11 互不重叠；5 GHz 推荐使用 36-48 或 149-161（无 DFS 雷达退避，连接最稳）。',
    rec: '建议优先自动选择。已稳定联网可保留当前信道。扫描会按地区、频宽和邻近热点给出建议，保存后才生效。',
    aiPrompt: '请结合当前 Wi-Fi 配置和周边干扰情况，推荐最佳的无线信道。'
  },
  wifi_band: {
    title: 'Wi-Fi 工作频段 (5GHz / 2.4GHz)',
    desc: 'ZTE F50 为单频射频硬件，5GHz 与 2.4GHz 二选一。5GHz 速率高、干扰少，适合随身近距离高速上网；2.4GHz 穿墙更远，兼容老旧 IoT 设备。',
    rec: '日常推荐：5 GHz (80 MHz)',
    aiPrompt: '请根据我的在线设备和当前场景，推荐 5GHz 还是 2.4GHz 频段更合适？'
  },
  wifi_hidden: {
    title: '隐藏无线网络 (Hidden SSID)',
    desc: '开启后路由器不再广播热点名称，附近设备扫描 Wi-Fi 列表看不到它，需要手动输入 SSID 与密码连接。适合低调隐私使用。',
    rec: '日常推荐：关闭（开启需手动输入名称，略微增加连接步骤）',
    aiPrompt: '开启隐藏 SSID 对安全性和连接体验有什么利弊？结合我的热点配置给个建议。'
  },
  wifi_portal: {
    title: '扫码审批准入 (Captive Portal)',
    desc: '开启后，未授权的新 Wi-Fi 访客连入时会被自动引导至申请页填写昵称，管理员收到提醒后可一站式配置限速、是否走代理与有效期再放行。USB 接口与当前管理员设备永久豁免，绝不会被锁在门外。',
    rec: '日常推荐：需要临时共享热点给他人时开启',
    aiPrompt: '请说明 Wi-Fi 扫码审批准入（Captive Portal）适合什么场景，以及如何搭配单设备限速使用？'
  },
  clash_mode: {
    title: 'Clash 代理分流模式',
    desc: '规则 (Rule) 按分流规则国内直连、海外走代理，省流量且兼顾速度；全局 (Global) 所有流量均走代理节点；直连 (Direct) 全部不走代理。',
    rec: '日常推荐：规则分流 (Rule)',
    aiPrompt: '请结合当前 Mihomo 代理状态与连接情况，推荐我使用哪种分流模式？'
  },
  clash_killswitch: {
    title: 'Kill Switch（防漏流开关）',
    desc: '开启后，一旦代理隧道异常断开，防火墙会立即阻断局域网设备的直连外网访问，防止真实 IP 泄露。普通日常使用开启后若代理挂了会导致断网。',
    rec: '日常推荐：普通用户关闭；对隐私防泄露有严格要求时开启',
    aiPrompt: '请结合我当前的代理稳定性，评估是否应该开启 Kill Switch？'
  },
  usb_proto: {
    title: 'USB 共享网卡协议 (NCM / RNDIS / ECM)',
    desc: '决定通过 Type-C 线直连电脑时的虚拟网卡驱动协议：macOS / Linux 首选 NCM（免驱高速）；Windows 老系统兼容性可选 RNDIS；极少数嵌入式主机用 ECM。',
    rec: '日常推荐：macOS 用 NCM，Windows 用 RNDIS/NCM',
    aiPrompt: '请结合当前 USB 链路协商速率，推荐最适合我电脑的 USB 网卡协议。'
  },
  sys_cpu: {
    title: 'CPU 温控性能档位',
    desc: '仅调整处理器最高频率上限，不改动电压确保硬件安全。「省电」低温长续航适合纯 5G 共享；「均衡」兼顾 Clash 加密吞吐与发热；「性能」满血跑测速与高并发代理。',
    rec: '日常推荐：均衡（机身温度 >55°C 时建议切省电）',
    aiPrompt: '请结合我当前的 CPU 温度和负载快照，推荐最合适的 CPU 温控档位。'
  },
  sys_bbr: {
    title: 'TCP 拥塞控制算法 (BBR / CUBIC)',
    desc: '5G 移动网络存在信号波动与轻微丢包，传统 CUBIC 算法遇丢包会骤降速度；Google BBR 基于带宽与 RTT 建模，能大幅提升弱网与跨境代理吞吐。',
    rec: '日常推荐：开启 BBR',
    aiPrompt: '请结合我当前的 TCP 算法和网络状态，说明开启 BBR 会带来什么改善？'
  }
};

export function helpTip(key) {
  return `<button type="button" class="help-tip-btn" data-help-key="${escapeHtml(key)}" aria-label="参数说明">?</button>`;
}

export function bindHelpTips(_root) {
  // Handled via global document click delegation; kept for explicit caller ergonomics
}

let activeHelpKey = null;

function closeHelpPopover() {
  const pop = document.getElementById('help-popover');
  if (!pop) return;
  pop.classList.remove('open');
  pop.setAttribute('aria-hidden', 'true');
  activeHelpKey = null;
}

function openHelpPopover(key, anchorEl) {
  const tip = HELP_TIPS[key];
  const pop = document.getElementById('help-popover');
  if (!tip || !pop) return;

  if (activeHelpKey === key && pop.classList.contains('open')) {
    closeHelpPopover();
    return;
  }
  activeHelpKey = key;

  document.getElementById('help-pop-title').textContent = tip.title;
  document.getElementById('help-pop-desc').textContent = tip.desc;
  document.getElementById('help-pop-rec').textContent = tip.rec;

  const aiBtn = document.getElementById('help-pop-ai');
  aiBtn.onclick = () => {
    closeHelpPopover();
    openAiDrawer({ title: `✦ AI 参数推荐 · ${tip.title}`, prompt: tip.aiPrompt });
  };

  pop.classList.add('open');
  pop.setAttribute('aria-hidden', 'false');

  // Position near anchor button, clamped to viewport
  const rect = anchorEl.getBoundingClientRect();
  const pw = pop.offsetWidth || 300;
  const ph = pop.offsetHeight || 190;
  let left = rect.left - pw / 2 + rect.width / 2;
  left = Math.max(12, Math.min(window.innerWidth - pw - 12, left));
  let top = rect.bottom + 8;
  if (top + ph > window.innerHeight - 12) {
    top = Math.max(12, rect.top - ph - 8);
  }
  pop.style.left = `${Math.round(left)}px`;
  pop.style.top = `${Math.round(top)}px`;
}

// ============ Built-in SpeedTest Modal ============
let stMode = 'direct';
let stPollTimer = null;
let stLastResult = null;

const ST_PHASE_LABELS = {
  idle: { text: '待开始', pill: 'gray' },
  ping: { text: '测延迟中…', pill: 'amber' },
  download: { text: '下行测速中', pill: 'green' },
  upload: { text: '上行测速中', pill: 'blue' },
  proxy_ping: { text: '测代理延迟…', pill: 'amber' },
  proxy_download: { text: '代理下行中', pill: 'blue' },
  proxy_upload: { text: '代理上行中', pill: 'blue' },
  done: { text: '测速完成 ✓', pill: 'green' }
};

function formatStVal(v, unit) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return '--';
  return `${Number(v).toFixed(unit === 'ms' ? 1 : 2)} ${unit}`;
}

function renderStSparkline(samples = [], isUpload = false) {
  const host = document.getElementById('st-live-wave');
  if (!host) return;
  const w = 480, h = 52;
  const vals = Array.isArray(samples) && samples.length ? samples.map(Number) : [0, 0];
  const max = Math.max(10, ...vals) * 1.15;
  const step = vals.length > 1 ? w / (vals.length - 1) : w;
  const pts = vals.map((v, i) => `${(i * step).toFixed(1)},${(h - 4 - (Math.max(0, v) / max) * (h - 10)).toFixed(1)}`).join(' ');
  const color = isUpload ? 'var(--blue)' : 'var(--brand)';
  host.innerHTML = `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="width:100%;height:${h}px;display:block">
    <line x1="0" y1="${h - 4}" x2="${w}" y2="${h - 4}" stroke="var(--line)" stroke-width="1"/>
    <polyline fill="none" stroke="${color}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" points="${pts}"/>
  </svg>`;
}

function renderSpeedTestData(data) {
  if (!data) return;
  const running = Boolean(data.running);
  const src = running ? data : (data.last || data.result || data.latest || data);
  if (!running && (src.direct || src.proxy || src.dl_mbps !== undefined)) stLastResult = src;

  const direct = src.direct || (src.mode === 'direct' && src.dl_mbps !== undefined ? src : null);
  const proxy = src.proxy || (src.mode === 'proxy' && src.dl_mbps !== undefined ? src : null);
  const primary = direct || proxy || (src.ping_ms !== undefined || src.dl_mbps !== undefined ? src : null);

  // Live speedometer & phase pill
  const liveNumEl = document.getElementById('st-live-num');
  const phasePill = document.getElementById('st-phase-pill');
  const envTag = document.getElementById('st-env-tag');
  const phaseKey = running ? (data.phase || 'download') : (primary ? 'done' : 'idle');
  const ph = ST_PHASE_LABELS[phaseKey] || ST_PHASE_LABELS.idle;
  if (phasePill) {
    phasePill.textContent = ph.text;
    phasePill.className = `pill ${ph.pill}`;
  }
  const liveVal = running
    ? Number(data.live_mbps || 0)
    : Number(primary?.dl_mbps ?? 0);
  if (liveNumEl) liveNumEl.textContent = Number.isFinite(liveVal) ? liveVal.toFixed(1) : '0.0';
  if (envTag) {
    const parts = [];
    if (data.rf_tag || src.rf_tag) parts.push(data.rf_tag || src.rf_tag);
    if ((data.mode === 'proxy' || data.mode === 'both' || src.mode === 'proxy' || src.mode === 'both') && (data.proxy_node || src.proxy_node)) {
      parts.push(`节点: ${data.proxy_node || src.proxy_node}`);
    }
    envTag.textContent = parts.join(' · ') || '5G / Clash 状态就绪';
  }
  renderStSparkline(data.samples || (primary?.dl_mbps ? [0, primary.dl_mbps * 0.55, primary.dl_mbps * 0.9, primary.dl_mbps] : []), phaseKey.includes('upload'));

  const pingEl = document.getElementById('st-ping');
  const jitEl = document.getElementById('st-jitter');
  const dlEl = document.getElementById('st-dl');
  const ulEl = document.getElementById('st-ul');
  if (primary && (primary.ping_ms !== undefined || primary.dl_mbps !== undefined)) {
    if (pingEl) pingEl.textContent = formatStVal(primary.ping_ms, 'ms');
    if (jitEl) jitEl.textContent = formatStVal(primary.jitter_ms, 'ms');
    if (dlEl) dlEl.textContent = formatStVal(primary.dl_mbps, 'Mbps');
    if (ulEl) ulEl.textContent = formatStVal(primary.ul_mbps, 'Mbps');
  }

  const aiBtn = document.getElementById('st-ask-ai');
  if (aiBtn) aiBtn.style.display = (!running && stLastResult) ? '' : 'none';

  const cmpBox = document.getElementById('st-compare-box');
  if (cmpBox) {
    if (direct && proxy) {
      cmpBox.style.display = '';
      cmpBox.innerHTML = `
        <div class="grid-2" style="gap:10px">
          <div class="card" style="padding:10px 12px;background:var(--surface-soft)">
            <div style="font-size:11.5px;font-weight:700;margin-bottom:4px">5G 真直连 ${src.rf_tag ? `<span style="font-weight:400;color:var(--muted)">· ${escapeHtml(src.rf_tag)}</span>` : ''}</div>
            <div class="num" style="font-size:12px;color:var(--ink-2)">↓ <b>${escapeHtml(formatStVal(direct.dl_mbps, 'Mbps'))}</b> · ↑ ${escapeHtml(formatStVal(direct.ul_mbps, 'Mbps'))} · ${escapeHtml(formatStVal(direct.ping_ms, 'ms'))}</div>
          </div>
          <div class="card" style="padding:10px 12px;background:var(--brand-soft);border-color:var(--brand-border)">
            <div style="font-size:11.5px;font-weight:700;margin-bottom:4px">Clash 代理 ${src.proxy_node ? `<span style="font-weight:400;color:var(--muted)">· ${escapeHtml(src.proxy_node)}</span>` : ''}</div>
            <div class="num" style="font-size:12px;color:var(--ink-2)">↓ <b>${escapeHtml(formatStVal(proxy.dl_mbps, 'Mbps'))}</b> · ↑ ${escapeHtml(formatStVal(proxy.ul_mbps, 'Mbps'))} · ${escapeHtml(formatStVal(proxy.ping_ms, 'ms'))}</div>
          </div>
        </div>`;
    } else {
      cmpBox.style.display = 'none';
    }
  }

  const histHost = document.getElementById('st-history');
  const history = Array.isArray(data.history) ? data.history : [];
  if (histHost) {
    if (!history.length) {
      histHost.innerHTML = '<div style="font-size:12px;color:var(--subtle)">暂无测速记录</div>';
    } else {
      histHost.innerHTML = history.slice(0, 10).map(h => {
        const modeLbl = h.mode === 'proxy' ? 'Clash 代理' : h.mode === 'both' ? '双链路' : '5G 直连';
        const ts = h.time || (h.ts ? new Date(h.ts * 1000).toLocaleTimeString('zh-CN', { hour12: false }) : '');
        const m = h.direct || h.proxy || h;
        const extra = h.mode === 'both' && h.direct && h.proxy
          ? `直连 ${formatStVal(h.direct.dl_mbps, 'Mbps')} / 代理 ${formatStVal(h.proxy.dl_mbps, 'Mbps')}`
          : `↓ ${formatStVal(m.dl_mbps, 'Mbps')} · ↑ ${formatStVal(m.ul_mbps, 'Mbps')} · ${formatStVal(m.ping_ms, 'ms')}`;
        return `
          <div class="st-hist-row">
            <span><span class="pill ${h.mode === 'proxy' ? 'blue' : 'green'}" style="font-size:10.5px;padding:1px 7px;margin-right:6px">${modeLbl}</span>${escapeHtml(ts)}</span>
            <span><b>${escapeHtml(extra)}</b></span>
          </div>`;
      }).join('');
    }
  }
}

function stopSpeedTestPoll() {
  if (stPollTimer) { clearInterval(stPollTimer); stPollTimer = null; }
}

export async function openSpeedTestModal(initialMode = null) {
  const modal = document.getElementById('speedtest-modal');
  if (!modal) return;
  if (initialMode && ['direct', 'proxy', 'both'].includes(initialMode)) {
    stMode = initialMode;
    document.querySelectorAll('#st-mode-seg button').forEach(b => {
      b.classList.toggle('active', b.dataset.stMode === stMode);
    });
  }
  modal.classList.add('open');
  renderStSparkline([]);
  try {
    const res = await ubus.call('melonair', 'speedtest_status', {}, { suppressAuthPrompt: true });
    renderSpeedTestData(res);
  } catch {
    // ignore if backend not yet running
  }
}

async function runSpeedTest() {
  const btn = document.getElementById('st-run-btn');
  const statusEl = document.getElementById('st-status-bar');
  const srcSel = document.getElementById('st-source-sel');
  const customUrlEl = document.getElementById('st-custom-url');
  if (!btn || !statusEl) return;

  let url = '';
  if (srcSel?.value === 'custom') {
    url = (customUrlEl?.value || '').trim();
    if (!/^https:\/\/.+/.test(url)) {
      toast('请输入有效的 https:// 测速链接', 'warn');
      return;
    }
  } else if (srcSel && srcSel.value !== 'auto') {
    url = srcSel.value;
  }

  btn.disabled = true;
  btn.textContent = '测速中…';
  statusEl.textContent = `正在路由器本机实测（${stMode === 'both' ? '5G 真直连 + Clash 代理双链路' : stMode === 'proxy' ? 'Clash 代理出口' : '5G 真直连'}）…`;

  try {
    const payload = { mode: stMode };
    if (url) payload.url = url;
    const res = await ubus.call('melonair', 'speedtest_run', payload, { timeoutMs: 90000 });
    if (res && res.ok === 0) {
      statusEl.textContent = `测速失败：${res.error || '未知错误'}`;
      toast(res.error || '测速失败', 'error');
      btn.disabled = false;
      btn.textContent = '开始测速';
      return;
    }
    if (res && res.running) {
      renderSpeedTestData(res);
      stopSpeedTestPoll();
      stPollTimer = setInterval(async () => {
        try {
          const st = await ubus.call('melonair', 'speedtest_status', {}, { suppressAuthPrompt: true });
          renderSpeedTestData(st);
          if (!st.running) {
            stopSpeedTestPoll();
            statusEl.textContent = '测速完成 ✓';
            logEvent('speedtest', `mode=${stMode}`);
            btn.disabled = false;
            btn.textContent = '开始测速';
          }
        } catch {
          stopSpeedTestPoll();
          btn.disabled = false;
          btn.textContent = '开始测速';
        }
      }, 450);
    } else {
      renderSpeedTestData(res);
      statusEl.textContent = '测速完成 ✓';
      logEvent('speedtest', `mode=${stMode}`);
      btn.disabled = false;
      btn.textContent = '开始测速';
    }
  } catch (err) {
    statusEl.textContent = `测速请求失败：${err.message}`;
    toast(`测速失败：${err.message}`, 'error');
    btn.disabled = false;
    btn.textContent = '开始测速';
  }
}

// ============ AI Slide-Over Drawer (Snapshot + Controlled Write Allowlist) ============
let aiHistory = [];
let aiContextText = '';

function actionValue(value, name) {
  if (value == null || String(value).trim() === '') throw new Error('缺少' + name);
  return String(value).trim();
}

async function changeWifi(values) {
  const current = await readHotspot();
  const radio = wifiAction(current, values);
  if (!await applyWireless({ [current.device]: radio })) return '热点配置没有变化';
  delete state.cache.hotspot;
  return '无线配置已回读并确认';
}

async function changeRat(params) {
  const val = lockMode(params.val ?? params.mode);
  if (!val) throw new Error('无效的网络制式');
  await submitLocks([{ kind: 'mode', val }]);
  return '基带已完成网络制式变更 (' + val + ')';
}

const AI_SAFE_ACTIONS = {
  clash_mode: async (p) => {
    const mode = actionValue(p.mode, 'Clash 模式').toLowerCase();
    if (!['rule', 'global', 'direct'].includes(mode)) throw new Error('无效的 Clash 模式');
    await ubus.call('melonair', 'mihomo_api', { method: 'PATCH', path: '/configs', body: JSON.stringify({ mode }) });
    return `已切换 Clash 模式为 ${mode}`;
  },
  clash_node: async (p) => {
    const group = actionValue(p.group, '策略组');
    const name = String(p?.name || '');
    if (!name) throw new Error('缺少节点名称');
    await ubus.call('melonair', 'mihomo_api', { method: 'PUT', path: `/proxies/${encodeURIComponent(group)}`, body: JSON.stringify({ name }) });
    return `已切换策略组 ${group} 至 ${name}`;
  },
  speedtest: async (p) => {
    openSpeedTestModal(p?.mode || 'direct');
    return '已打开一键测网速窗口';
  },
  speedtest_run: async (p) => {
    openSpeedTestModal(p?.mode || 'direct');
    return '已打开一键测网速窗口';
  },
  wifi_channel: p => changeWifi({ channel: actionValue(p.channel, '无线信道') }),
  wifi_band: p => changeWifi({ band: actionValue(p.band, '无线频段'),
    ...(p.channel != null && { channel: actionValue(p.channel, '无线信道') }) }),
  cellular_rat: changeRat,
  cellular_mode: changeRat,
  cellular_bands: async p => {
    const bands = actionValue(p.val ?? p.bands, '锁定频段').split(/[ ,]+/);
    if (!bands.every(b => /^[nB]\d{1,3}$/i.test(b))) throw new Error('无效的锁定频段');
    if (!await submitRequestedBands(bands)) return '频段没有变化';
    return '基带已完成指定频段变更，未指定的制式保持不变';
  },
  cellular_reset: async () => {
    await submitLocks([{ kind: 'reset', val: 'auto' }]);
    return '已提交恢复自动全频段请求';
  },
  client_limit: async p => {
    const limit = actionValue(p.limit_mbps, '限速值');
    if (!/^\d+$/.test(limit)) throw new Error('无效的限速值');
    await ubus.call('melonair', 'client_limit_set', {
      ip: actionValue(p.ip, '设备 IP'), mac: actionValue(p.mac, '设备 MAC'), limit_mbps: Number(limit)
    });
    return `已更新终端限速 (${limit} Mbps)`;
  },
  client_bypass: async p => {
    if (![true, false, 0, 1, '0', '1'].includes(p.bypass)) throw new Error('缺少有效的分流状态');
    const byp = Number(p.bypass);
    await ubus.call('melonair', 'client_bypass_set', { ip: actionValue(p.ip, '设备 IP'), bypass: byp });
    return byp === 0 ? '已为该设备开启 Clash 代理' : '已为该设备关闭 Clash（改回 5G 直连）';
  },
  clash_rule_add: async (p) => {
    const rule = `${p?.type || 'DOMAIN-SUFFIX'},${actionValue(p.payload, '规则内容')},${p?.proxy || 'PROXY'}`;
    logEvent('clash_rule', rule);
    return `已记录建议规则 ${rule}`;
  },
  cpu_profile: async (p) => {
    const profile = actionValue(p.profile, 'CPU 档位');
    if (!['saving', 'balanced', 'performance'].includes(profile)) throw new Error('无效的 CPU 档位');
    await ubus.call('mu300dash', 'cpu_set', { profile });
    return `已切换 CPU 温控档位为 ${profile}`;
  },
  led_setting: async (p) => {
    await ubus.call('mu300dash', 'led_set', { key: actionValue(p.key, '指示灯设置项'), value: actionValue(p.value, '指示灯设置值') });
    return '已更新指示灯设置';
  },
  led_timeout: async (p) => {
    await ubus.call('mu300dash', 'led_set', { key: 'timeout', value: actionValue(p.value, '指示灯设置值') });
    return '已更新指示灯熄灭超时设置';
  },
  tcp_bbr: async (p) => {
    const value = actionValue(p.value, 'TCP 算法');
    if (!['bbr', 'cubic', 'default'].includes(value)) throw new Error('无效的 TCP 算法');
    await ubus.call('mu300dash', 'tcp_set', { value });
    return `已切换 TCP 拥塞控制为 ${value.toUpperCase()}`;
  }
};

function buildTelemetrySummary() {
  const info = state.sysinfo || {};
  const sig = state.sig || {};
  const parts = [];
  if (info.model) parts.push(`Model: ${info.model}`);
  if (sig.sig_src) parts.push(`RAT: ${sig.sig_src.toUpperCase()}`);
  if (sig.sig?.band) parts.push(`Band: ${sig.sig.band}`);
  if (sig.sig?.rsrp !== undefined) parts.push(`RSRP: ${sig.sig.rsrp} dBm`);
  if (sig.sig?.sinr !== undefined) parts.push(`SINR: ${sig.sig.sinr} dB`);
  const tempVal = info.temps?.hottest ?? info.temps?.soc ?? info.temps?.cpu ?? info.temps?.board;
  if (tempVal != null) parts.push(`Temp: ${Number(tempVal).toFixed(1)}°C`);
  if (info.wan?.ip4) parts.push(`WAN IPv4: ${info.wan.ip4}`);
  if (info.vpn?.engine) parts.push(`VPN: ${info.vpn.engine} (${info.vpn.up ? 'up' : 'down'})`);
  if (info.usblink?.mbps) parts.push(`USB: ${info.usblink.mbps} Mbps`);
  return parts.join(', ') || 'No live telemetry yet';
}

async function fetchDiagSnapshotText(fallback) {
  try {
    const snap = await ubus.call('melonair', 'diag_snapshot', {}, { suppressAuthPrompt: true, timeoutMs: 8000 });
    if (snap && snap.ok !== 0) {
      return typeof snap === 'string' ? snap : JSON.stringify(snap);
    }
  } catch {
    // Fallback to lightweight summary
  }
  return fallback || buildTelemetrySummary();
}

function renderProposedActionCard(body, act) {
  const allowed = Boolean(act && typeof act.action === 'string' && Object.prototype.hasOwnProperty.call(AI_SAFE_ACTIONS, act.action));
  const card = document.createElement('div');
  card.className = 'ai-action-card';
  card.innerHTML = `
    <div class="ai-action-hd">
      <span>⚡ 待确认变更：${escapeHtml(act?.title || act?.action || '配置调整')}</span>
      <span class="pill ${allowed ? 'amber' : 'red'}" style="font-size:10.5px;padding:1px 7px">${allowed ? '需人工确认' : '红线已拦截'}</span>
    </div>
    ${act?.before || act?.after ? `
      <div class="ai-action-diff num">
        <span class="ai-action-before" title="${escapeHtml(act.before || '')}">${escapeHtml(act.before || '当前值')}</span>
        <span style="color:var(--subtle)">→</span>
        <span class="ai-action-after" title="${escapeHtml(act.after || '')}">${escapeHtml(act.after || '建议值')}</span>
      </div>` : ''}
    ${act?.impact ? `<div class="ai-action-impact">${escapeHtml(act.impact)}</div>` : ''}
    <div class="ai-action-btns">
      ${allowed
        ? '<button class="btn sm" data-ai-ignore type="button">忽略</button><button class="btn primary sm" data-ai-exec type="button">确认执行</button>'
        : '<span style="font-size:11.5px;color:var(--red-fg)">该操作不在允许白名单内，已禁止执行</span>'}
    </div>`;

  if (allowed) {
    const btnIgnore = card.querySelector('[data-ai-ignore]');
    const btnExec = card.querySelector('[data-ai-exec]');
    btnIgnore?.addEventListener('click', () => {
      card.querySelector('.ai-action-btns').innerHTML = '<span class="pill gray" style="font-size:11px">已忽略</span>';
    });
    btnExec?.addEventListener('click', async () => {
      btnExec.disabled = true;
      btnIgnore.disabled = true;
      btnExec.textContent = '执行中…';
      try {
        const msg = await AI_SAFE_ACTIONS[act.action](act.params || {});
        logEvent('ai_action_exec', `${act.action}: ${msg}`);
        card.querySelector('.ai-action-btns').innerHTML = `<span class="pill green" style="font-size:11px">✓ ${escapeHtml(msg)}</span>`;
        toast(msg, 'success');
      } catch (err) {
        logEvent('ai_action_fail', `${act.action}: ${err.message}`);
        card.querySelector('.ai-action-btns').innerHTML = `<span class="pill red" style="font-size:11px">✗ ${escapeHtml(err.message)}</span>`;
        toast(`执行失败：${err.message}`, 'error');
      }
    });
  }

  body.appendChild(card);
}

export async function openAiDrawer(ctx = {}) {
  const overlay = document.getElementById('ai-overlay');
  const body = document.getElementById('ai-body');
  const pill = document.getElementById('ai-status-pill');
  if (!overlay || !body) return;

  overlay.classList.add('open');
  aiHistory = [];
  const summaryText = ctx.snapshot || buildTelemetrySummary();
  aiContextText = summaryText;

  let cfg = state.aiConfig;
  try {
    cfg = await ubus.call('melonair', 'ai_config_get', {}, { suppressAuthPrompt: true });
    state.aiConfig = cfg;
  } catch {
    cfg = null;
  }

  const enabled = Boolean(cfg && cfg.enabled && cfg.has_key);
  const chipsEl = document.getElementById('ai-chips');
  if (chipsEl) chipsEl.style.display = enabled ? '' : 'none';
  if (pill) {
    pill.textContent = enabled ? `${cfg.model || 'Cloud AI'} 已就绪` : '未启用 / 未配置密钥';
    pill.className = `pill ${enabled ? 'green' : 'gray'}`;
  }

  if (!enabled) {
    body.innerHTML = `
      <div class="card" style="padding:14px;background:var(--surface-soft)">
        <div style="font-weight:700;margin-bottom:6px">✦ 云端 AI 助手为可选功能 (Opt-in)</div>
        <div style="color:var(--muted);line-height:1.65;margin-bottom:12px">
          为保持设备零本地显存开销，AI 诊断通过路由器后端安全代理调用你自己的 OpenAI 兼容接口，密钥以 <code>0600</code> 权限仅存本地。
        </div>
        <button class="btn primary sm" id="ai-goto-settings" type="button">前往系统设置配置 API →</button>
      </div>
      <div class="card" style="padding:12px 14px;background:var(--surface-soft)">
        <div style="font-size:12px;font-weight:650;margin-bottom:4px">当前实时健康快照</div>
        <div class="num" style="font-size:12px;color:var(--muted);line-height:1.6">${escapeHtml(summaryText)}</div>
      </div>`;
    body.querySelector('#ai-goto-settings')?.addEventListener('click', () => {
      overlay.classList.remove('open');
      navigate('settings');
    });
    return;
  }

  const introTitle = ctx.mode === 'sms' ? '✦ 短信账单 / 内容智能解析' : '✦ 全链路实时诊断快照已采集';
  body.innerHTML = `
    <div class="card" style="padding:14px;background:var(--brand-soft);border-color:var(--brand-border)">
      <div style="font-weight:700;margin-bottom:6px">${escapeHtml(ctx.title || introTitle)}</div>
      <div class="num" style="font-size:12px;color:var(--ink-2);line-height:1.6">${escapeHtml(summaryText)}</div>
    </div>`;

  // Fetch full sanitized diag_snapshot in background for richer AI context
  aiContextText = await fetchDiagSnapshotText(summaryText);

  if (ctx.prompt) {
    await sendAiPrompt(ctx.prompt);
  } else if (ctx.mode === 'sms' && ctx.smsText) {
    await sendAiPrompt(`请帮我结构化解析以下运营商短信，提取剩余流量、已用流量、余额与关键提醒：\n${ctx.smsText}`);
  }
}

function renderAiMarkdown(src) {
  const text = String(src || '').replace(/\r\n/g, '\n').trim();
  if (!text) return '';
  const codeBlocks = [];
  const withPlaceholders = text.replace(/```([a-zA-Z0-9_-]*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    codeBlocks.push(`<pre class="ai-pre"><code>${escapeHtml(code.replace(/\n$/, ''))}</code></pre>`);
    return `\n@@CODEBLOCK_${idx}@@\n`;
  });

  const inline = s => {
    let h = escapeHtml(s);
    h = h.replace(/`([^`\n]+)`/g, '<code class="ai-code">$1</code>');
    h = h.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
    return h;
  };

  const lines = withPlaceholders.split('\n');
  const out = [];
  let listTag = null;
  const closeList = () => { if (listTag) { out.push(`</${listTag}>`); listTag = null; } };

  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    const trimmed = raw.trim();
    const cbMatch = trimmed.match(/^@@CODEBLOCK_(\d+)@@$/);
    if (cbMatch) {
      closeList();
      out.push(codeBlocks[Number(cbMatch[1])]);
      continue;
    }
    if (!trimmed) {
      closeList();
      continue;
    }
    // Markdown table
    if (trimmed.startsWith('|') && trimmed.endsWith('|') && i + 1 < lines.length && /^\|[\s:|-]+\|$/.test(lines[i + 1].trim())) {
      closeList();
      const splitRow = r => r.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const headers = splitRow(trimmed);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|') && lines[i].trim().endsWith('|')) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      i--;
      out.push(`<div class="ai-table-wrap"><table class="ai-table"><thead><tr>${headers.map(h => `<th>${inline(h)}</th>`).join('')}</tr></thead><tbody>${rows.map(r => `<tr>${r.map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`);
      continue;
    }
    const bqMatch = trimmed.match(/^>\s?(.*)$/);
    if (bqMatch) {
      closeList();
      out.push(`<blockquote class="ai-quote">${inline(bqMatch[1])}</blockquote>`);
      continue;
    }
    const hMatch = trimmed.match(/^(#{1,3})\s+(.+)$/);
    if (hMatch) {
      closeList();
      out.push(`<div class="ai-h">${inline(hMatch[2])}</div>`);
      continue;
    }
    const ulMatch = trimmed.match(/^[-*•]\s+(.+)$/);
    if (ulMatch) {
      if (listTag !== 'ul') { closeList(); listTag = 'ul'; out.push('<ul class="ai-list">'); }
      out.push(`<li>${inline(ulMatch[1])}</li>`);
      continue;
    }
    const olMatch = trimmed.match(/^\d+\.\s+(.+)$/);
    if (olMatch) {
      if (listTag !== 'ol') { closeList(); listTag = 'ol'; out.push('<ol class="ai-list">'); }
      out.push(`<li>${inline(olMatch[1])}</li>`);
      continue;
    }
    closeList();
    out.push(`<p class="ai-p">${inline(trimmed)}</p>`);
  }
  closeList();
  return out.join('');
}

async function sendAiPrompt(promptText) {
  const body = document.getElementById('ai-body');
  const input = document.getElementById('ai-input');
  const sendBtn = document.getElementById('ai-send');
  const q = (promptText ?? input?.value ?? '').trim();
  if (!q || !body) return;
  if (input && promptText === undefined) input.value = '';

  const userBub = document.createElement('div');
  userBub.className = 'bub out';
  userBub.style.alignSelf = 'flex-end';
  userBub.textContent = q;
  body.appendChild(userBub);

  const waitBub = document.createElement('div');
  waitBub.className = 'bub ai-thinking-bub';
  waitBub.innerHTML = `
    <div class="ai-thinking">
      <span class="ai-think-icon" aria-hidden="true">✦</span>
      <span class="ai-think-text">正在调用路由器工具并分析</span>
      <span class="ai-think-dots" aria-hidden="true"><i></i><i></i><i></i></span>
    </div>`;
  body.appendChild(waitBub);
  body.scrollTop = body.scrollHeight;

  if (sendBtn) sendBtn.disabled = true;
  try {
    aiContextText = await fetchDiagSnapshotText(aiContextText);
    const res = await ubus.call('melonair', 'ai_chat', {
      prompt: q,
      context: aiContextText,
      history: JSON.stringify(aiHistory.slice(-6))
    }, { timeoutMs: 60000 });
    if (res && res.ok) {
      const reply = res.reply || '（空响应）';
      const tools = Array.isArray(res.tool_calls) ? res.tool_calls : [];
      let traceHtml = '';
      if (tools.length) {
        const names = tools.map(t => escapeHtml(t.tool || '')).filter(Boolean).join(' · ');
        const items = tools.map(t => `
          <li><code>${escapeHtml(t.tool || '')}</code><span>${escapeHtml(t.summary || '')}</span></li>`).join('');
        traceHtml = `
          <details class="ai-trace">
            <summary><span class="ai-trace-star">✦</span><span class="ai-trace-lbl">已调用 ${tools.length} 项工具：${names}</span></summary>
            <ul class="ai-trace-list">${items}</ul>
          </details>`;
      }
      waitBub.classList.remove('ai-thinking-bub');
      waitBub.classList.add('ai-md');
      waitBub.innerHTML = traceHtml + renderAiMarkdown(reply);
      aiHistory.push({ role: 'user', content: q }, { role: 'assistant', content: reply });
      if (Array.isArray(res.proposed_actions) && res.proposed_actions.length) {
        for (const act of res.proposed_actions) {
          renderProposedActionCard(body, act);
        }
      }
    } else {
      waitBub.classList.remove('ai-thinking-bub');
      waitBub.textContent = `调用失败：${res?.error || '请检查系统设置中的 AI API 配置'}`;
    }
  } catch (err) {
    waitBub.classList.remove('ai-thinking-bub');
    waitBub.textContent = `请求错误：${err.message}`;
  } finally {
    if (sendBtn) sendBtn.disabled = false;
    body.scrollTop = body.scrollHeight;
  }
}

// ============ Page Registry & Navigation ============
const pages = new Map();
let currentMountedId = null;
let pageLifetime;
let mountedPage;
let mobileParent = 'network';
const compact = matchMedia('(max-width: 860px)');

export function registerPage(id, pageDef) {
  pages.set(id, pageDef);
}

export function navigate(pageId, subTab = null, remount = false) {
  // Normalize bookmarks and notification links before mounting any desktop forms.
  if (compact.matches) {
    if (pageId === 'cellular' || (pageId === 'wifi' && !['approval', 'clients'].includes(subTab))) pageId = 'network';
    if (pageId !== 'wifi') subTab = null;
  } else if (pageId === 'network') {
    pageId = 'wifi';
    subTab = 'hotspot';
  } else if (pageId === 'wifi' && subTab === 'approval') {
    subTab = 'clients';
  }
  const targetId = pages.has(pageId) || document.getElementById(`page-${pageId}`) ? pageId : 'overview';
  const prevId = currentMountedId;

  if (prevId === targetId && !subTab && !remount) {
    if (compact.matches && targetId === 'sms') mountedPage.back();
    return;
  }

  // Toggle page visibility & sidebar active state
  document.querySelectorAll('.page').forEach(p => p.classList.remove('active'));
  const container = document.getElementById(`page-${targetId}`);
  if (container) container.classList.add('active');
  document.querySelectorAll('[data-page]').forEach(el => {
    el.classList.toggle('active', el.getAttribute('data-page') === targetId);
  });

  document.querySelector('.topbar').dataset.view = targetId;
  const network = targetId === 'wifi' || targetId === 'cellular';
  if (compact.matches && network) mobileParent = prevId === 'overview' ? 'overview' : 'network';
  document.querySelector('.topbar').classList.toggle('subpage', network);
  document.querySelector('.sidebar [data-page="network"]').classList.toggle('network-active', network);
  document.getElementById('mobile-logout').hidden = targetId !== 'settings';
  const pageTitles = { overview: 'Melon Air', sms: '短信', clash: 'Clash', network: '网络',
    wifi: subTab === 'approval' ? '访客审批' : '已连接设备', settings: '更多' };
  document.getElementById('mobile-title').textContent = pageTitles[targetId];
  state.activePage = targetId;
  const hash = subTab ? `#${targetId}/${subTab}` : `#${targetId}`;
  if (location.hash !== hash) {
    history.replaceState(null, '', hash);
  }

  if (!ubus.isAuthenticated()) return;

  if (prevId === targetId && !remount && !compact.matches) {
    if (subTab) mountedPage?.onSubTab?.(subTab);
    return;
  }

  pageLifetime?.abort();
  mountedPage?.unmount?.();
  window.scrollTo(0, 0);
  pageLifetime = new AbortController();
  currentMountedId = targetId;
  const def = compact.matches && Object.hasOwn(mobilePages, targetId) ? mobilePages[targetId] : pages.get(targetId);
  mountedPage = def;
  if (def && container) {
    try {
      def.mount(container, { subTab, compact: compact.matches, app: MelonApp, ubus, signal: pageLifetime.signal });
    } catch (err) {
      console.error(`[MelonAir] Failed to mount page ${targetId}:`, err);
      container.innerHTML = `<div class="card"><div class="empty-state">页面加载失败：${escapeHtml(err.message)}</div></div>`;
    }
  } else if (container && !container.innerHTML.trim()) {
    container.innerHTML = '<div class="card"><div class="loading-box">正在加载模块…</div></div>';
  }
}

// ============ Topbar Live Polling ============
let topbarPoller = null;

// Only the current login owns cached views. A SIM change also invalidates
// the independent consumers of the same card (quota, SMS and overview).
export function invalidateSim() {
  state.cache.clearSim();
  state.cell = null;
  if (state.status) state.status = { ...state.status, cell: null };
  state.latestOtp = null;
  setSmsUnread(0);
  for (const [id, page] of pages) {
    if (!page.resetSim) continue;
    page.resetSim();
    if (id !== currentMountedId) document.getElementById('page-' + id)?.replaceChildren();
  }
}

function remountCurrent() {
  const { page, subTab } = parseHash();
  navigate(page, subTab, true);
}

// A reboot ends the lifetime of every RPC and cached view, even when
// the browser was asleep long enough for uptime to exceed its old value.
export function observeIdentity(sim, status) {
  const change = state.cache.observe(sim, state.status, status);
  if (change === 'boot') {
    resetDevice();
    state.cache.observe(sim);
    state.cache.simPending = sim?.pending !== false;
    remountCurrent();
    return;
  }
  const pending = sim?.pending !== false;
  const wasPending = state.cache.simPending;
  if (change || (pending && !wasPending)) invalidateSim();
  state.cache.simPending = pending;
  if (status && (change || Boolean(wasPending) !== pending) &&
      ['cellular', 'sms', 'overview'].includes(currentMountedId)) remountCurrent();
}

let statusRequest;
export function refreshTopbar({ force = false } = {}) {
  if (statusRequest && !force) return statusRequest;
  const cache = state.cache;
  const epoch = cache.epoch;
  const request = Promise.all([
    ubus.call('mu300dash', 'status', {}),
    ubus.call('melonair', 'sim_profiles', { brief: '1' }).catch(() => null)
  ]).then(([status, sim]) => {
    if (statusRequest !== request || status.ok === 0 || cache !== state.cache || epoch !== cache.epoch) return;
    observeIdentity(sim, status);
    if (state.cache.simPending) status = { ...status, cell: null };
    state.status = status;
    const info = status.info || status;
    state.sysinfo = info;
    state.sig = status.sig || null;
    state.cell = status.cell || null;
    mountedPage?.updateStatus?.(status);

    const pill = document.getElementById('top-rat-pill');
    const modelEl = document.getElementById('top-model');
    const ipEl = document.getElementById('top-ip');
    const tempEl = document.getElementById('top-temp');
    const osEl = document.getElementById('top-os-sub');

    const sigSrc = (status.sig?.sig_src || '').toUpperCase();
    const wanUp = info.wan?.up;
    if (pill) {
      if (wanUp == null) {
        pill.textContent = '蜂窝状态未知';
        pill.className = 'pill gray';
      } else if (wanUp) {
        const ratLabel = sigSrc === 'NR' ? '5G SA 在线' : sigSrc === 'LTE' ? '4G LTE 在线' : '蜂窝在线';
        pill.textContent = ratLabel;
        pill.className = 'pill green';
      } else {
        pill.textContent = info.modem?.alive == null ? '未联网' : info.modem.alive ? '蜂窝未拨号' : '基带离线';
        pill.className = 'pill amber';
      }
    }
    if (modelEl && info.model) modelEl.textContent = info.model;
    if (ipEl && info.lan?.ip) ipEl.textContent = info.lan.ip;
    if (tempEl && info.temps) {
      const t = info.temps.cpu ?? info.temps.soc ?? info.temps.hottest;
      if (t !== undefined && t !== null) tempEl.textContent = `${Number(t).toFixed(1)}°C`;
    }
    if (osEl && info.fw) osEl.textContent = [info.model, info.fw].filter(Boolean).join(' · ');
    return true;
  }, () => {
    // Keep the last confirmed status on transient failures. ubus handles auth.
  }).finally(() => {
    if (statusRequest === request) statusRequest = null;
  });
  statusRequest = request;
  return request;
}

function startTopbarPolling() {
  stopTopbarPolling();
  // The dashboard already checks identity with each summary poll.
  topbarPoller = ubus.poll(() => {
    if (currentMountedId !== 'overview') return refreshTopbar();
  }, 5000);
}

function stopTopbarPolling() {
  if (topbarPoller) {
    topbarPoller.stop();
    topbarPoller = null;
  }
}

// ============ Command Palette (⌘K) ============
const CMD_ITEMS = [
  { label: '概览首页', sub: '实时流量、系统资源与在线终端', run: () => navigate('overview') },
  { label: '⚡ 一键测网速 (Speed Test)', sub: '实测 5G 直连与 Clash 代理带宽延迟', run: () => openSpeedTestModal() },
  { label: '复制最新验证码', sub: '短信收件箱最新 OTP', run: () => state.latestOtp ? copyText(state.latestOtp, '验证码') : toast('暂无可复制的验证码', 'warn') },
  { label: '短信收件箱与远程推送', sub: '查看短信、配置 Bark / 飞书转发', run: () => navigate('sms', 'inbox') },
  { label: 'Clash 节点与代理流量', sub: '切换节点、一键并发测速', run: () => navigate('clash', 'nodes') },
  { label: '导入机场订阅链接', sub: 'Clash 代理中心 · 订阅管理', run: () => navigate('clash', 'subs') },
  { label: '5G 制式与频段锁定', sub: 'SA/NSA/4G 锁频、邻区基站扫描', run: () => navigate('cellular', 'lock') },
  { label: '无线热点与 Wi-Fi 二维码', sub: 'SSID、WPA2 密码与隐藏热点', run: () => navigate('wifi', 'hotspot') },
  { label: '管理终端限速与 MAC 黑白名单', sub: '单设备 QoS 限速、分流绕过与拉黑', run: () => navigate('wifi', 'clients') },
  { label: '系统设置与原生 LuCI', sub: 'CPU 温控、LED、AI 配置、切回 Android', run: () => navigate('settings') },
  { label: '✦ 打开 AI 网络诊断', sub: '按需云端排障与规则建议', run: () => openAiDrawer() }
];

function openCmdPalette() {
  const modal = document.getElementById('cmd-modal');
  const input = document.getElementById('cmd-input');
  if (!modal || !input) return;
  modal.classList.add('open');
  input.value = '';
  renderCmdList('');
  setTimeout(() => input.focus(), 20);
}

function renderCmdList(query) {
  const host = document.getElementById('cmd-list');
  if (!host) return;
  const q = (query || '').trim().toLowerCase();
  const list = CMD_ITEMS.filter(c => !q || c.label.toLowerCase().includes(q) || c.sub.toLowerCase().includes(q));
  if (!list.length) {
    host.innerHTML = `<div class="nav-item" data-cmd-ai="1"><span>✦ 询问 AI 助手：“${escapeHtml(q)}”</span></div>`;
    host.querySelector('[data-cmd-ai]')?.addEventListener('click', () => {
      document.getElementById('cmd-modal')?.classList.remove('open');
      openAiDrawer({ prompt: q });
    });
    return;
  }
  host.innerHTML = list.map(c => `
    <div class="nav-item" data-cmd-idx="${CMD_ITEMS.indexOf(c)}">
      <span>${escapeHtml(c.label)}</span>
      <span style="font-size:11.5px;color:var(--subtle)">${escapeHtml(c.sub)}</span>
    </div>`).join('');
  host.querySelectorAll('[data-cmd-idx]').forEach(el => {
    el.addEventListener('click', () => {
      document.getElementById('cmd-modal')?.classList.remove('open');
      CMD_ITEMS[Number(el.dataset.cmdIdx)]?.run();
    });
  });
}

// ============ Theme Toggle ============
function applyTheme(theme) {
  state.theme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.classList.toggle('dark', state.theme === 'dark');
  try { localStorage.setItem('melon_air_theme', state.theme); } catch { /* ignore */ }
  const icon = document.getElementById('icon-theme');
  if (icon) {
    icon.innerHTML = state.theme === 'dark'
      ? '<circle cx="12" cy="12" r="5"/><line x1="12" y1="1" x2="12" y2="3"/><line x1="12" y1="21" x2="12" y2="23"/><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"/><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"/><line x1="1" y1="12" x2="3" y2="12"/><line x1="21" y1="12" x2="23" y2="12"/><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"/><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"/>'
      : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/>';
  }
}

// ============ Login Overlay ============
function resetDevice() {
  pageLifetime?.abort();
  mountedPage?.unmount?.();
  mountedPage = null;
  currentMountedId = null;
  Object.assign(state, { cache: new ViewCache(), status: null, sysinfo: null, sig: null, cell: null,
    clients: [], latestOtp: null, aiConfig: null });
  setSmsUnread(0);
  for (const page of pages.values()) page.resetSession?.();
  document.querySelectorAll('.page').forEach(el => el.replaceChildren());
}

function showLoginOverlay(errMsg = '') {
  stopTopbarPolling();
  statusRequest = null;
  resetDevice();
  const overlay = document.getElementById('login-overlay');
  const errEl = document.getElementById('login-err');
  const userEl = document.getElementById('login-user');
  const passEl = document.getElementById('login-pass');
  if (userEl) userEl.value = ubus.getUsername() || 'root';
  if (passEl) passEl.value = '';
  if (errEl) {
    errEl.textContent = errMsg;
    errEl.style.display = errMsg ? '' : 'none';
  }
  overlay?.classList.add('open');
  setTimeout(() => passEl?.focus(), 30);
}

function hideLoginOverlay() {
  document.getElementById('login-overlay')?.classList.remove('open');
}

function parseHash() {
  const raw = (location.hash || '#overview').replace(/^#/, '');
  const [page, subTab] = raw.split('/');
  return { page: page || 'overview', subTab: subTab || null };
}

// ============ Exported App Facade ============
export const MelonApp = {
  state,
  ubus,
  registerPage,
  navigate,
  toast,
  eventBanner,
  addNotification,
  setSmsUnread,
  confirmModal,
  openQrModal,
  renderQrSvg,
  renderFlagSvg,
  inferCountryCode,
  renderWaveSvg,
  openAiDrawer,
  openSpeedTestModal,
  helpTip,
  bindHelpTips,
  logEvent,
  copyText,
  escapeHtml,
  formatBytes,
  formatSpeed,
  formatMbps,
  formatUptime,
  refreshTopbar
};

export const app = MelonApp;

if (typeof window !== 'undefined') {
  window.MelonApp = MelonApp;
}

// ============ Bootstrap ============
async function bootstrap() {
  // 1. Theme init
  let savedTheme = 'light';
  try { savedTheme = localStorage.getItem('melon_air_theme') || 'light'; } catch { /* ignore */ }
  applyTheme(savedTheme);

  // Share the same actions between the desktop toolbar and mobile menu.
  const actions = document.getElementById('header-actions');
  const setToolbar = () => actions.toggleAttribute('popover', compact.matches);
  setToolbar();
  compact.addEventListener('change', () => {
    setToolbar();
    if (!currentMountedId) return;
    const { page, subTab } = parseHash();
    if (compact.matches) {
      document.getElementById('cmd-modal').classList.remove('open');
      document.getElementById('ai-overlay').classList.remove('open');
    }
    navigate(page, subTab, true);
  });
  actions.addEventListener('click', e => {
    if (e.target.closest('button') && actions.matches(':popover-open')) actions.hidePopover();
  });

  // 2. Bind chrome events
  document.getElementById('mobile-back').onclick = () => {
    if (!mountedPage?.back?.()) navigate(mobileParent);
  };
  document.getElementById('brand-home')?.addEventListener('click', () => navigate('overview'));
  document.getElementById('btn-theme')?.addEventListener('click', () => applyTheme(state.theme === 'dark' ? 'light' : 'dark'));
  document.getElementById('mobile-refresh').onclick = () => mountedPage?.refresh?.();
  document.getElementById('mobile-info').addEventListener('click', () => navigate('settings'));
  document.getElementById('btn-cmd')?.addEventListener('click', openCmdPalette);
  document.getElementById('btn-ai')?.addEventListener('click', () => openAiDrawer());
  document.getElementById('btn-notif')?.addEventListener('click', () => {
    renderNotifs();
    document.getElementById('notif-overlay')?.classList.add('open');
  });
  document.getElementById('notif-clear')?.addEventListener('click', () => {
    state.notifs = [];
    const dot = document.getElementById('bell-dot');
    if (dot) dot.style.display = 'none';
    renderNotifs();
    toast('通知中心已清空');
  });
  document.getElementById('notif-close')?.addEventListener('click', () => document.getElementById('notif-overlay')?.classList.remove('open'));
  document.getElementById('ai-close')?.addEventListener('click', () => document.getElementById('ai-overlay')?.classList.remove('open'));
  document.getElementById('ai-send')?.addEventListener('click', () => sendAiPrompt());
  document.getElementById('ai-chips')?.addEventListener('click', e => {
    const chip = e.target.closest?.('.ai-chip[data-ai-prompt]');
    if (!chip) return;
    const sendBtn = document.getElementById('ai-send');
    if (sendBtn?.disabled) return;
    sendAiPrompt(chip.getAttribute('data-ai-prompt'));
  });
  document.getElementById('ai-input')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') sendAiPrompt();
  });
  document.getElementById('qr-close')?.addEventListener('click', () => {
    hideQrModalCode();
    document.getElementById('qr-modal')?.classList.remove('open');
  });
  document.getElementById('qr-modal-toggle')?.addEventListener('click', () => {
    if (qrModalLeft > 0) hideQrModalCode();
    else revealQrModalCode();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && qrModalLeft > 0) hideQrModalCode();
  });
  document.getElementById('cmd-input')?.addEventListener('input', e => renderCmdList(e.target.value));
  document.getElementById('st-close')?.addEventListener('click', () => {
    stopSpeedTestPoll();
    document.getElementById('speedtest-modal')?.classList.remove('open');
  });
  document.getElementById('st-run-btn')?.addEventListener('click', runSpeedTest);
  document.getElementById('st-source-sel')?.addEventListener('change', e => {
    const customIn = document.getElementById('st-custom-url');
    if (customIn) customIn.style.display = e.target.value === 'custom' ? '' : 'none';
  });
  document.getElementById('st-ask-ai')?.addEventListener('click', () => {
    document.getElementById('speedtest-modal')?.classList.remove('open');
    const summary = stLastResult ? JSON.stringify({
      mode: stLastResult.mode,
      rf: stLastResult.rf_tag,
      node: stLastResult.proxy_node,
      direct: stLastResult.direct,
      proxy: stLastResult.proxy
    }) : '';
    openAiDrawer({
      title: '✦ AI 测速诊断分析',
      prompt: `请结合我刚刚的测速结果与实时 5G/Clash 状态分析网速是否正常、瓶颈在哪里以及优化建议：${summary}`
    });
  });
  document.querySelectorAll('#st-mode-seg button').forEach(btn => {
    btn.addEventListener('click', () => {
      stMode = btn.dataset.stMode || 'direct';
      document.querySelectorAll('#st-mode-seg button').forEach(b => b.classList.toggle('active', b === btn));
    });
  });

  // Global HelpTip delegation
  document.getElementById('help-pop-close')?.addEventListener('click', closeHelpPopover);
  document.addEventListener('click', e => {
    const tipBtn = e.target.closest?.('.help-tip-btn[data-help-key]');
    if (tipBtn) {
      e.stopPropagation();
      openHelpPopover(tipBtn.getAttribute('data-help-key'), tipBtn);
      return;
    }
    const pop = document.getElementById('help-popover');
    if (pop && pop.classList.contains('open') && !pop.contains(e.target)) {
      closeHelpPopover();
    }
  });

  // Backdrop click closes drawers & modals
  ['notif-overlay', 'ai-overlay', 'cmd-modal', 'qr-modal', 'confirm-modal', 'speedtest-modal'].forEach(id => {
    const el = document.getElementById(id);
    el?.addEventListener('click', e => {
      if (e.target === el) {
        if (id === 'confirm-modal') return document.getElementById('cf-cancel').click();
        if (id === 'speedtest-modal') stopSpeedTestPoll();
        if (id === 'qr-modal') hideQrModalCode();
        el.classList.remove('open');
      }
    });
  });

  // Global keyboard shortcuts
  document.addEventListener('keydown', e => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
      e.preventDefault();
      if (!compact.matches && ubus.isAuthenticated()) openCmdPalette();
    } else if (e.key === 'Escape') {
      document.querySelector('#confirm-modal.open #cf-cancel')?.click();
      closeHelpPopover();
      stopSpeedTestPoll();
      hideQrModalCode();
      document.querySelectorAll('.overlay.open, .center-modal.open').forEach(el => el.classList.remove('open'));
    }
  });

  // Sidebar navigation
  document.querySelectorAll('[data-page]').forEach(el => {
    el.addEventListener('click', () => navigate(el.getAttribute('data-page')));
  });

  // Reboot & Switch to Android & Logout
  document.getElementById('btn-reboot')?.addEventListener('click', async () => {
    const ok = await confirmModal({
      title: '重启设备',
      message: '确认重启 ZTE F50 吗？所有网络连接将中断约 25 秒。',
      confirmText: '确认重启',
      danger: true
    });
    if (!ok) return;
    try {
      await ubus.call('mu300dash', 'act', { op: 'reboot', arg: '' });
      toast('已下发安全重启指令，请稍候重新连接…', 'warn');
    } catch (err) {
      toast(`重启失败：${err.message}`, 'error');
    }
  });

  document.getElementById('nav-switch-android')?.addEventListener('click', async () => {
    const ok = await confirmModal({
      title: '切回原厂 Android',
      message: '下次启动将切换至 Slot A 原厂 Android 系统并立即重启。确认继续？',
      confirmText: '切回 Android',
      danger: true
    });
    if (!ok) return;
    try {
      await ubus.call('mu300dash', 'act', { op: 'os', arg: 'android' });
      toast('已设置下次启动 Slot A (Android)，设备正在重启…', 'warn');
    } catch (err) {
      toast(`切换失败：${err.message}`, 'error');
    }
  });

  const logout = async () => {
    await ubus.logout();
    toast('已退出登录');
  };
  document.getElementById('nav-logout').addEventListener('click', logout);
  document.getElementById('mobile-logout').addEventListener('click', logout);

  // Login form
  document.getElementById('login-form')?.addEventListener('submit', async e => {
    e.preventDefault();
    const user = document.getElementById('login-user').value.trim() || 'root';
    const pass = document.getElementById('login-pass').value;
    const errEl = document.getElementById('login-err');
    const submitBtn = document.getElementById('login-submit');
    errEl.style.display = 'none';
    submitBtn.disabled = true;
    submitBtn.textContent = '正在登录…';
    try {
      await ubus.login(user, pass);
      hideLoginOverlay();
      toast('登录成功', 'success');
      startTopbarPolling();
      const { page, subTab } = parseHash();
      navigate(page, subTab);
    } catch (err) {
      errEl.textContent = err.ubusStatus === 6 ? '用户名或密码错误，请重试' : (err.message || '登录失败');
      errEl.style.display = '';
    } finally {
      submitBtn.disabled = false;
      submitBtn.textContent = '登录 Melon Air';
    }
  });

  // Auth-expired hook
  ubus.onAuthRequired(reason => {
    const msg = reason === 'access_denied' || reason === 'permission_denied'
      ? '会话已过期，请重新登录'
      : '';
    showLoginOverlay(msg);
    if (reason === 'password_changed') toast('密码已更新，请重新登录', 'success');
  });

  // 3. Load all 6 page modules (supports self-registration or default export)
  const pageSpecs = [
    ['overview', './pages/overview.js'],
    ['sms', './pages/sms.js'],
    ['clash', './pages/clash.js'],
    ['network', './pages/network.js'],
    ['cellular', './pages/cellular.js'],
    ['wifi', './pages/wifi.js'],
    ['settings', './pages/settings.js']
  ];
  await Promise.allSettled(pageSpecs.map(async ([id, path]) => {
    try {
      const mod = await import(path);
      if (!pages.has(id) && mod?.default && typeof mod.default.mount === 'function') {
        registerPage(id, mod.default);
      }
    } catch (err) {
      console.warn(`[MelonAir] Page module ${path} unavailable:`, err.message);
    }
  }));

  // 4. Verify session via system.board (ACL-safe, avoids session.list permission denied)
  if (ubus.isAuthenticated()) {
    try {
      await ubus.call('system', 'board', {}, { suppressAuthPrompt: true, timeoutMs: 6000 });
      ubus.startKeepalive();
      hideLoginOverlay();
      startTopbarPolling();
      const { page, subTab } = parseHash();
      navigate(page, subTab);
    } catch {
      ubus.clearSession();
      showLoginOverlay();
    }
  } else {
    showLoginOverlay();
  }
}

bootstrap();
