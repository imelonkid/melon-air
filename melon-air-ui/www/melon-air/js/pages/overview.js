import { smsRecord, extractOtp } from '../sms-record.js';
import { trafficSummary } from '../traffic.js';
/**
 * Overview Dashboard Page (`#page-overview`).
 * Wired to mu300dash, mu300rates, melonair, mu300vpn, and uci RPCs.
 */

import {
  registerPage,
  paintSwitch,
  refreshTopbar,
  ubus,
  state,
  navigate,
  toast,
  openAiDrawer,
  openSpeedTestModal,
  renderWaveSvg,
  copyText,
  escapeHtml,
  formatBytes,
  formatSpeed,
  formatMbps,
  formatUptime,
  setSmsUnread
} from '../app.js';
import { showWifiQr, toggleRadio } from './network.js';

let ratePoller = null;
let dataPoller = null;
let prevNet = null;
let prevCpu = null;
let dlHist = Array(12).fill(0);
let ulHist = Array(12).fill(0);
let lastRxBps = null;
let lastTxBps = null;
function parseProcNetDev(raw, ifaceName) {
  if (!raw || typeof raw !== 'string') return null;
  const lines = raw.split('\n');
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx === -1) continue;
    const dev = line.slice(0, idx).trim();
    if (dev === ifaceName) {
      const cols = line.slice(idx + 1).trim().split(/\s+/);
      const rx = Number(cols[0]) || 0;
      const tx = Number(cols[8]) || 0;
      return { rx, tx };
    }
  }
  return null;
}

function rsrpToPct(rsrp) {
  const v = Number(rsrp);
  if (!Number.isFinite(v)) return 0;
  return Math.max(5, Math.min(100, Math.round(((v + 125) / 55) * 100)));
}

function rsrpQuality(rsrp) {
  const v = Number(rsrp);
  if (!Number.isFinite(v)) return '未知';
  if (v >= -80) return '极佳';
  if (v >= -90) return '良好';
  if (v >= -100) return '一般';
  return '较弱';
}

function speedValue(arrow, bps) {
  const [value, unit] = formatMbps(bps).split(' ');
  return `<span class="desktop-only">${arrow} </span>${value} <span class="rate-unit">${unit}</span>`;
}

