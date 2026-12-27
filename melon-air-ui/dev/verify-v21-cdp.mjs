#!/usr/bin/env node
/**
 * Melon-Air v2.1 Headless Chrome CDP Verification Suite (Node v20 --experimental-websocket)
 * Verifies all 9 v2.1 features end-to-end against dev/mock-ubus-server.mjs.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR || path.join(os.tmpdir(), 'melon-air-v21-cdp');
const PORT = Number(process.env.MOCK_PORT || 18788);
const BASE_URL = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.events = new Map();
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', reject, { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method) {
        const list = this.events.get(msg.method) || [];
        for (const fn of list) fn(msg.params);
      }
    });
  }
  on(method, fn) {
    if (!this.events.has(method)) this.events.set(method, []);
    this.events.get(method).push(fn);
  }
  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }
  async eval(expression) {
    const res = await this.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) {
      throw new Error(`Page eval exception: ${res.exceptionDetails.exception?.description || res.exceptionDetails.text}`);
    }
    return res.result?.value;
  }
  async screenshot(filename) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const fullPath = path.join(SCREENSHOT_DIR, filename);
    fs.writeFileSync(fullPath, Buffer.from(data, 'base64'));
    return fullPath;
  }
  close() { try { this.ws.close(); } catch {} }
}

async function startMockServer() {
  const proc = spawn(process.execPath, [path.join(__dirname, 'mock-ubus-server.mjs'), '--port', String(PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`Mock server start timeout: ${out}`)), 8000);
    proc.stdout.on('data', (d) => {
      out += d.toString();
      if (out.includes('[mock-ubus] Serving')) { clearTimeout(timer); resolve(); }
    });
    proc.stderr.on('data', (d) => { out += d.toString(); });
  });
  return proc;
}

async function startChrome() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'melon-v21-cdp-'));
  const proc = spawn(CHROME_BIN, [
    '--headless=new', '--remote-debugging-port=0', '--window-size=1440,920',
    '--force-device-scale-factor=2', '--no-first-run', '--no-default-browser-check',
    '--disable-gpu', '--disable-background-timer-throttling', `--user-data-dir=${userDataDir}`, 'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });
  const devToolsUrl = await new Promise((resolve, reject) => {
    let err = '';
    const timer = setTimeout(() => reject(new Error(`Chrome start timeout: ${err}`)), 12000);
    proc.stderr.on('data', (d) => {
      err += d.toString();
      const m = err.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) { clearTimeout(timer); resolve(m[1]); }
    });
  });
  const httpBase = devToolsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
  const targets = await (await fetch(`${httpBase}/json/list`)).json();
  return { proc, userDataDir, wsUrl: (targets.find((t) => t.type === 'page') || targets[0]).webSocketDebuggerUrl };
}

async function getMockState() {
  return (await fetch(`${BASE_URL}/__mock/state`)).json();
}

async function checkOverflow(cdp, label, issues) {
  const info = await cdp.eval(`(() => {
    const main = document.querySelector('#main-viewport');
    return {
      innerWidth: window.innerWidth,
      docScrollWidth: document.documentElement.scrollWidth,
      mainScrollWidth: main ? main.scrollWidth : 0,
      mainClientWidth: main ? main.clientWidth : 0
    };
  })()`);
  if (info.docScrollWidth > info.innerWidth + 1 || (info.mainClientWidth > 0 && info.mainScrollWidth > info.mainClientWidth + 1)) {
    issues.push(`Horizontal overflow on ${label}: ${JSON.stringify(info)}`);
  }
}

async function main() {
  fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
  const mockProc = await startMockServer();
  let chrome = null;
  let cdp = null;
  const consoleErrors = [];
  const runtimeExceptions = [];
  const networkFailures = [];
  const checks = [];
  const issues = [];
  const screenshots = [];

  const record = (name, ok, detail = '') => {
    checks.push({ name, ok, detail });
    if (!ok) issues.push(`FAIL [${name}]: ${detail}`);
  };

  try {
    chrome = await startChrome();
    cdp = new CdpClient(chrome.wsUrl);
    await cdp.ready;
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Log.enable');
    await cdp.send('Network.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 2, mobile: false });

    cdp.on('Runtime.exceptionThrown', (p) => runtimeExceptions.push(p.exceptionDetails?.exception?.description || p.exceptionDetails?.text));
    cdp.on('Runtime.consoleAPICalled', (p) => { if (p.type === 'error') consoleErrors.push((p.args || []).map((a) => a.value ?? a.description ?? '').join(' ')); });
    cdp.on('Log.entryAdded', (p) => { if (p.entry?.level === 'error') consoleErrors.push(`[Log] ${p.entry.text}`); });
    cdp.on('Network.responseReceived', (p) => { if (p.response.status >= 400 && !p.response.url.includes('favicon.ico')) networkFailures.push(`${p.response.status} ${p.response.url}`); });

    // 1. Persistent Login (login + reload stays logged in)
    await cdp.send('Page.navigate', { url: `${BASE_URL}/` });
    await sleep(600);
    await cdp.eval(`(() => {
      const call = MelonUbus.call.bind(MelonUbus);
      const gate = new Promise(resolve => { window.releaseStatus = resolve; });
      MelonUbus.call = async (obj, method, ...args) => {
        if (obj === 'mu300dash' && method === 'status') await gate;
        return call(obj, method, ...args);
      };
      document.querySelector('#login-user').value = 'root';
      document.querySelector('#login-pass').value = 'admin';
      document.querySelector('#login-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await sleep(800);
    record('cold_switch_neutral', await cdp.eval(`['#ov-sw-cell','#ov-sw-wifi'].every(id => {
      const sw = document.querySelector(id);
      return sw.disabled && !sw.hasAttribute('aria-checked') && getComputedStyle(sw, '::after').display === 'none';
    })`));
    await cdp.eval('window.releaseStatus()');
    await sleep(300);
    record('cold_switch_ready', await cdp.eval(`['#ov-sw-cell','#ov-sw-wifi'].every(id => {
      const sw = document.querySelector(id);
      return !sw.disabled && sw.getAttribute('aria-checked') === 'true';
    })`));
    const sidStored = await cdp.eval(`Boolean(localStorage.getItem('melon_air_ubus_sid'))`);
    await cdp.send('Page.reload', { ignoreCache: false });
    await sleep(1000);
    const stayedLoggedIn = await cdp.eval(`(() => {
      const el = document.querySelector('#login-overlay');
      return el && (getComputedStyle(el).display === 'none' || el.classList.contains('hidden'));
    })()`);
    record('v21_persistent_login_reload', sidStored && stayedLoggedIn, `localStorage=${sidStored}, stayedLoggedIn=${stayedLoggedIn}`);

    // 2. Built-in SpeedTest modal
    await cdp.eval(`document.querySelector('#ov-q-speedtest').click()`);
    await sleep(400);
    await cdp.eval(`document.querySelector('#st-run-btn').click()`);
    await sleep(600);
    const stInfo = await cdp.eval(`(() => ({
      dl: document.querySelector('#st-dl')?.textContent || '',
      ping: document.querySelector('#st-ping')?.textContent || '',
      histCount: document.querySelectorAll('#st-history > *').length
    }))()`);
    record('v21_speedtest_modal', stInfo.dl.includes('194') && stInfo.histCount >= 2, JSON.stringify(stInfo));
    screenshots.push({ path: await cdp.screenshot('11-speedtest-modal.png'), desc: 'Built-in speedtest modal comparing 5G direct and Clash proxy' });
    await cdp.eval(`document.querySelector('#st-close').click()`);
    await sleep(300);

    // 3 & 4. AI Drawer with diag_snapshot + Controlled Write Confirmation Card
    await cdp.eval(`document.querySelector('#btn-ai').click()`);
    await sleep(400);
    await cdp.eval(`(() => {
      const inp = document.querySelector('#ai-input');
      inp.value = '诊断当前网络并优化信道';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#ai-send').click();
    })()`);
    await sleep(800);
    const hasActionCard = await cdp.eval(`(() => {
      const body = document.querySelector('#ai-body');
      return Boolean(body && body.innerText.includes('信道 149') && [...body.querySelectorAll('button')].some((b) => b.textContent.includes('确认执行')));
    })()`);
    screenshots.push({ path: await cdp.screenshot('12-ai-action-card.png'), desc: 'AI diagnostic drawer with controlled write confirmation card' });
    await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('#ai-body button')].find((b) => b.textContent.includes('确认执行'));
      if (btn) btn.click();
    })()`);
    await sleep(700);
    const chAfterAi = String((await getMockState()).uci.wireless.radio0.channel);
    record('v21_ai_controlled_write_card', hasActionCard && chAfterAi === '149', `hasCard=${hasActionCard}, channelAfter=${chAfterAi}`);
    await cdp.eval(`document.querySelector('#ai-close').click()`);
    await sleep(300);

    // 5, 6, 7. Wi-Fi Password Gen/Copy + Channel Smart Advisor + HelpTip Popover
    await cdp.eval(`document.querySelector('.nav-item[data-page="wifi"]').click()`);
    await sleep(700);
    const pwdInfo = await cdp.eval(`(() => {
      const before = document.querySelector('#wifi-pwd-in').value;
      document.querySelector('#wifi-pwd-gen').click();
      const after = document.querySelector('#wifi-pwd-in').value;
      document.querySelector('#wifi-pwd-copy').click();
      const hasConfusing = /[0O1lI]/.test(after);
      return { changed: before !== after, punctuation: /[^a-zA-Z0-9]/.test(after), len: after.length, hasConfusing };
    })()`);
    record('v21_wifi_pwd_gen_copy', pwdInfo.changed && pwdInfo.punctuation && pwdInfo.len === 12 && !pwdInfo.hasConfusing, JSON.stringify(pwdInfo));

    await cdp.eval(`{
      const sel = document.querySelector('#wifi-ch-in');
      sel.value = 'auto';
      sel.dispatchEvent(new Event('change'));
      document.querySelector('#wifi-btn-scan-ch').click();
    }`);
    await sleep(600);
    const scanInfo = await cdp.eval(`(() => {
      const sel = document.querySelector('#wifi-ch-in');
      const opt = sel.options[sel.selectedIndex];
      return { value: sel.value, text: opt ? opt.textContent : '' };
    })()`);
    record('v21_wifi_channel_scan', scanInfo.value === 'auto' && await cdp.eval(`document.querySelector('#wifi-advice').innerText.includes('149')`), JSON.stringify(scanInfo));
    await cdp.eval("document.querySelector('#wifi-advice button').click()");
    record('wifi_adopt', await cdp.eval("document.querySelector('#wifi-ch-in').value === '149'"));

    // HelpTip popover + AI CTA
    await cdp.eval(`document.querySelector('#page-wifi .help-tip-btn[data-help-key="wifi_channel"]').click()`);
    await sleep(400);
    const helpInfo = await cdp.eval(`(() => {
      const pop = document.querySelector('#help-popover');
      const txt = pop ? pop.innerText : '';
      return { open: Boolean(pop && getComputedStyle(pop).display !== 'none'), hasAiCta: txt.includes('AI') };
    })()`);
    screenshots.push({ path: await cdp.screenshot('13-helptip-wifi.png'), desc: 'Contextual HelpTip popover with AI recommendation button' });
    await cdp.eval(`(() => {
      const pop = document.querySelector('#help-popover');
      const btn = pop ? [...pop.querySelectorAll('button')].find((b) => b.textContent.includes('AI')) : null;
      if (btn) btn.click();
    })()`);
    await sleep(400);
    const aiOpenedFromHelp = await cdp.eval(`document.querySelector('#ai-overlay')?.classList.contains('open') || getComputedStyle(document.querySelector('#ai-overlay')).display !== 'none'`);
    record('v21_helptip_popover_ai', helpInfo.open && helpInfo.hasAiCta && aiOpenedFromHelp, JSON.stringify({ ...helpInfo, aiOpenedFromHelp }));
    await cdp.eval(`document.querySelector('#ai-close').click()`);
    await sleep(300);

    // 8a. Wi-Fi QR Admission Control (Admin UI)
    await cdp.eval(`document.querySelector('#page-wifi .tab-btn[data-tab="clients"]').click()`);
    await sleep(700);
    const portalAdminInfo = await cdp.eval(`(() => ({
      hasPending: (document.querySelector('#wifi-portal-pending')?.innerText || '').includes('小明的 iPhone'),
      hasQr: Boolean(document.querySelector('#wifi-portal-qr svg'))
    }))()`);
    await checkOverflow(cdp, 'wifi:portal-admin', issues);
    screenshots.push({ path: await cdp.screenshot('14-wifi-portal-admin.png'), desc: 'Wi-Fi QR admission control admin queue and QR' });

    // Approve pre-seeded guest
    await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('#wifi-portal-pending button')].find((b) => b.textContent.includes('批准放行'));
      if (btn) btn.click();
    })()`);
    await sleep(600);
    const portalAfterApprove = (await getMockState()).portal;
    record('v21_portal_admin_approve', portalAdminInfo.hasPending && portalAdminInfo.hasQr && portalAfterApprove.approved.some((a) => a.mac === 'cc:22:33:44:55:66'), `approved=${portalAfterApprove.approved.length}`);

    // 9. Clash Stopped / Friendly Empty State
    await cdp.eval(`window.MelonUbus.call('mu300vpn', 'service', { op: 'off' })`);
    await sleep(300);
    await cdp.eval(`document.querySelector('.nav-item[data-page="clash"]').click()`);
    await sleep(800);
    const clashStoppedInfo = await cdp.eval(`(() => {
      const txt = document.querySelector('#page-clash')?.innerText || '';
      return {
        noRawErr: !txt.includes('Failed to reach local Mihomo API'),
        noStuckLoading: !txt.includes('正在加载策略组'),
        hasStartBtn: [...document.querySelectorAll('#page-clash button')].some((b) => b.textContent.includes('启动 Mihomo'))
      };
    })()`);
    await checkOverflow(cdp, 'clash:stopped', issues);
    screenshots.push({ path: await cdp.screenshot('15-clash-stopped-empty.png'), desc: 'Clash friendly stopped empty-state card with start button' });
    await cdp.eval(`(() => {
      const btn = [...document.querySelectorAll('#page-clash button')].find((b) => b.textContent.includes('启动 Mihomo'));
      if (btn) btn.click();
    })()`);
    await sleep(900);
    const clashRestarted = await cdp.eval(`document.querySelectorAll('#clash-nodes .node-card').length >= 4`);
    record('v21_clash_stopped_empty_state', clashStoppedInfo.noRawErr && clashStoppedInfo.noStuckLoading && clashStoppedInfo.hasStartBtn && clashRestarted, JSON.stringify({ ...clashStoppedInfo, clashRestarted }));

    // Regression checks for responsive navigation, errors and late page initialization.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
    const check = async (name, expr) => record(name, await cdp.eval(expr));
    const click = selector => cdp.eval(`document.querySelector('${selector}').click()`);
    const visit = async page => {
      await click(`.nav-item[data-page=${page}]`);
      await sleep(350);
      await checkOverflow(cdp, page, issues);
    };
    // Leave and return with all reads held until after the first two paints.
    const cachedReturn = async (page, selectors, subTab = null) => {
      await check('cached_' + page + (subTab || '') + '_' + selectors[0], `(async () => {
        const read = () => ${JSON.stringify(selectors)}.map(selector => {
          const el = document.querySelector(selector);
          if (el.matches('button.switch, [role=switch]')) {
            if (el.hasAttribute('aria-busy')) return null;
            return el.classList.contains('on');
          }
          if (el.matches('input, select')) return el.value;
          return el.textContent;
        });
        const before = read();
        const post = MelonUbus._post.bind(MelonUbus);
        let resume;
        const pending = new Promise(resolve => { resume = resolve; });
        MelonUbus._post = async (...args) => { await pending; return post(...args); };
        try {
          MelonApp.navigate('${page}' === 'overview' ? 'settings' : 'overview');
          MelonApp.navigate('${page}', ${JSON.stringify(subTab)});
          const matches = () => JSON.stringify(before) === JSON.stringify(read());
          if (before.includes(null) || !matches()) return false;
          const controls = '.page.active :is(#ov-sw-wifi,#ov-sw-cell,#net-wifi,#wifi-portal-sw,#mobile-portal,#mobile-clash,#mobile-led,#clash-ks-sw,#clash-mode-seg,#set-led-sw,#set-cpu-seg,#set-tcp-seg,#sms-btn-new,#sms-fwd-enabled-sw,#sms-fwd-save,#set-ai-enabled)';
          if ([...document.querySelectorAll(controls)].some(el => !el.disabled && !el.closest('[inert]'))) return false;
          if ('${page}' === 'cellular' && (!document.querySelector('#sim-profiles').inert ||
            document.querySelector('#page-cellular').classList.contains('sim-pending') ||
            !document.querySelector('[data-tabpane="cellular:quota"]').inert)) return false;
          if ('${page}' === 'overview' && !document.querySelector('#ov-clients-body').inert) return false;
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          return matches() && !document.querySelector('.page.active').getAnimations({ subtree: true }).some(anim =>
            anim.transitionProperty === 'transform' && anim.effect.target.matches('.switch, .network-switch'));
        } finally {
          MelonUbus._post = post;
          resume();
        }
      })()`);
      await sleep(400);
    };
    await visit('overview');
    await check('mobile_dashboard', `document.querySelector('.device-profile img').naturalWidth > 0 &&
      [...document.querySelectorAll('#page-overview .rate-unit')].filter(e => ['Kbps','Mbps'].includes(e.innerText)).length === 2 &&
      [...document.querySelectorAll('.sidebar .nav-item')].filter(e => e.offsetWidth).length === 5`);
    await check('mobile_header_before_toolbar_change', `(() => {
      const actions = document.querySelector('#header-actions');
      const popover = actions.getAttribute('popover');
      actions.removeAttribute('popover');
      try {
        return getComputedStyle(actions).display === 'none' && document.documentElement.scrollWidth <= innerWidth;
      } finally {
        if (popover !== null) actions.setAttribute('popover', popover);
      }
    })()`);
    await click('#mobile-menu');
    await check('mobile_header_menu_opens', "document.querySelector('#header-actions').matches(':popover-open') && document.querySelector('#btn-theme').offsetWidth > 0");
    await click('#mobile-menu');
    await cachedReturn('overview', ['#ov-sw-wifi', '#ov-sw-cell', '#ov-wifi-ssid', '#ov-usb-pill', '#ov-mobile-count', '#ov-rem-traffic', '#ov-otp-code']);
    await click('#ov-profile');
    await sleep(350);
    await check('network_summary', `location.hash === '#network' &&
      document.querySelector('#net-ssid').innerText === MelonApp.state.sysinfo.wifi.ssid &&
      document.querySelector('#net-signal .net-value').innerText === '-82 dBm'`);
    await checkOverflow(cdp, 'network', issues);
    await cachedReturn('network', ['#net-wifi', '#net-state', '#net-ssid', '#net-clients .net-value']);
    await click('#net-qr');
    await sleep(300);
    await check('network_qr', `document.querySelector('#qr-modal.open svg') !== null`);
    await click('#qr-close');
    await check('network_read_only', `!document.querySelector('button#net-band,button#net-signal,button#net-mode')`);
    await cdp.eval(`MelonUbus.call('melonair', 'portal_submit', { name: '访客测试' })`);
    await click('#net-approval');
    await sleep(350);
    await cachedReturn('wifi', ['#mobile-portal', '#pending-count'], 'approval');
    await check('mobile_pending', `document.querySelector('#pending-list').innerText.includes('访客测试')`);
    await cdp.eval(`document.querySelector('#pending-list select').value = '2'`);
    await check('approval_timestamp', `/\\d{2}:\\d{2}/.test(document.querySelector('#pending-list .m-heading > small').innerText)`);
    await cdp.eval(`{
      const call = MelonUbus.call.bind(MelonUbus);
      MelonUbus.call = async (...args) => {
        const result = await call(...args);
        if (args[1] === 'portal_status') {
          result.pending[0].note = '已更新';
          MelonUbus.call = call;
        }
        return result;
      };
      document.dispatchEvent(new Event('visibilitychange'));
    }`);
    await sleep(300);
    await check('approval_preserves_edits', `document.querySelector('#pending-list select').value === '2' &&
      document.querySelector('#pending-list').innerText.includes('已更新')`);
    await click('#pending-list .allow');
    await sleep(350);
    const approved = (await getMockState()).portal.approved.find(g => g.name === '访客测试');
    record('mobile_approval', !!approved && approved.limit_mbps === 10 && !!approved.bypass && approved.expires_at > 0);
    await cdp.eval(`[...document.querySelectorAll('#approved-list .m-heading')].find(e => e.innerText.includes('访客测试')).querySelector('button').click()`);
    await sleep(300);
    record('mobile_revoke', !(await getMockState()).portal.approved.some(g => g.name === '访客测试'));
    await cdp.eval(`MelonUbus.call('melonair', 'portal_submit', { name: '待拒绝访客' })`);
    await click('#mobile-back');
    await click('#net-approval');
    await sleep(300);
    await click('#pending-list .decline');
    await sleep(300);
    record('mobile_reject', !(await getMockState()).portal.pending.some(g => g.name === '待拒绝访客'));
    await check('mobile_portal_write_then_network_reentry', `(async () => {
      const call = MelonUbus.call.bind(MelonUbus), batch = MelonUbus.batch.bind(MelonUbus);
      const cache = MelonApp.state.cache;
      const before = Number(cache.portal.enabled);
      let release, reads = 0;
      const gate = new Promise(done => { release = done; });
      try {
        MelonUbus.call = async (obj, method, ...args) => {
          if (method === 'portal_toggle') await gate;
          return call(obj, method, ...args);
        };
        MelonUbus.batch = (calls, ...args) => {
          if (calls.some(c => c[1] === 'portal_status')) reads++;
          return batch(calls,...args);
        };
        document.querySelector('#mobile-portal').click();
        MelonApp.navigate('network');
        await new Promise(requestAnimationFrame);
        if (reads || !cache.pendingWrite('portal')) return false;
        release();
        for (let i=0; i<80 && !reads; i++) await new Promise(resolve => setTimeout(resolve,25));
        await new Promise(requestAnimationFrame);
        return reads > 0 && Number(cache.portal.enabled) === 1-before;
      } finally {
        release();
        MelonUbus.call = call;
        MelonUbus.batch = batch;
        await call('melonair','portal_toggle',{enabled:before});
      }
    })()`);
    await click('#net-clients');
    await sleep(350);
    await checkOverflow(cdp, 'mobile clients', issues);
    const initial = await getMockState();
    await check('client_visibility', `document.querySelectorAll('.m-client').length === ${initial.clients.filter(c => c.online).length} &&
      document.querySelector('.m-recent')?.innerText.includes('Idle-Neighbor') &&
      !document.querySelector('#device-list').innerText.includes('Old-Lease')`);
    await cachedReturn('wifi', ['.m-client b'], 'clients');
    await click('.m-client');
    await cdp.eval(`{
      const select = document.querySelector('#client-detail select');
      select.value = '20';
      select.dispatchEvent(new Event('change'));
    }`);
    await sleep(250);
    const first = (await getMockState()).clients[0];
    await click('#client-bypass');
    await sleep(250);
    record('mobile_device_controls', first.limit_mbps === 20 && !!(await getMockState()).clients[0].bypass !== !!first.bypass);
    await cdp.eval(`(async () => {
      const call = MelonUbus.call;
      MelonUbus.call = (obj, method, ...args) => method === 'client_limit_set'
        ? Promise.resolve({ ok: 0, error: 'limit rejected' }) : call.call(MelonUbus, obj, method, ...args);
      const picker = document.querySelector('#client-detail select');
      picker.value = '50';
      picker.dispatchEvent(new Event('change'));
      MelonUbus.call = call;
    })()`);
    await sleep(100);
    await check('mobile_limit_rejected', `document.querySelector('#client-detail select').value === '20' &&
      document.querySelector('#toast-host .error')?.innerText.includes('limit rejected')`);
    await click('#client-block');
    await check('mobile_confirm_block', `document.querySelector('#confirm-modal.open')?.innerText.includes('拉黑')`);
    await click('#confirm-modal');
    await check('cancel_block_backdrop', `!document.querySelector('#client-block').disabled &&
      !document.querySelector('#confirm-modal.open')`);
    await click('#mobile-back');
    await check('mobile_device_back', `document.querySelector('#device-list').offsetWidth > 0`);
    const attemptBlock = async index => {
      await cdp.eval(`document.querySelectorAll('.m-client')[${index}].click()`);
      await click('#client-block');
      await click('#cf-ok');
      await sleep(300);
    };
    for (const [index, message] of [[0, '免审批设备'], [1, '当前管理设备']]) {
      await attemptBlock(index);
      const after = await getMockState();
      record('block_protected_' + index, after.clients[index].online &&
        JSON.stringify(after.uci.wireless) === JSON.stringify(initial.uci.wireless) &&
        await cdp.eval(`document.querySelector('#toast-host').innerText.includes('${message}')`));
      await click('#mobile-back');
    }
    await cdp.eval(`{
      const originalFetch = window.fetch;
      window.fetch = (url, ...rest) => {
        if (url !== '/cgi-bin/melon-air-peer') return originalFetch(url, ...rest);
        window.fetch = originalFetch;
        return Promise.resolve(Response.json({ mac: '' }));
      };
    }`);
    await attemptBlock(2);
    const unresolved = await getMockState();
    record('unknown_peer_safe', unresolved.clients[2].online &&
      JSON.stringify(unresolved.uci.wireless) === JSON.stringify(initial.uci.wireless) &&
      await cdp.eval(`document.querySelector('#toast-host').innerText.includes('无法识别当前管理设备')`));
    await click('#mobile-back');
    await attemptBlock(2);
    await sleep(2700);
    const afterBlock = await getMockState();
    record('mobile_block_success', !afterBlock.clients[2].online &&
      afterBlock.uci.wireless.default_radio0.maclist.includes(initial.clients[2].mac) &&
      await cdp.eval(`document.querySelector('#client-detail').hidden &&
        !document.querySelector('#device-list').innerText.includes('iPad-Air-M2')`));
    await cdp.eval(`[...document.querySelectorAll('.m-client')].find(b => b.innerText.includes('USB-Workstation')).click()`);
    await check('usb_no_wifi_block', `!document.querySelector('#client-block')`);
    await cdp.send('Page.reload');
    await sleep(900);
    await check('restore_clients', `location.hash === '#wifi/clients' && document.querySelector('.m-client').offsetWidth > 0`);
    await visit('sms');
    await check('no_mobile_sim_number', `!document.querySelector('#page-sms .sim-number')`);
    await check('pinned_otp', `document.querySelector('#sms-pin-value').innerText === '849 201' &&
      document.querySelector('#sms-pin-value').dataset.code === '849201'`);
    await click('#sms-pin-open');
    await check('mobile_chat', `document.querySelector('#mobile-back').offsetWidth > 0 &&
      !document.querySelector('.sms-left').offsetWidth && !document.querySelector('#sms-btn-send').offsetWidth`);
    await click('#mobile-back');
    await check('mobile_back', `document.querySelector('.sms-left').offsetWidth > 0`);
    await cdp.eval("MelonApp.navigate('sms','push')");
    await check('mobile_no_forward', `location.hash === '#sms' && !document.querySelector('#sms-fwd-save').offsetWidth`);
    await visit('clash');
    await cachedReturn('clash', ['#mobile-clash', '#service-state', '#proxy-node']);
    await check('mobile_clash_status', `!!document.querySelector('#proxy-node')?.innerText && !document.querySelector('#clash-mode-seg')`);
    for (const [scenario, expected] of [['empty', '0 条'], ['null', '0 条'], ['error', '—'], ['http', '—']]) {
      await cdp.eval(`{
        const batch = MelonUbus.batch.bind(MelonUbus);
        MelonUbus.batch = async (...args) => {
          const results = await batch(...args);
          if (args[0][2]?.[2]?.path === '/connections') {
            MelonUbus.batch = batch;
            if ('${scenario}' === 'error') results[2] = { ok: false };
            else if ('${scenario}' === 'http') {
              results[2].data = { ok: 1, status: 401, data: { message: 'Unauthorized' } };
              results[3].data = { ok: 1, status: 500, data: 'unavailable' };
            } else results[2].data.data.connections = '${scenario}' === 'null' ? null : [];
          }
          return results;
        };
        document.dispatchEvent(new Event('visibilitychange'));
      }`);
      await sleep(300);
      await check('clash_connections_' + scenario, `document.querySelector('#proxy-count').innerText === '${expected}' &&
        ('${scenario}' !== 'http' || ['#proxy-total', '#proxy-down', '#proxy-up'].every(id => document.querySelector(id).innerText === '—')) &&
        !document.querySelector('#toast-host').innerText.includes('length')`);
    }
    for (const running of [false, true]) {
      await click('#mobile-clash');
      await sleep(400);
      record('mobile_clash_' + running, (await getMockState()).vpn.running === running &&
        await cdp.eval(`document.querySelector('#proxy-details').hidden !== ${running}`));
    }
    await visit('settings');
    await cachedReturn('settings', ['#mobile-led', '#device-model']);
    await check('mobile_settings', `!document.querySelector('#set-ai-save') && document.querySelector('#mobile-led').offsetWidth > 0`);
    await click('#mobile-reboot');
    await check('mobile_confirm_reboot', `document.querySelector('#confirm-modal.open')?.innerText.includes('重启')`);
    await click('#cf-cancel');
    await cdp.eval("MelonApp.navigate('cellular', 'lock')");
    await check('mobile_advanced_link', `location.hash === '#network'`);

    // Advanced forms are desktop only.
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 2, mobile: false });
    await sleep(250);
    await visit('settings');
    await cachedReturn('settings', ['#set-led-sw', '#set-led-sub', '#set-ai-enabled', '#set-ai-pill']);
    await visit('wifi');
    await cachedReturn('wifi', ['#wifi-hidden-sw', '#wifi-portal-sw', '#wifi-portal-pill',
      '#wifi-config-note', '#wifi-ssid-in', '#wifi-ch-in', '#wifi-running-ch']);
    await cachedReturn('wifi', ['#wifi-acl-hint', '#wifi-acl-tbody', '#wifi-tab-client-cnt'], 'clients');
    await cachedReturn('wifi', ['#wifi-usb-sub', '#wifi-vine-pill', '#wifi-vine-sub'], 'usb');
    await visit('sms');
    await cachedReturn('sms', ['#sms-conv-list', '#sms-sim-storage', '#sms-tab-unread']);
    await check('sms_empty_list_cached', `(async () => {
      const call = MelonUbus.call;
      try {
        MelonUbus.call = function(obj,method,...args) {
          if (method==='sms_list') return Promise.resolve({ msgs:[], total:0, unread:0 });
          return call.call(this,obj,method,...args);
        };
        MelonApp.navigate('settings');
        MelonApp.navigate('sms');
        await MelonApp.refreshTopbar();
        await new Promise(resolve => requestAnimationFrame(resolve));
        const list = () => document.querySelector('#sms-conv-list').textContent;
        if (!list().includes('未找到匹配')) return false;
        MelonApp.navigate('settings');
        MelonUbus.call = call;
        MelonApp.navigate('sms');
        return list().includes('未找到匹配');
      } finally { MelonUbus.call = call; }
    })()`);
    await sleep(350);
    await check('inbox_does_not_open_first_message', `!document.querySelector('#sms-chat-bubbles .bub') &&
      !document.querySelector('#sms-conv-list .active')`);
    await click('#sms-conv-list .conv-item');
    await sleep(250);
    await check('native_sms_body', `!!document.querySelector('.sms-body')?.innerText &&
      !/direction:|sim index:|status:/.test(document.querySelector('#page-sms').innerText)`);
    await check('inbox_sim_number_masked', `(() => {
      const row = document.querySelector('.sms-left .sim-number');
      return row.offsetWidth > 0 && row.innerText.includes('189 **** 5050') &&
        !row.outerHTML.includes(MelonApp.state.status.cell.msisdn);
    })()`);
    await check('inbox_sim_number_refresh', `(async () => {
      const row = document.querySelector('.sms-left .sim-number');
      const button = row.querySelector('button');
      const initial = MelonApp.state.status;
      const original = MelonUbus.call;
      const refresh = cell => {
        MelonUbus.call = async (o,m,...args) => m === 'status' ? { ...initial, cell } : original.call(MelonUbus,o,m,...args);
        return MelonApp.refreshTopbar({ force: true });
      };
      try {
        button.click();
        await refresh(initial.cell);
        if (!row.innerText.includes(initial.cell.msisdn)) return false;
        await refresh({ msisdn: '13800001234' });
        if (!row.innerText.includes('138 **** 1234')) return false;
        for (const cell of [null, { ident: initial.cell.ident }, { msisdn: 'invalid' }, { ...initial.cell, error: 'offline' }]) {
          await refresh(initial.cell);
          button.click();
          await refresh(cell);
          if (row.offsetWidth || row.querySelector('.num').textContent) return false;
        }
        return true;
      } finally {
        await refresh(initial.cell);
        MelonUbus.call = original;
      }
    })()`);
    await click('.sms-left .sim-number button');
    await click('#page-sms [data-tab=push]');
    await check('inbox_sim_number_remasked', `document.querySelector('.sms-left .sim-number .num').textContent.includes('****')`);
    await cachedReturn('sms', ['#sms-fwd-enabled-sw', '#sms-fwd-calls-sw'], 'push');
    await visit('overview');
    await cachedReturn('overview', ['#ov-sw-cell', '#ov-sw-wifi', '#ov-wifi-ssid', '#ov-cell-sub', '#ov-usb-pill', '#ov-rem-traffic', '#ov-q-sms-sub', '#ov-otp-code']);
    await check('clients_ready_after_refresh', `!document.querySelector('#ov-clients-body').inert`);
    await check('cached_status_refresh', `(async () => {
      const original = MelonUbus.call.bind(MelonUbus);
      const initial = structuredClone(MelonApp.state.status);
      const wifi = () => document.querySelector('#ov-sw-wifi').classList.contains('on');
      const changed = structuredClone(initial);
      changed.info.wifi.up = !initial.info.wifi.up;
      let release;
      try {
        const pending = new Promise(resolve => { release = resolve; });
        MelonUbus.call = (obj, method, ...args) => obj === 'mu300dash' && method === 'status' ? pending : original(obj, method, ...args);
        MelonApp.navigate('settings');
        MelonApp.navigate('overview');
        const warm = wifi() === Boolean(initial.info.wifi.up);
        release(changed);
        await new Promise(resolve => setTimeout(resolve, 50));
        const updated = wifi() === changed.info.wifi.up;
        MelonUbus.call = () => Promise.reject(new Error('offline'));
        await MelonApp.refreshTopbar();
        const kept = wifi() === changed.info.wifi.up;
        let resolveOld;
        MelonUbus.call = (o,m,...args) => m === 'status' ? new Promise(resolve => { resolveOld = resolve; }) : original(o,m,...args);
        const late = MelonApp.refreshTopbar();
        MelonUbus.call = async (o,m,...args) => m === 'status' ? initial : original(o,m,...args);
        await MelonApp.refreshTopbar({ force: true });
        resolveOld(changed);
        await late;
        return warm && updated && kept && wifi() === Boolean(initial.info.wifi.up);
      } finally {
        MelonUbus.call = original;
        await MelonApp.refreshTopbar();
      }
    })()`);
    await visit('clash');
    await cachedReturn('clash', ['#clash-ks-sw', '#clash-status-pill', '#clash-groups', '#clash-nodes', '#clash-proxy-dl']);
    await cachedReturn('clash', ['#clash-sub-list'], 'subs');
    await cachedReturn('clash', ['#clash-rules-tbody', '#clash-conn-cnt', '#clash-conns-tbody'], 'routing');
    await click('#page-clash [data-tab=rules]');
    await sleep(300);
    await cachedReturn('clash', ['#clash-logs-pre', '#clash-bypass-list'], 'rules');
    await click('#page-clash [data-tab=routing]');
    await cdp.eval("document.querySelector('#clash-custom-payload').value = 'check.example'");
    await click('#clash-btn-add-rule');
    await sleep(300);
    await check('rule_rejection', `document.querySelector('#toast-host .error')?.innerText.includes('不支持') &&
      document.querySelector('#clash-custom-payload').value === 'check.example' &&
      !document.querySelector('#clash-rules-tbody').innerText.includes('check.example')`);
    await check('toast_click_through', `getComputedStyle(document.querySelector('.toast-pill')).pointerEvents === 'none'`);

    await visit('wifi');
    await click('#page-wifi [data-tab=clients]');
    await check('desktop_readonly_clients', `document.querySelectorAll('#wifi-clients-tbody .wifi-kick-btn').length ===
      document.querySelectorAll('#wifi-clients-tbody .wifi-qos-sel').length - 1 &&
      document.querySelector('#wifi-clients-tbody').innerText.includes('在线状态待确认')`);
    await cdp.eval(`{
      const call = MelonUbus.call.bind(MelonUbus);
      window.unsafeCalls = [];
      MelonUbus.call = async (obj, method, ...args) => {
        if (['set', 'commit', 'apply', 'del_client'].includes(method)) window.unsafeCalls.push(method);
        const data = await call(obj, method, ...args);
        if (obj === 'uci' && method === 'get') data.values.default_radio0.macfilter = 'allow';
        return data;
      };
      window.restoreCall = () => { MelonUbus.call = call; };
    }`);
    await click('.wifi-kick-btn');
    await click('#cf-ok');
    await sleep(300);
    await check('desktop_whitelist_safe', `!window.unsafeCalls.length && document.querySelector('#toast-host').innerText.includes('白名单')`);
    await cdp.eval('window.restoreCall()');
    await click('#wifi-acl-seg [data-acl=whitelist]');
    await sleep(300);
    await check('manual_whitelist_lockout', `document.querySelector('#wifi-acl-seg [data-acl=blacklist]').classList.contains('active') &&
      document.querySelector('#toast-host').innerText.includes('当前管理设备')`);

    // The original button is replaced by a poll while the confirmation is open.
    await cdp.eval(`{
      const call = MelonUbus.call.bind(MelonUbus);
      window.originalButton = [...document.querySelectorAll('.wifi-kick-btn')].at(-1);
      window.originalButton.click();
      MelonUbus.call = async (obj, method, ...args) => {
        if (method === 'del_client') throw new Error('deauth failed');
        const result = await call(obj, method, ...args);
        if (method === 'clients_list') result.clients.reverse();
        return result;
      };
      window.restoreCall = () => { MelonUbus.call = call; };
      document.dispatchEvent(new Event('visibilitychange'));
    }`);
    await sleep(300);
    await check('replaced_during_confirm', `!originalButton.isConnected && !!document.querySelector('#confirm-modal.open')`);
    await click('#cf-ok');
    await sleep(3000);
    await check('desktop_block_after_rebuild', `document.querySelector('#wifi-acl-tbody').innerText.includes(originalButton.dataset.mac.toUpperCase()) &&
      document.querySelector('#toast-host').innerText.includes('断开连接失败')`);
    await cdp.eval('window.restoreCall()');

    for (const [page, method, selector] of [['settings', 'sysinfo', '#set-temp-pill'], ['overview', 'clients_list', '#ov-mobile-count']]) {
      await check('late_response_' + page, `(async () => {
        const batch = MelonUbus.batch.bind(MelonUbus);
        let release;
        MelonUbus.batch = (calls, ...rest) => {
          if (calls[0][1] !== '${method}' || calls.length < 3) return batch(calls, ...rest);
          MelonUbus.batch = batch;
          return new Promise(resolve => { release = resolve; });
        };
        MelonApp.navigate('${page}');
        for (let i = 0; i < 80 && !release; i++) await new Promise(resolve => setTimeout(resolve, 25));
        if (!release) { MelonUbus.batch = batch; return false; }
        MelonApp.navigate('wifi');
        MelonApp.navigate('${page}');
        await new Promise(resolve => setTimeout(resolve, 300));
        const el = document.querySelector('${selector}');
        el.textContent = 'fresh';
        release([{ ok: true, data: { temps: { cpu: 77 }, clients: [] } }, { ok: true, data: { clients: [] } },
          { ok: false }, { ok: false }, { ok: false }, { ok: false }]);
        await new Promise(resolve => setTimeout(resolve, 30));
        return el.textContent === 'fresh';
      })()`);
    }
    // Reproduce the F50's unset country and a missing credential without changing the mock device.
    await cdp.eval(`{
      window.originalUci = MelonUbus.call;
      window.uciWrites = [];
      const edited = {};
      MelonUbus.call = async function(obj, method, params, ...rest) {
        if (method === 'changes') return {changes:{}};
        if (method === 'get_status') return {status:'ENABLED', ssid:edited.ssid || 'Test AP', channel:153};
        if (method === 'set' && params.section === 'hotspot') Object.assign(edited, params.values);
        if (obj !== 'uci' || params?.config === 'network') return originalUci.call(this, obj, method, params, ...rest);
        if (method !== 'get') { uciWrites.push({method, params}); return {}; }
        return { values: {
          other: { '.type': 'wifi-device', country: 'US', band: '2g', channel: '6' },
          radio1: { '.type': 'wifi-device', band: '5g', channel: '153', htmode: 'VHT40', country: window.testCountry },
          hotspot: { '.type': 'wifi-iface', device: 'radio1', mode: 'ap', ssid: 'Test AP', encryption: 'psk2', key: window.fixtureKey, ...edited }
        }};
      };
    }`);
    await visit('wifi');
    await check('missing_country_is_not_china', `document.querySelector('#wifi-country-in').value === '' &&
      document.querySelector('#wifi-config-note').textContent.includes('未配置') &&
      !document.querySelector('#wifi-qr-box svg') && document.querySelector('#wifi-ch-in').value === '153'`);
    await click('#wifi-btn-save');
    await check('incomplete_radio_no_write', 'uciWrites.length === 0');
    await cdp.eval("document.querySelector('#wifi-country-in').value = window.testCountry = 'CN'");
    await click('#wifi-btn-save');
    await sleep(2900);
    await check('country_only_write', `uciWrites.map(w => w.method).join(',') === 'set,apply,confirm' && uciWrites[1].params.rollback === true &&
      uciWrites[0].params.section === 'radio1' && JSON.stringify(uciWrites[0].params.values) === '{"country":"CN"}' &&
      !('key' in MelonApp.state.cache.hotspot)`);
    await cdp.eval('uciWrites.length = 0');
    await click('#wifi-btn-save');
    await check('unchanged_hotspot_no_write', 'uciWrites.length === 0');
    await cdp.eval("document.querySelector('#wifi-ssid-in').value = 'Renamed'");
    await click('#wifi-btn-save');
    await sleep(2900);
    await check('rename_preserves_security', `uciWrites.length === 3 && uciWrites[0].params.section === 'hotspot' &&
      JSON.stringify(uciWrites[0].params.values) === '{"ssid":"Renamed"}'`);
    await visit('settings');
    await cdp.eval("window.testCountry = 'DE'; window.fixtureKey = 'fixture-key'; uciWrites.length = 0");
    await visit('wifi');
    await check('country_outside_presets', "document.querySelector('#wifi-country-in').value === 'DE'");
    await cdp.eval("document.querySelector('#wifi-pwd-in').value = ''");
    await click('#wifi-btn-save');
    await check('open_network_requires_confirmation', "!!document.querySelector('#confirm-modal.open') && uciWrites.length === 0");
    await click('#cf-cancel');
    await check('cancel_open_network_no_write', "uciWrites.length === 0");
    await click('#wifi-btn-save');
    await click('#cf-ok');
    await sleep(2900);
    await check('explicit_open_network', `uciWrites.length === 3 && uciWrites[0].params.section === 'hotspot' &&
      uciWrites[0].params.values.encryption === 'none' && uciWrites[0].params.values.key === ''`);
    await visit('overview');
    await cdp.eval(`MelonUbus.call = async function(obj, method, ...args) {
      if (obj === 'uci' && method === 'get') throw new Error('wireless unavailable');
      if (method === 'forward_get') return {ok:1, enabled:1};
      return originalUci.call(this, obj, method, ...args);
    }`);
    await visit('wifi');
    await check('failed_wireless_read_is_readonly', `document.querySelector('#wifi-country-in').value === 'DE' &&
      document.querySelector('#wifi-btn-save').disabled && document.querySelector('#wifi-acl-card').inert`);
    await visit('sms');
    await check('incomplete_forward_is_readonly', `document.querySelector('#sms-fwd-save').disabled &&
      document.querySelector('.push-col-l').inert`);
    await visit('overview');
    // The installed F50 firmware has forwarding but no missed-call field.
    await cdp.eval(`{
      MelonUbus.call = async function(obj, method, params, ...rest) {
        if (method === 'forward_get') return {ok:1, enabled:1, email:1, sms:0, webhook:0, telegram:0};
        if (method === 'forward_set') { window.legacyForwardPatch = params; return {ok:1}; }
        return originalUci.call(this, obj, method, params, ...rest);
      };
    }`);
    await visit('sms');
    await click('#page-sms [data-tab=push]');
    await check('forward_without_calls_is_editable', `!document.querySelector('.push-col-l').inert &&
      !document.querySelector('#sms-fwd-save').disabled && document.querySelector('#sms-fwd-enabled-sw').offsetWidth > 0 &&
      !document.querySelector('#sms-fwd-calls-sw').offsetWidth`);
    await click('#sms-fwd-save');
    await check('forward_without_calls_omits_unsupported_flag', `!('calls' in legacyForwardPatch) &&
      legacyForwardPatch.email === '1' && legacyForwardPatch.webhook === '0'`);
    await visit('overview');
    await cdp.eval(`{
      window.smsAttempts = 0;
      window.receipts = 0;
      const saved = {ok:1, enabled:1, calls:0, email:1, sms:0, webhook:0, telegram:0,
        webhook_body:'saved', webhook_format:'text', template:'email template'};
      MelonUbus.call = async function(obj, method, params, ...rest) {
        if (method === 'forward_get') return {...saved};
        if (method === 'forward_set') { window.forwardPatch = params; return {ok:1}; }
        if (method === 'sms_send') { smsAttempts++; return {ok:1,started:1}; }
        if (method === 'sms_job') {
          if (++receipts === 1) throw new Error('temporary failure');
          if (receipts === 2) return {running:1};
          if (receipts === 3) return {done:1, ok:1};
          return receipts < 8 ? {running:1} : {done:1, ok:1};
        }
        return originalUci.call(this, obj, method, params, ...rest);
      };
    }`);
    await visit('sms');
    await click('#page-sms [data-tab=push]');
    await check('forward_calls_explicit_zero_visible', `document.querySelector('#sms-fwd-calls-sw').offsetWidth > 0 &&
      document.querySelector('#sms-fwd-calls-sw').getAttribute('aria-checked') === 'false'`);
    await click('#sms-fwd-calls-sw');
    await click('#sms-fwd-save');
    await sleep(100);
    await check('email_only_forward_preserved', `forwardPatch.calls === '1' && forwardPatch.email === '1' &&
      forwardPatch.webhook === '0' && forwardPatch.telegram === '0' && forwardPatch.webhook_body === 'saved' &&
      forwardPatch.webhook_format === 'text' && forwardPatch.template === 'email template'`);
    await click('#page-sms [data-tab=inbox]');
    await click('#sms-btn-new');
    await cdp.eval("document.querySelector('#sms-new-peer-in').value='10010'; document.querySelector('#sms-compose-input').value='test'");
    await click('#sms-btn-send');
    await sleep(1000);
    await check('sms_query_after_transport_error', `document.querySelector('#sms-btn-send').innerText.includes('查询') &&
      document.querySelector('#sms-compose-input').value === 'test'`);
    await cdp.eval(`{
      const btn = document.querySelector('#sms-btn-send');
      btn.click();
      btn.click();
    }`);
    await check('sms_query_double_click', `smsAttempts === 1 && receipts === 2 &&
      !document.querySelector('#sms-btn-send').disabled && document.querySelector('#sms-btn-send').innerText.includes('查询')`);
    await click('#sms-btn-send');
    await sleep(250);
    await check('sms_query_never_resends', 'smsAttempts === 1 && receipts === 3');
    await cdp.eval("document.querySelector('#sms-compose-input').value='second'");
    await click('#sms-btn-send');
    await sleep(4300);
    await check('sms_slow_job_completes', `smsAttempts === 2 && receipts === 8 && !document.querySelector('#sms-compose-input').value`);
    await cdp.eval('MelonUbus.call = originalUci');
    await visit('cellular');
    await click('#page-cellular [data-tab=lock]');
    await check('native_lock_shape', `document.querySelector('#cell-mode-seg .active')?.dataset.mode === 'sa' &&
      document.querySelector('#cell-band-chips [data-band=n41]').classList.contains('active')`);
    await cdp.eval(`{
      window.originalBatch = MelonUbus.batch;
      window.savedMode = 'rndis';
      MelonUbus.batch = async function(calls, ...rest) {
        const results = await originalBatch.call(this, calls, ...rest);
        calls.forEach(([, method], i) => {
          const data = { traffic_get: { cap: { bytes: 1610612736, warn: 80 }, cycle: { used: 0 }, reset_day: 31 },
            sysinfo: {}, usb_get: {net_current:'ecm', net_mode:savedMode, net_scope:'once', net_auto:0, net_available:1}, led_get: {},
            lock_get: {mode:{label:'auto'}, nr:{locked:''}, lte:{locked:''}}, ttl_get: {enabled:1} }[method];
          if (data) results[i] = { ok:true, data };
          if (method === 'ai_config_get') results[i] = {ok:false, error:new Error('unavailable')};
        });
        return results;
      };
      delete MelonApp.state.cache.ledTimeout;
    }`);
    await visit('settings');
    await check('partial_settings_no_false_off', `document.querySelector('#set-led-sw').disabled &&
      document.querySelector('#set-ai-save').disabled && document.querySelector('#set-ai-card').inert`);
    await visit('wifi');
    await check('usb_policy_not_current', `document.querySelector('#wifi-usb-seg .active')?.dataset.proto === 'rndis' && document.querySelector('#wifi-usb-sub').textContent.includes('当前 ECM') &&
      !document.querySelector('#wifi-usb-sub').textContent.includes('480') &&
      document.querySelector('#wifi-usb-sub').textContent.includes('RNDIS')`);
    await click('#page-wifi [data-tab=usb]');
    await sleep(200);
    await cdp.eval(`{
      window.usbWrites = [];
      MelonUbus.call = async function(obj, method, params, ...rest) {
        if (method === 'usb_set') { usbWrites.push(params); savedMode = params.value; return {ok:1}; }
        return originalUci.call(this, obj, method, params, ...rest);
      };
    }`);
    await click('#wifi-usb-seg [data-proto=ncm]');
    await click('#wifi-usb-seg [data-proto=ecm]');
    await click('#cf-ok');
    await sleep(200);
    await check('usb_save_preserves_boot_policy', `usbWrites.length === 1 && usbWrites[0].value === 'ncm' &&
      usbWrites[0].scope === 'once' && usbWrites[0].auto === '0' &&
      document.querySelector('#wifi-usb-seg .active').dataset.proto === 'ncm'`);
    await cdp.eval('MelonUbus.call = originalUci');
    await visit('cellular');
    await check('auto_clears_stale_bands', `document.querySelector('#cell-mode-seg .active')?.dataset.mode === 'auto' &&
      !document.querySelector('#cell-band-chips .active') && !document.querySelector('#cell-ttl-seg .active')`);
    await check('quota_native_shape', `document.querySelector('#cell-cap-in').value === '1.5' &&
      document.querySelector('#cell-day-in').value === '31'`);
    await cdp.eval(`{
      window.quotaWrites = [];
      MelonUbus.batch = async function(calls, ...rest) {
        if (calls[0][1] !== 'traffic_set') return originalBatch.call(this, calls, ...rest);
        quotaWrites.push(...calls.map(c => c[2]));
        return calls.map(() => ({ok:true, data:{ok:1}}));
      };
      document.querySelector('#cell-warn-in').value = 90;
      document.querySelector('#cell-btn-save-quota').click();
    }`);
    await sleep(150);
    await check('quota_no_unrelated_write', `quotaWrites.length === 1 && quotaWrites[0].op === 'warn' && quotaWrites[0].value === '90'`);
    await cdp.eval(`{
      window.reads = 0;
      window.updates = [];
      MelonUbus.call = async function(obj, method, ...rest) {
        if (method === 'traffic_get') {
          reads++;
          return { cap: {bytes: 2147483648, warn: 85}, reset_day: 31 };
        }
        return originalUci.call(this, obj, method, ...rest);
      };
      MelonUbus.batch = async function(calls, ...args) {
        if (calls[0][1] !== 'traffic_set') return originalBatch.call(this, calls, ...args);
        updates.push(calls.map(c => c[2].op));
        if (updates.length === 2) throw new Error('disconnected');
        return calls.map(c => c[2].op === 'reset_day' ? {ok:false, error:new Error('refused')} : {ok:true});
      };
      document.querySelector('#cell-cap-in').value = '2.0';
      document.querySelector('#cell-day-in').value = 18;
      document.querySelector('#cell-warn-in').value = 85;
      document.querySelector('#cell-btn-save-quota').click();
    }`);
    await sleep(150);
    await check('quota_partial_reconcile', `reads === 1 && document.querySelector('#cell-cap-in').value === '2' &&
      document.querySelector('#cell-day-in').value === '18' && document.querySelector('#cell-day-in').defaultValue === '31' &&
      document.querySelector('#toast-host').innerText.includes('重置日（refused）')`);
    await click('#cell-btn-save-quota');
    await sleep(150);
    await check('quota_retry_only_missing', `updates[1].join(',') === 'reset_day' && reads === 2 &&
      document.querySelector('#cell-day-in').value === '18'`);
    await cdp.eval('MelonUbus.call = originalUci');
    await cdp.eval('MelonUbus.batch = originalBatch');
    await visit('cellular');
    await click('#page-cellular [data-tab=quota]');
    await check('quota_sim_number_toggle', `(() => {
      const row = document.querySelector('.quota-summary .sim-number');
      const button = row.querySelector('button');
      if (!row.offsetWidth || !row.innerText.includes('189 **** 5050')) return false;
      button.click();
      if (!row.innerText.includes(MelonApp.state.status.cell.msisdn)) return false;
      button.click();
      return row.innerText.includes('189 **** 5050');
    })()`);
    await cdp.eval(`{
      window.apnWrites = [];
      MelonUbus.call = async function(obj, method, params, ...rest) {
        if (obj === 'uci' && method === 'get' && params.config === 'network') return {values:{apn:'same'}};
        if (obj === 'uci' && method === 'set') apnWrites.push(params);
        return originalUci.call(this, obj, method, params, ...rest);
      };
      document.querySelector('#cell-apn-in').value = 'same';
      document.querySelector('#cell-btn-save-apn').click();
    }`);
    await sleep(200);
    await check('unchanged_apn_no_stage', `!apnWrites.length && document.querySelector('#toast-host').innerText.includes('APN 没有变化')`);
    await cdp.eval(`{
      const base = MelonUbus.call;
      window.rebinds = [];
      window.simWaiting = true;
      MelonUbus.call = function(obj, method, params, ...rest) {
        if (method === 'sim_profiles') return Promise.resolve({enabled:true,pending:simWaiting,current:{id:'test-current'}});
        if (method === 'sim_apn') { rebinds.push(params); return Promise.resolve({ok:1}); }
        return base.call(this,obj,method,params,...rest);
      };
    }`);
    await click('#cell-btn-save-apn');
    await sleep(180);
    await check('pending_apn_guard', `!rebinds.length && !apnWrites.length && document.querySelector('#toast-host').innerText.includes('未就绪')`);
    await cdp.eval('simWaiting=false');
    await click('#cell-btn-save-apn');
    await sleep(180);
    await check('same_apn_rebind', `rebinds.length===1 && rebinds[0].id==='test-current' && rebinds[0].apn==='same' && !apnWrites.length`);
    await cdp.eval('MelonUbus.call = originalUci');
    await cdp.eval(`{
      const call = MelonUbus.call.bind(MelonUbus);
      MelonUbus.call = (obj, method, ...args) => obj === 'uci' && method === 'apply'
        ? Promise.reject(new Error('apply rejected')) : call(obj, method, ...args);
      document.querySelector('#cell-apn-in').value = 'testapn';
    }`);
    for (const [page, selector] of [['cellular', '#cell-btn-save-apn'], ['wifi', '#wifi-btn-save']]) {
      if (page === 'wifi') {
        await visit('wifi');
        await cdp.eval("document.querySelector('#wifi-ssid-in').value = 'Edited hotspot'");
      }
      await click(selector);
      await sleep(300);
      await check(page + '_apply_error', `document.querySelector('#toast-host .error')?.innerText.includes('apply rejected')`);
    }
    await click('#page-wifi [data-tab=clients]');
    await visit('settings');
    await visit('cellular');
    await cdp.eval(`{
      window.preOverviewCall=MelonUbus.call;
      window.preOverviewBatch=MelonUbus.batch;
      window.pendingSensitiveReads=0;
      MelonUbus.batch=function(calls,...args){
        if(calls.some(c=>c[1]==='sms_list' || c[1]==='traffic_get')) pendingSensitiveReads++;
        return preOverviewBatch.call(this,calls,...args);
      };
      MelonUbus.call=async function(o,m,p,...args){
        if(m==='sim_profiles' && p.brief==='1'){
          window.sawPending=true;
          return {enabled:true,pending:true};
        }
        return preOverviewCall.call(this,o,m,p,...args);
      };
    }`);
    await visit('overview');
    await check('pending_overview_hides_previous_traffic', `window.sawPending && !pendingSensitiveReads && !MelonApp.state.cache.profiles && !MelonApp.state.cache.usage && document.querySelector('#ov-rem-traffic').innerText==='—'`);
    await cdp.eval('MelonUbus.call=preOverviewCall; MelonUbus.batch=preOverviewBatch');
    await visit('cellular');
    await visit('overview');
    await check('ready_overview_recovers', `document.querySelector('#ov-rem-traffic').innerText.includes('GB')`);
    await visit('cellular');
    await cachedReturn('cellular', ['#sim-profiles']);
    await cachedReturn('cellular', ['#cell-quota-used-lbl', '#cell-day-in', '#cell-ttl-pill'], 'quota');
    await cachedReturn('cellular', ['#cell-lock-hint', '#cell-band-chips'], 'lock');
    await cachedReturn('cellular', ['#cell-neigh-tbody'], 'neigh');
    await cachedReturn('cellular', ['#sim-profiles'], 'sim');
    await check('profiles_home', `!!document.querySelector('#sim-profiles [data-action=enable]')?.offsetWidth &&
      !document.querySelector('#cell-band-chips [data-band=n79]')`);
    await cdp.eval(`{
      window.beforeSim = MelonUbus.call;
      window.waitingForSim = true;
      MelonUbus.call = function(obj,method,...rest) {
        if (method==='sim_profiles' && waitingForSim) return Promise.resolve({enabled:true,pending:true,current:null,history:[],warning:'正在识别'});
        return beforeSim.call(this,obj,method,...rest);
      };
    }`);
    await cdp.eval("document.querySelector('#cell-apn-in').value='previous-card'; document.querySelector('#cell-day-in').value='15'");
    await click('#sim-profiles [data-action=refresh]');
    await sleep(150);
    await check('no_previous_quota_during_swap', `document.querySelector('#page-cellular').classList.contains('sim-pending') &&
      document.querySelector('[data-tabpane="cellular:quota"]').inert && !document.querySelector('.sim-hero') &&
      !document.querySelector('#cell-apn-in').value && !document.querySelector('#cell-day-in').value &&
      !document.querySelector('#cell-band-chips').children.length && document.querySelector('.quota-summary .sim-number').hidden`);
    await cdp.eval('MelonUbus.call=beforeSim');
    await click('#sim-profiles [data-action=refresh]');
    await sleep(400);
    await check('sim_ready_again', `!document.querySelector('[data-tabpane="cellular:quota"]').inert && !!document.querySelector('.sim-hero')`);
    await click('#sim-profiles [data-action=enable]');
    await click('#cf-ok');
    await sleep(250);
    await click('#sim-profiles [data-action=edit]');
    await check('profile_phone_private', `document.querySelector('#sim-profiles [name=phone]').type === 'password'`);
    await cdp.eval(`{
      document.querySelector('#sim-profiles [name=alias]').value = '常用卡';
      document.querySelector('#sim-profiles [name=phone]').value = '13500001111';
      document.querySelector('#sim-profiles form').requestSubmit();
    }`);
    await sleep(250);
    await cachedReturn('cellular', ['#sim-profiles'], 'sim');
    await check('profile_renamed', `document.querySelector('.sim-hero').innerText.includes('常用卡')`);
    await check('cached_manual_sim_number', `(async () => {
      const call = MelonUbus.call;
      let release;
      try {
        MelonApp.navigate('settings');
        MelonUbus.call = function(obj,method,...args) {
          if (method==='sim_profiles') return new Promise(resolve => {
            release = () => resolve(call.call(this,obj,method,...args));
          });
          return call.call(this,obj,method,...args);
        };
        MelonApp.navigate('cellular','quota');
        const row = document.querySelector('.quota-summary .sim-number');
        const button = row.querySelector('button');
        const masked = button.disabled && row.innerText.includes('135 **** 1111') &&
          !row.outerHTML.includes('13500001111') && !JSON.stringify(MelonApp.state.cache.profiles).includes('13500001111');
        await Promise.resolve();
        release();
        await new Promise(resolve => setTimeout(resolve, 300));
        return masked && !button.disabled && row.innerText.includes('135 **** 1111');
      } finally { MelonUbus.call = call; }
    })()`);
    await click('#page-cellular [data-tab=sim]');
    await sleep(250);
    await check('sim_refresh_latest_wins', `(async () => {
      const call = MelonUbus.call;
      let release;
      try {
        MelonUbus.call = function(obj, method, ...args) {
          if (method === 'sim_profiles' && !release) return new Promise(resolve => { release = resolve; });
          return call.call(this,obj,method,...args);
        };
        const refresh = () => document.querySelector('#sim-profiles [data-action=refresh]').click();
        refresh();
        refresh();
        await Promise.resolve();
        release({enabled:true,pending:true,current:null,history:[]});
        await new Promise(resolve => setTimeout(resolve, 300));
        return document.querySelector('.sim-hero')?.innerText.includes('常用卡') &&
          !document.querySelector('#page-cellular').classList.contains('sim-pending');
      } finally { MelonUbus.call = call; }
    })()`);
    await check('sim_cache_is_masked', `!JSON.stringify(MelonApp.state.cache.profiles).includes('18900005050') &&
      !JSON.stringify(MelonApp.state.cache.profiles).includes('13800001234')`);
    await check('sim_swap_ignores_old_responses', `(async () => {
      const call = MelonUbus.call, batch = MelonUbus.batch;
      const host = () => document.querySelector('#sim-profiles');
      const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
      const swap = { enabled:true, pending:false, current:{id:'test-B', alias:'测试卡 B'}, history:[] };
      const cache = MelonApp.state.cache;
      let oldReply, newDetails;
      try {
        MelonUbus.call = function(obj, method, ...args) {
          if (method !== 'sim_profiles') return call.call(this, obj, method, ...args);
          if (!oldReply) return new Promise(resolve => { oldReply = resolve; });
          return Promise.resolve(swap);
        };
        MelonUbus.batch = function(calls, ...args) {
          if (!calls.some(([,method]) => method === 'lock_get')) return batch.call(this,calls,...args);
          return new Promise(resolve => {
            newDetails = () => resolve(calls.map(([,method]) => ({
              ok:true, data:method === 'traffic_get' ? {cycle:{used:2097152}, cap:{bytes:0}} : {}
            })));
          });
        };
        MelonApp.navigate('settings');
        MelonApp.navigate('cellular');
        if (!host().inert || !host().innerText.includes('常用卡')) return false;
        await frame();
        if (!oldReply) return false;
        MelonApp.navigate('settings');
        MelonApp.navigate('cellular');
        await frame();
        if (!newDetails || cache.usage || cache.profiles || !host().inert ||
            !host().innerText.includes('测试卡 B') || host().innerText.includes('常用卡') ||
            !document.querySelector('[data-tabpane="cellular:quota"]').inert) return false;
        newDetails();
        await frame();
        oldReply({enabled:true,pending:false,current:{id:'test-current',alias:'旧请求'},history:[]});
        await frame();
        return !host().inert && cache.profiles.current.id === 'test-B' && cache.usage.cycle.used === 2097152 &&
          host().innerText.includes('测试卡 B') && !host().innerText.includes('旧请求');
      } finally {
        MelonUbus.call = call;
        MelonUbus.batch = batch;
      }
    })()`);
    await check('sim_error_drops_snapshot', `(async () => {
      const call = MelonUbus.call;
      try {
        MelonUbus.call = function(obj,method,...args) {
          return method === 'sim_profiles' ? Promise.reject(new Error('offline')) : call.call(this,obj,method,...args);
        };
        document.querySelector('#sim-profiles [data-action=refresh]').click();
        await new Promise(resolve => requestAnimationFrame(resolve));
        return !MelonApp.state.cache.profiles && !MelonApp.state.cache.usage &&
          !document.querySelector('.sim-hero') && !!document.querySelector('#sim-profiles [data-action=refresh]') &&
          document.querySelector('#page-cellular').classList.contains('sim-pending');
      } finally { MelonUbus.call = call; }
    })()`);
    await click('#sim-profiles [data-action=refresh]');
    await sleep(350);
    await check('sim_retry_recovers', `document.querySelector('.sim-hero').innerText.includes('常用卡') &&
      !document.querySelector('#sim-profiles').inert`);
    await click('#sim-profiles [data-action=history]');
    await check('profile_history', `document.querySelector('#sim-profiles [name=gib]').value === '80'`);
    await click('#sim-profiles [data-action=delete]');
    await click('#cf-cancel');
    await click('#sim-profiles [data-action=cancel]');
    await click('#sim-profiles [data-action=quota]');
    await check('profile_quota', `location.hash === '#cellular/quota' && !!document.querySelector('#cell-cut-in').offsetWidth`);
    // Deterministic RPC interleavings on the local mock. Always restore transport hooks.
    const cacheCheck = (name, scenario) => check(name, `(async () => {
      const q = selector => document.querySelector(selector);
      const nav = MelonApp.navigate, cache = MelonApp.state.cache;
      const call = MelonUbus.call.bind(MelonUbus), batch = MelonUbus.batch.bind(MelonUbus);
      const wait = async predicate => {
        for (let i=0; i<80; i++) {
          if (predicate()) return;
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        throw new Error('Timeout in ${name}');
      };
      let release;
      try { ${scenario} }
      finally { MelonUbus.call = call; MelonUbus.batch = batch; release?.(); }
    })()`);
    await cacheCheck('cellular_subtabs_preserve_unsaved_drafts', `
      let reads = 0;
      MelonUbus.batch = async (calls,...args) => {
        const result = await batch(calls,...args);
        if (calls.some(c => c[1] === 'lock_get')) reads++;
        return result;
      };
      const apn = q('#cell-apn-in');
      apn.value = 'local-draft';
      nav('cellular','lock');
      await wait(() => reads === 1);
      const chip = q('#cell-band-chips button');
      const band = chip.dataset.band;
      chip.click();
      const selected = chip.classList.contains('active');
      nav('cellular','quota');
      await wait(() => reads === 2);
      const current = q('#cell-band-chips button[data-band="'+band+'"]');
      const kept = current.classList.contains('active') === selected && apn.value === 'local-draft';
      current.click();
      apn.value = apn.defaultValue;
      return kept;
    `);
    await cacheCheck('quota_save_beats_delayed_same_card_refresh', `
      await wait(() => !q('#cell-btn-save-quota').disabled && cache.usage);
      MelonUbus.batch = async (calls,...args) => {
        const result = await batch(calls,...args);
        if (calls.some(c => c[1] === 'lock_get')) await new Promise(done => { release = done; });
        return result;
      };
      nav('cellular','quota');
      await wait(() => release);
      const input = q('#cell-day-in');
      const day = input.value === '17' ? '18' : '17';
      input.value = day;
      q('#cell-btn-save-quota').click();
      await wait(() => String(cache.usage.reset_day) === day);
      release();
      await new Promise(requestAnimationFrame);
      const actual = await call('mu300dash','traffic_get',{});
      return input.value === day && String(cache.usage.reset_day) === day && String(actual.reset_day) === day;
    `);
    await cacheCheck('pending_sim_blocks_sms_even_after_topbar_poll', `
      let lists = 0;
      MelonUbus.call = (o,m,...args) => {
        if (m === 'sim_profiles') return Promise.resolve({enabled:true,pending:true,current:null,history:[]});
        if (m === 'sms_list') lists++;
        return call(o,m,...args);
      };
      await MelonApp.refreshTopbar({force:true});
      nav('sms');
      await MelonApp.refreshTopbar();
      const blocked = cache.simPending && !cache.profiles && !cache.usage && !cache.smsSummary &&
        !lists && q('.sms-left .sim-number').hidden && q('[data-tabpane="sms:inbox"]').inert;
      MelonUbus.call = call;
      await MelonApp.refreshTopbar({force:true});
      await wait(() => !q('[data-tabpane="sms:inbox"]').inert);
      return blocked && !cache.simPending && !q('.sms-left .sim-number').hidden;
    `);
    await cacheCheck('client_revisit_updates_controls_and_preserves_hotspot_draft', `
      nav('wifi','hotspot');
      const ssid = q('#wifi-ssid-in');
      await wait(() => !ssid.closest('[data-tabpane]').inert && q('.wifi-qos-sel'));
      ssid.value = 'unsaved-name';
      ssid.dispatchEvent(new Event('input',{bubbles:true}));
      nav('wifi','clients');
      const limit = q('.wifi-qos-sel'), sw = q('.wifi-bypass-sw'), ip = sw.dataset.ip;
      const value = Number(limit.value) === 20 ? 5 : 20, bypass = Number(!sw.classList.contains('on'));
      await call('melonair','client_limit_set',{ip,mac:limit.dataset.mac,limit_mbps:value});
      await call('melonair','client_bypass_set',{ip,bypass});
      nav('wifi','hotspot');
      nav('wifi','clients');
      await wait(() => cache.devices.some(c => c.ip === ip && c.limit_mbps == value && c.bypass == bypass));
      return Number(q('.wifi-qos-sel').value) === value &&
        Number(q('.wifi-bypass-sw').classList.contains('on')) === bypass && ssid.value === 'unsaved-name';
    `);
    await cacheCheck('client_mutation_beats_late_poll_and_waits_on_reentry', `
      const limit = q('.wifi-qos-sel');
      const ip = limit.dataset.ip;
      const next = Number(limit.value) === 5 ? 20 : 5;
      let late, calls = 0;
      const gate = new Promise(done => { release = done; });
      MelonUbus.call = async (o,m,...args) => {
        if (m === 'client_limit_set') await gate;
        const data = await call(o,m,...args);
        if (m === 'clients_list' && ++calls === 1) await new Promise(done => { late = done; });
        return data;
      };
      nav('wifi','clients');
      await wait(() => late);
      limit.value = next;
      limit.dispatchEvent(new Event('change'));
      nav('settings');
      nav('wifi','clients');
      await new Promise(requestAnimationFrame);
      const held = calls === 1 && q('#wifi-clients-tbody').inert;
      release();
      await wait(() => cache.devices.some(c => c.ip === ip && Number(c.limit_mbps) === next));
      late();
      await new Promise(requestAnimationFrame);
      return held && Number(q('.wifi-qos-sel').value) === next && !q('#wifi-clients-tbody').inert;
    `);
    await cacheCheck('swap_partial_reads_only_unlock_confirmed_controls', `
      nav('cellular');
      await wait(() => cache.profiles && !q('#sim-profiles').inert);
      MelonUbus.call = (o,m,...args) => m === 'sim_profiles'
        ? Promise.resolve({enabled:true,pending:false,current:{id:'B'},history:[]}) : call(o,m,...args);
      MelonUbus.batch = async (calls,...args) => {
        const result = await batch(calls,...args);
        return calls.some(c => c[1] === 'lock_get') ? result.map((r,i) =>
          calls[i][1] === 'traffic_get' ? r : {ok:false,error:new Error('offline')}) : result;
      };
      nav('cellular','quota');
      await wait(() => cache.profiles?.current.id === 'B' && !q('#sim-profiles').inert);
      return !q('#cell-btn-save-quota').disabled && q('#cell-btn-save-apn').disabled &&
        !q('#cell-apn-in').value && q('#cell-ttl-seg').inert && q('#cell-mode-seg').inert;
    `);
    await cacheCheck('boot_change_resets_every_view_despite_higher_uptime', `
      nav('wifi','hotspot');
      await wait(() => cache.hotspot && cache.devices && !q('[data-tabpane="wifi:hotspot"]').inert);
      const old = q('#wifi-ssid-in');
      const status = structuredClone(MelonApp.state.status);
      status.info.uptime += 100;
      MelonUbus.call = (o,m,...args) => {
        if (m === 'sim_profiles') return Promise.resolve({enabled:true,pending:false,boot_id:'new-boot',card_id:'B'});
        if (o === 'mu300dash' && m === 'status') return Promise.resolve(status);
        return call(o,m,...args);
      };
      await MelonApp.refreshTopbar({force:true});
      const fresh = MelonApp.state.cache;
      return cache !== fresh && !old.isConnected && !fresh.usage && !fresh.devices && !fresh.profiles &&
        !fresh.portal && !fresh.usb && !fresh.hotspot && q('[data-tabpane="wifi:hotspot"]').inert;
    `);
    await cdp.eval('MelonApp.refreshTopbar({force:true})');
    await visit('settings');
    await check('no_stale_poll', `(async () => {
      const call = MelonUbus.call.bind(MelonUbus);
      const poll = MelonUbus.poll.bind(MelonUbus);
      let release, starts = 0;
      try {
        MelonUbus.call = (obj, method, ...args) => method === 'clients_list'
          ? new Promise(resolve => { release = resolve; }) : call(obj, method, ...args);
        MelonUbus.poll = (...args) => { starts++; return poll(...args); };
        MelonApp.navigate('wifi');
        await new Promise(requestAnimationFrame);
        MelonApp.navigate('settings');
        if (!release) return false;
        release({ clients: [] });
        await new Promise(resolve => setTimeout(resolve, 500));
        return starts === 0;
      } finally {
        MelonUbus.call = call;
        MelonUbus.poll = poll;
      }
    })()`);
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 920, deviceScaleFactor: 2, mobile: false });

    await click('#account-edit');
    await click('#account-generate');
    await check('admin_generated', `(() => {
      const f = document.querySelector('#account-form').elements;
      return f.next.value.length === 16 && f.next.value === f.repeat.value && /[^a-zA-Z0-9]/.test(f.next.value);
    })()`);
    await cdp.eval(`{
      const form = document.querySelector('#account-form');
      form.elements.current.value = 'wrong';
      form.requestSubmit();
    }`);
    await sleep(250);
    await check('admin_wrong_old_password', `MelonUbus.isAuthenticated() && !document.querySelector('#account-form').elements.current.value`);
    await cdp.eval(`{
      const form = document.querySelector('#account-form');
      form.elements.current.value = 'admin';
      const generated = form.elements.next.value;
      window.testNewLogin = () => MelonUbus.login('root', generated);
      form.requestSubmit();
    }`);
    await sleep(350);
    await check('password_change_notice', `document.querySelector('#toast-host').innerText.includes('密码已更新')`);
    await check('admin_change_logs_out', `!MelonUbus.isAuthenticated() && !document.querySelector('#account-form')`);
    await check('old_password_rejected', `MelonUbus.login('root','admin').then(() => false, e => e.ubusStatus === 6)`);
    await check('generated_password_accepted', `(async () => {
      await window.testNewLogin();
      delete window.testNewLogin;
      return MelonUbus.isAuthenticated();
    })()`);
    await check('clear_on_logout', `(async () => {
      await MelonUbus.logout();
      return !MelonApp.state.status && !Object.keys(MelonApp.state.cache).length &&
        !document.querySelector('#ov-sw-wifi') && !document.querySelector('#wifi-pwd-in');
    })()`);

    // 8b. Standalone Guest Portal (portal.html)
    await cdp.send('Page.navigate', { url: `${BASE_URL}/portal.html` });
    await sleep(700);
    await cdp.eval(`(() => {
      document.querySelector('#guest-name').value = 'QA 访客手机';
      document.querySelector('#guest-note').value = '临时办公借网';
      document.querySelector('#btn-submit').click();
    })()`);
    await sleep(600);
    const guestStatusText = await cdp.eval(`document.querySelector('#view-status')?.innerText || ''`);
    const pendingNow = (await getMockState()).portal.pending;
    record('v21_guest_portal_submit', guestStatusText.includes('等待') && pendingNow.some((p) => p.name === 'QA 访客手机'), `pending=${pendingNow.length}`);
    screenshots.push({ path: await cdp.screenshot('16-guest-portal.png'), desc: 'Standalone guest portal page after submitting access request' });

    record('zero_console_errors', consoleErrors.length === 0, JSON.stringify(consoleErrors));
    record('zero_runtime_exceptions', runtimeExceptions.length === 0, JSON.stringify(runtimeExceptions));
    record('zero_network_failures', networkFailures.length === 0, JSON.stringify(networkFailures));

    console.log(JSON.stringify({
      passed: issues.length === 0,
      totalChecks: checks.length,
      failedChecks: checks.filter((c) => !c.ok),
      issues,
      consoleErrors,
      runtimeExceptions,
      networkFailures,
      screenshots,
    }, null, 2));
    process.exitCode = issues.length === 0 ? 0 : 1;
  } finally {
    if (cdp) cdp.close();
    if (chrome) {
      try { chrome.proc.kill('SIGTERM'); } catch {}
      // Chrome helpers can inherit stderr and keep Node alive after the browser exits.
      chrome.proc.stderr.destroy();
      try { fs.rmSync(chrome.userDataDir, { recursive: true, force: true }); } catch {}
    }
    try { mockProc.kill('SIGTERM'); } catch {}
  }
}

main().catch((err) => { console.error(err); process.exit(1); });