function renderShell(container) {
  container.innerHTML = `
    <div class="card hero-flex">
      <button class="device-profile mobile-only" id="ov-profile">
        <div>
          <strong id="ov-device">ZTE F50</strong>
          <div id="ov-carrier"></div>
        </div>
        <img src="hotspot.svg" alt="">
        <span class="chevron"></span>
      </button>
      <div>
        <div class="speed-head num">
          <span style="font-size:15px;font-weight:600;color:var(--ink-2)">总流量速率：</span>
          <span class="speed-dl" id="ov-live-dl">${speedValue('↓', lastRxBps)}</span>
          <span class="speed-ul" id="ov-live-ul">${speedValue('↑', lastTxBps)}</span>
          <button class="btn sm desktop-only" id="ov-hero-speedtest" type="button" style="margin-left:auto">⚡ 一键测速</button>
        </div>
        <div class="mobile-only" id="ov-chart">${renderWaveSvg(dlHist, [], true)}</div>
        <div class="wave-wrap desktop-only" id="ov-wave-box">${renderWaveSvg(dlHist, ulHist)}</div>
      </div>
      <div class="topo-panel num">
        <div class="topo-meta">
          <button id="ov-quota"><span id="ov-quota-label">剩余流量</span> <b id="ov-rem-traffic">--</b></button>
          <span>在线 <b id="ov-client-cnt">—</b></span>
          <span>运行 <b id="ov-uptime">--</b></span>
        </div>
        <div class="topo-nodes">
          <div class="topo-node"><div class="topo-ico" id="ov-topo-rat">—</div><span id="ov-topo-band">蜂窝网络</span></div>
          <div class="topo-line"></div>
          <div class="topo-node"><div class="topo-ico" style="background:var(--brand-soft);border-color:var(--brand-border)">F50</div><span>Melon Air</span></div>
          <div class="topo-line"></div>
          <div class="topo-node"><div class="topo-ico" id="ov-topo-cnt">—</div><span>已连设备</span></div>
        </div>
      </div>
    </div>

    <div class="grid-2 ov-section">
      <div class="card connections">
        <div class="card-hd">
          <span class="card-title"><span class="desktop-only">5G 蜂窝与无线热点</span><span class="mobile-only">网络连接</span></span>
          <button class="btn sm" id="ov-btn-wifi-cfg" type="button">热点设置 →</button>
        </div>
        <div class="toggle-row">
          <div class="toggle-l">
            <div class="toggle-ico" id="ov-cell-ico"><span class="desktop-only">—</span><svg class="mobile-only" width="20" height="20" viewBox="0 0 24 24" stroke="currentColor" stroke-width="3" stroke-linecap="round"><path d="M4 19v-2m5 2v-6m5 6V9m5 10V5"/></svg></div>
            <div>
              <span class="mobile-only">蜂窝数据</span><div class="toggle-name desktop-only" id="ov-cell-name">蜂窝数据</div>
              <div class="toggle-sub num" id="ov-cell-sub">正在读取基带信息…</div>
            </div>
          </div>
          <button class="switch" data-op="data" role="switch" id="ov-sw-cell" type="button" aria-label="切换蜂窝数据"></button>
        </div>
        <div class="toggle-row">
          <div class="toggle-l">
            <div class="toggle-ico"><span class="desktop-only">Wi</span><svg class="mobile-only" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8Q12 0 22 8M5 12Q12 6 19 12M8 16Q12 12 16 16M12 20h.1"/></svg></div>
            <div>
              <span class="mobile-only">Wi-Fi</span><div class="toggle-name desktop-only" id="ov-wifi-ssid">--</div>
              <div class="toggle-sub num" id="ov-wifi-sub">正在读取热点状态…</div>
            </div>
          </div>
          <div class="toggle-r">
            <button class="icon-btn" id="ov-btn-qr" type="button" title="扫码连 Wi-Fi">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/><path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 20h2"/></svg>
            </button>
            <button class="switch" data-op="wifi" role="switch" id="ov-sw-wifi" type="button" aria-label="切换 Wi-Fi 热点"></button>
          </div>
        </div>
        <button class="toggle-row mobile-only" id="ov-connected">
          <span class="toggle-ico"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor"><path d="M13 19H4q-2 0-2-2V6q0-2 2-2h14q2 0 2 2v5"/><rect x="15" y="12" width="7" height="9" rx="1.5"/></svg></span>
          已连接设备<span id="ov-mobile-count">—</span><span class="chevron"></span>
        </button>
        <div class="toggle-row desktop-only">
          <div class="toggle-l">
            <div class="toggle-ico"><span class="desktop-only">USB</span><svg class="mobile-only" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 21V3m-3 3 3-3 3 3M12 17l-6-5V9m6 5 6-5V7M5 9h2m10-2h2"/></svg></div>
            <div>
              <div class="toggle-name">USB 网络共享</div>
              <div class="toggle-sub num" id="ov-usb-sub">检测 USB 链路中…</div>
            </div>
          </div>
          <span class="pill gray" id="ov-usb-pill">--</span>
        </div>
      </div>

      <div class="card">
        <div class="card-hd">
          <span class="card-title">系统资源</span>
          <span class="card-sub num" id="ov-temps-sub">CPU --°C · 基带 --°C</span>
        </div>
        <div class="rings-grid num" id="ov-rings-grid"></div>
      </div>
    </div>

    <div class="grid-2 ov-section">
      <div class="card">
        <div class="card-hd">
          <span class="card-title">已连接终端 <span class="pill gray num" id="ov-tbl-cnt">—</span></span>
          <button class="btn sm" id="ov-btn-clients" type="button">限速与黑白名单 →</button>
        </div>
        <div class="table-wrap">
          <table class="clean-tbl num client-list">
            <thead><tr><th>设备</th><th>接口</th><th>IP 地址</th><th>实时速率</th><th>限速 / 分流</th></tr></thead>
            <tbody id="ov-clients-body"><tr><td colspan="5" class="loading-box">正在获取在线终端…</td></tr></tbody>
          </table>
        </div>
      </div>

      <div class="card shortcuts">
        <div class="card-hd">
          <span class="card-title">快捷功能<span class="desktop-only">与最新验证码</span></span>
          <span class="pill green" id="ov-sms-pill" style="font-size:11px">短信就绪</span>
        </div>
        <div class="otp-strip" id="ov-otp-strip">
          <span class="mobile-only otp-label">最新验证码</span>
          <div style="display:flex;align-items:center;gap:10px;min-width:0">
            <span style="font-size:12px;color:var(--muted)" id="ov-otp-peer">暂无验证码短信</span>
            <span class="otp-code" id="ov-otp-code">------</span>
          </div>
          <button class="btn primary sm" id="ov-btn-copy-otp" type="button" disabled>一键复制</button>
        </div>
        <div class="quick-grid">
          <button class="q-tile" id="ov-q-clash" type="button"><div><b>Clash (Mihomo)</b><span class="num" id="ov-q-clash-sub">检查中…</span></div></button>
          <button class="q-tile" id="ov-q-usb" type="button"><div><b>USB · Vine 组网</b><span class="num" id="ov-q-usb-sub">网卡与内网隧道</span></div></button>
          <button class="q-tile" id="ov-q-cell" type="button"><div><b>频段锁定</b><span class="num" id="ov-q-band-sub">查看蜂窝射频</span></div></button>
          <button class="q-tile" id="ov-q-sms" type="button"><div><b>短信收件箱</b><span class="num" id="ov-q-sms-sub">查看短信与转发</span></div></button>
          <button class="q-tile" id="ov-q-ai" type="button"><div><b>✦ AI 一键诊断</b><span>按需云端排障</span></div></button>
          <button class="q-tile" id="ov-q-speedtest" type="button"><div><b>⚡ 一键测网速</b><span>5G 直连 / Clash 对比</span></div></button>
        </div>
      </div>
    </div>
  `;

  // Bind static actions
  container.querySelector('#ov-btn-wifi-cfg')?.addEventListener('click', () => navigate('wifi', 'hotspot'));
  container.querySelector('#ov-btn-clients')?.addEventListener('click', () => navigate('wifi', 'clients'));
  container.querySelector('#ov-q-clash')?.addEventListener('click', () => navigate('clash', 'nodes'));
  container.querySelector('#ov-q-usb')?.addEventListener('click', () => navigate('wifi', 'usb'));
  container.querySelector('#ov-q-cell')?.addEventListener('click', () => navigate('cellular', 'lock'));
  container.querySelector('#ov-q-sms')?.addEventListener('click', () => navigate('sms', 'inbox'));
  container.querySelector('#ov-q-ai')?.addEventListener('click', () => openAiDrawer());
  container.querySelector('#ov-q-speedtest')?.addEventListener('click', () => openSpeedTestModal());
  container.querySelector('#ov-hero-speedtest')?.addEventListener('click', () => openSpeedTestModal());

  container.querySelector('#ov-profile').onclick = () => navigate('network');
  container.querySelector('#ov-connected').onclick = () => navigate('wifi', 'clients');
  const quota = container.querySelector('#ov-quota');
  quota.disabled = matchMedia('(max-width: 860px)').matches;
  quota.onclick = () => navigate('cellular', 'quota');
  container.querySelector('#ov-btn-qr').onclick = showWifiQr;
  container.querySelector('#ov-btn-copy-otp').onclick = () => {
    if (state.latestOtp) copyText(state.latestOtp, '验证码');
  };
  container.querySelectorAll('[data-op]').forEach(sw => { sw.onclick = toggleRadio; });
}

function renderRings(info, sig) {
  const host = document.getElementById('ov-rings-grid');
  if (!host) return;

  // CPU % from total/idle delta
  let cpuPct = null;
  if (info?.cpu && Number.isFinite(info.cpu.total) && Number.isFinite(info.cpu.idle)) {
    if (prevCpu && info.cpu.total === prevCpu.total) {
      cpuPct = prevCpu.pct;
    } else if (prevCpu && info.cpu.total > prevCpu.total) {
      const dt = info.cpu.total - prevCpu.total;
      const di = info.cpu.idle - prevCpu.idle;
      cpuPct = Math.max(0, Math.min(100, Math.round(((dt - di) / dt) * 100)));
    } else if (info.cpu.total > 0) {
      cpuPct = Math.max(0, Math.min(100, Math.round(((info.cpu.total - info.cpu.idle) / info.cpu.total) * 100)));
    }
    prevCpu = { total: info.cpu.total, idle: info.cpu.idle, pct: cpuPct };
  }
  const cpuCores = info?.cpu?.n;

  // RAM %
  const memTotal = info?.mem?.total_kb || 0;
  const memAvail = info?.mem?.avail_kb;
  const memUsed = Math.max(0, memTotal - memAvail);
  const memPct = memTotal > 0 && memAvail != null ? Math.round((memUsed / memTotal) * 100) : null;
  const memSub = memPct != null
    ? `${(memUsed / 1024).toFixed(0)}M / ${(memTotal / 1024 / 1024).toFixed(2)}G`
    : '--';

  // Storage %
  const stTotal = info?.storage?.total_kb || 0;
  const stUsed = info?.storage?.used_kb;
  const stPct = stTotal > 0 && stUsed != null ? Math.round((stUsed / stTotal) * 100) : null;
  const stSub = stPct != null
    ? `${(stUsed / 1024 / 1024).toFixed(1)} / ${(stTotal / 1024 / 1024).toFixed(1)}G`
    : '--';

  // Signal RSRP
  const rawRsrp = sig?.sig?.rsrp;
  const hasRsrp = rawRsrp !== null && rawRsrp !== undefined && Number.isFinite(Number(rawRsrp));
  const rsrp = hasRsrp ? Number(rawRsrp) : null;
  const sigPct = hasRsrp ? rsrpToPct(rsrp) : 0;
  const sigVal = hasRsrp ? String(Math.round(rsrp)) : '--';
  const sigSub = hasRsrp ? `dBm · ${rsrpQuality(rsrp)}` : '信号未知';

  const items = [
    { val: cpuPct == null ? '—' : `${cpuPct}%`, pct: cpuPct ?? 0, lbl: 'CPU 负载', sub: cpuCores ? `${cpuCores} 核` : '—', col: '#0ea5e9' },
    { val: memPct == null ? '—' : `${memPct}%`, pct: memPct ?? 0, lbl: '内存使用', sub: memSub, col: '#10b981' },
    { val: stPct == null ? '—' : `${stPct}%`, pct: stPct ?? 0, lbl: '独立存储', sub: stSub, col: '#f59e0b' },
    { val: sigVal, pct: sigPct, lbl: '蜂窝信号', sub: sigSub, col: sigPct >= 60 ? '#10b981' : '#f59e0b' }
  ];

  const r = 30;
  const C = 2 * Math.PI * r;
  host.innerHTML = items.map(it => `
    <div class="ring-item">
      <div class="ring-svg">
        <svg viewBox="0 0 76 76">
          <circle cx="38" cy="38" r="${r}" fill="none" stroke="var(--line-strong)" stroke-width="6"/>
          <circle cx="38" cy="38" r="${r}" fill="none" stroke="${it.col}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${C.toFixed(1)}" stroke-dashoffset="${(C * (1 - it.pct / 100)).toFixed(1)}"/>
        </svg>
        <span class="ring-val" style="color:${it.col}">${escapeHtml(it.val)}</span>
      </div>
      <div class="ring-lbl">${escapeHtml(it.lbl)}</div>
      <div class="ring-sub">${escapeHtml(it.sub)}</div>
    </div>`).join('');
}

function renderClientsTable() {
  const cachedClients = state.clients;
  const tbody = document.getElementById('ov-clients-body');
  const n = cachedClients.length;
  document.getElementById('ov-mobile-count').textContent = n + ' 台';
  const cnt1 = document.getElementById('ov-client-cnt');
  const cnt2 = document.getElementById('ov-topo-cnt');
  const cnt3 = document.getElementById('ov-tbl-cnt');
  if (cnt1) cnt1.textContent = `${n} 台`;
  if (cnt2) cnt2.textContent = `${n}台`;
  if (cnt3) cnt3.textContent = String(n);
  if (!tbody) return;

  if (!n) {
    tbody.innerHTML = '<tr><td colspan="5" class="empty-state">暂无在线接入设备</td></tr>';
    return;
  }

  tbody.innerHTML = cachedClients.slice(0, 6).map((c, idx) => {
    const speedBps = (Number(c.rx_bps) || 0) + (Number(c.tx_bps) || 0);
    const bypass = Boolean(Number(c.bypass));
    const limit = Number(c.limit_mbps) || 0;
    return `
      <tr>
        <td><b>${escapeHtml(c.name || c.ip || c.mac)}</b></td>
        <td>${escapeHtml(c.iface || 'LAN')}</td>
        <td>${escapeHtml(c.ip || '--')}</td>
        <td><span class="pill green" style="font-size:11px;padding:1px 7px">${escapeHtml(formatSpeed(speedBps))}</span></td>
        <td>
          ${limit > 0 ? `<span class="pill amber" style="font-size:10.5px;padding:1px 6px;margin-right:4px">限 ${limit}M</span>` : ''}
          <button class="btn sm" data-toggle-bypass="${idx}" type="button">${bypass ? '直连绕过' : '走 Clash'}</button>
        </td>
      </tr>`;
  }).join('');

  tbody.querySelectorAll('[data-toggle-bypass]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const c = cachedClients[Number(btn.dataset.toggleBypass)];
      if (!c || !c.ip) return;
      const next = Number(c.bypass) ? 0 : 1;
      btn.disabled = true;
      try {
        await state.cache.write('devices', () => ubus.call('melonair', 'client_bypass_set', { ip: c.ip, bypass: next }));
        if (!btn.isConnected) return;
        c.bypass = next;
        renderClientsTable();
        toast(`${c.name || c.ip} 已切换为 ${next ? '直连绕过 Clash' : '走 Clash 规则分流'}`, 'success');
      } catch (err) {
        toast(`切换分流失败：${err.message}`, 'error');
        btn.disabled = false;
      }
    });
  });
}

async function pollRates(signal) {
  const info = state.sysinfo;
  const dev = info?.data_device || 'sipa_eth0';
  let cur = null;
  try {
    const res = await ubus.call('mu300rates', 'netdev', {}, { suppressAuthPrompt: true });
    if (res?.data) {
      cur = parseProcNetDev(res.data, dev) || parseProcNetDev(res.data, 'rmnet_data0') || parseProcNetDev(res.data, 'wwan0');
    }
  } catch {
    // Fallback to sysinfo.net
    const n = info?.net?.[dev] || info?.net?.mobile;
    if (n) cur = { rx: Number(n.rx) || 0, tx: Number(n.tx) || 0 };
  }

  if (signal.aborted) return;
  const now = Date.now();
  if (cur && prevNet && now > prevNet.ts) {
    const dtSec = (now - prevNet.ts) / 1000;
    const rxBps = Math.max(0, (cur.rx - prevNet.rx) / dtSec);
    const txBps = Math.max(0, (cur.tx - prevNet.tx) / dtSec);
    lastRxBps = rxBps;
    lastTxBps = txBps;
    const dlMbps = (rxBps * 8) / 1_000_000;
    const ulMbps = (txBps * 8) / 1_000_000;

    dlHist.push(+dlMbps.toFixed(2));
    dlHist.shift();
    ulHist.push(+ulMbps.toFixed(2));
    ulHist.shift();

    const dlEl = document.getElementById('ov-live-dl');
    const ulEl = document.getElementById('ov-live-ul');
    const waveBox = document.getElementById('ov-wave-box');
    if (dlEl) dlEl.innerHTML = speedValue('↓', rxBps);
    if (ulEl) ulEl.innerHTML = speedValue('↑', txBps);
    const chart = document.getElementById('ov-chart');
    if (chart) chart.innerHTML = renderWaveSvg(dlHist, [], true);
    if (waveBox) waveBox.innerHTML = renderWaveSvg(dlHist, ulHist);
  }
  if (cur) prevNet = { ...cur, ts: now };
}

async function pollOverviewData(signal) {
  const cache = state.cache;
  const [devices, usageCurrent, verified] = await Promise.all([
    cache.readAfterWrites('devices', signal), cache.readAfterWrites('profiles', signal), refreshTopbar()
  ]);
  if (signal.aborted) return;
  const ready = verified && !cache.simPending;
  const calls = [
    ['melonair', 'clients_list', {}],
    ['mu300vpn', 'status', { exit_ip: '0' }]
  ];
  if (ready) calls.push(['mu300dash', 'sms_list', { page: '1' }], ['mu300dash', 'traffic_get', {}]);
  const [rClients, rVpn, rSms, usage] = await ubus.batch(calls);
  if (signal.aborted) return;
  if (ready && usageCurrent() && usage?.ok) state.cache.usage = usage.data;
  renderUsage(state.cache.usage);
  if (devices() && rClients.ok && rClients.data?.clients) {
    state.cache.devices = rClients.data.clients;
    renderDevices();
  }
  if (rVpn.ok && rVpn.data?.status?.running != null) {
    state.cache.vpn = rVpn.data.status;
    renderVpn();
  }

  // SMS & OTP
  if (ready && rSms.ok && rSms.data) {
    const sms = rSms.data;
    const cachedSmsTotal = Number(sms.total) || 0;
    setSmsUnread(sms.unread || 0);

    const msgs = Array.isArray(sms.msgs) ? sms.msgs.map(smsRecord) : [];
    let foundOtp = null;
    let foundPeer = '';
    for (const m of msgs) {
      if (m.dir === 'out') continue;
      const code = extractOtp(m.preview || m.text || '');
      if (code) {
        foundOtp = code;
        foundPeer = m.peer || '短信验证码';
        break;
      }
    }
    state.cache.smsSummary = { total: cachedSmsTotal, peer: foundPeer, code: foundOtp };
  }
  renderSmsSummary();
}

function renderSmsSummary() {
  const sms = state.cache.smsSummary;
  state.latestOtp = sms?.code || null;
  document.getElementById('ov-q-sms-sub').textContent = sms
    ? `共 ${sms.total} 条 · 未读 ${state.smsUnread} 条` : '查看短信与转发';
  document.getElementById('ov-otp-peer').textContent = sms?.peer || '暂无验证码短信';
  document.getElementById('ov-otp-code').textContent = sms?.code || '------';
  document.getElementById('ov-btn-copy-otp').disabled = !sms?.code;
}

function renderDevices(fromCache = false) {
  // A cached IP can belong to another client by the time the page reopens.
  document.getElementById('ov-clients-body').inert = fromCache;
  state.clients = state.cache.devices.filter(c => c.online);
  renderClientsTable();
}

function renderVpn() {
  // VPN / Clash tile
  const cachedVpn = state.cache.vpn;
  if (cachedVpn) {
    const clashSub = document.getElementById('ov-q-clash-sub');
    if (clashSub) {
      if (cachedVpn.running) {
        clashSub.textContent = `${cachedVpn.profile || cachedVpn.engine || 'Mihomo'} · 运行中`;
        clashSub.style.color = 'var(--brand-dark)';
      } else {
        clashSub.textContent = '未启动';
        clashSub.style.color = 'var(--muted)';
      }
    }
  }
}

function renderUsage(data) {
  const remEl = document.getElementById('ov-rem-traffic');
  if (remEl) {
    const traffic = trafficSummary(data || {});
    if (traffic.remaining != null && traffic.cap > 0) {
      document.getElementById('ov-quota-label').textContent = '剩余流量';
      remEl.textContent = formatBytes(traffic.remaining);
    } else if (traffic.today != null) {
      document.getElementById('ov-quota-label').textContent = '今日流量';
      remEl.textContent = formatBytes(traffic.today);
    } else {
      remEl.textContent = '—';
    }
  }
}

function renderStatus(status, cached = false) {
  const info = status.info || status;
  const sig = status.sig || status.cell;
  const upEl = document.getElementById('ov-uptime');
  if (upEl && info.uptime !== undefined) upEl.textContent = formatUptime(info.uptime);

  const rat = ({ nr: '5G', lte: '4G LTE' })[sig?.sig_src?.toLowerCase()] || '蜂窝数据';
  const band = sig?.sig?.band ? `${rat} ${sig.sig.band}` : rat;
  const topoRat = document.getElementById('ov-topo-rat');
  const topoBand = document.getElementById('ov-topo-band');
  const radioLabel = rat === '蜂窝数据' ? '—' : rat.slice(0, 2);
  if (topoRat) topoRat.textContent = radioLabel;
  document.querySelector('#ov-cell-ico .desktop-only').textContent = radioLabel;
  if (topoBand) topoBand.textContent = band;

  // Cellular row
  const rawOp = status.cell?.operator;
  const opStr = typeof rawOp === 'string'
    ? rawOp
    : (rawOp && typeof rawOp === 'object'
      ? (rawOp.name || rawOp.long || rawOp.short || rawOp.alpha || rawOp.plmn || '')
      : '');
  const operator = opStr || (info.wan?.apn && info.wan.apn !== '(SIM default)' ? info.wan.apn : '') || '移动网络';
  const online = Boolean(info.wan?.up && !info.modem?.data_paused);
  const carrier = document.getElementById('ov-carrier');
  carrier.classList.toggle('online', online);
  const carrierName = sig?.sig_src ? operator.replace(/\s+[45]G$/i, '') : operator;
  carrier.textContent = info.wan?.up == null ? '网络状态未知' : online ? [carrierName, sig?.sig_src && rat].filter(Boolean).join(' · ') : '未联网';
  if (info.model) document.getElementById('ov-device').textContent = info.model;
  const cellName = document.getElementById('ov-cell-name');
  const cellSub = document.getElementById('ov-cell-sub');
  const cellSw = document.getElementById('ov-sw-cell');
  if (cellName) cellName.textContent = `${rat} · ${operator}`;
  if (cellSub) {
    const subParts = [];
    if (sig?.sig?.band) subParts.push(sig.sig.band);
    if (sig?.sig?.rsrp != null) subParts.push(`${sig.sig.rsrp} dBm`);
    if (info.wan?.ip4) subParts.push(info.wan.ip4);
    cellSub.textContent = subParts.join(' · ') || (info.wan?.up == null ? '—' : info.wan.up ? '已连接' : '未连接');
  }
  cellSw.inert = cached || !!state.cache.simPending;
  document.getElementById("ov-sw-wifi").inert = cached;
  paintSwitch(cellSw, info.wan?.up == null ? null : online);

  // Wi-Fi row
  const wifi = info.wifi;
  paintSwitch(document.getElementById('ov-sw-wifi'), wifi?.up);
  document.getElementById('ov-wifi-ssid').textContent = wifi?.ssid || '—';
  const bandName = ({ '2g': '2.4 GHz', '5g': '5 GHz' })[wifi?.band] || wifi?.band;
  const channel = wifi?.channel && `信道 ${wifi.channel}${wifi.width ? ' (' + wifi.width + ')' : ''}`;
  document.getElementById('ov-wifi-sub').textContent = [bandName, wifi?.enc, channel].filter(Boolean).join(' · ') || '—';

  // USB row
  const usbSub = document.getElementById('ov-usb-sub');
  const usbPill = document.getElementById('ov-usb-pill');
  if (info.usblink?.mbps == null) {
    usbSub.textContent = 'USB 协商速率未知';
    usbPill.textContent = '—';
    usbPill.className = 'pill gray';
  } else {
    const mbps = Number(info.usblink.mbps);
    const connected = mbps > 0;
    usbSub.textContent = connected
      ? `${info.usblink.speed || 'USB'} · ${mbps} Mbps`
      : '未检测到 USB 主机连接';
    usbPill.textContent = connected ? '已连接' : '未连接';
    usbPill.className = `pill ${connected ? 'green' : 'gray'}`;
  }

  // Temps & Rings
  const tempSub = document.getElementById('ov-temps-sub');
  const temp = t => t == null ? '—' : Number(t).toFixed(1) + '°C';
  const { cpu, soc, modem, board } = info.temps || {};
  tempSub.textContent = `CPU ${temp(cpu ?? soc)} · 基带 ${temp(modem ?? board)}`;
  renderRings(info, sig);

  // Band quick tile
  const bandSub = document.getElementById('ov-q-band-sub');
  if (bandSub) bandSub.textContent = sig?.sig?.band ? `${sig.sig.band} · ${sig.sig.rsrp ?? '--'} dBm` : '频段未知';
}

const overviewPage = {
  mount(container, { signal }) {
    renderShell(container);
    renderUsage(state.cache.usage);
    renderSmsSummary();
    if (state.status) renderStatus(state.status, true);
    else container.querySelectorAll('[data-op]').forEach(sw => paintSwitch(sw, null));
    if (state.cache.devices) renderDevices(true);
    renderVpn();
    dataPoller = ubus.poll(() => pollOverviewData(signal), 5000, { immediate: true });
    ratePoller = ubus.poll(() => pollRates(signal), 2000, { immediate: true });
  },
  updateStatus: renderStatus,
  resetSession() { this.resetSim(); },
  resetSim() {
    prevNet = null;
    prevCpu = lastRxBps = lastTxBps = null;
    dlHist.fill(0);
    ulHist.fill(0);
  },
  unmount() {
    prevNet = null;
    if (dataPoller) { dataPoller.stop(); dataPoller = null; }
    if (ratePoller) { ratePoller.stop(); ratePoller = null; }
  }
};

registerPage('overview', overviewPage);
export default overviewPage;
