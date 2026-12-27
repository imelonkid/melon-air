#!/usr/bin/env node
/**
 * Melon-Air Headless Chrome CDP Verification Suite (Node v20 --experimental-websocket)
 *
 * Starts dev/mock-ubus-server.mjs, launches headless Google Chrome at 1440x920 @2x,
 * verifies all pages, sub-tabs, interactive /ubus mutations, zero JS errors,
 * zero horizontal overflow, dark mode, AI drawer, and saves full-window screenshots.
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const CHROME_BIN = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const SCREENSHOT_DIR = process.env.SCREENSHOT_DIR || path.join(os.tmpdir(), 'melon-air-cdp');
const PORT = Number(process.env.MOCK_PORT || 18787);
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
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    if (res.exceptionDetails) {
      const txt = res.exceptionDetails.exception?.description || res.exceptionDetails.text;
      throw new Error(`Page eval exception: ${txt}`);
    }
    return res.result?.value;
  }

  async screenshot(filename) {
    const { data } = await this.send('Page.captureScreenshot', { format: 'png' });
    const fullPath = path.join(SCREENSHOT_DIR, filename);
    fs.writeFileSync(fullPath, Buffer.from(data, 'base64'));
    return fullPath;
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

async function startMockServer() {
  const proc = spawn(process.execPath, [path.join(__dirname, 'mock-ubus-server.mjs'), '--port', String(PORT)], {
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  await new Promise((resolve, reject) => {
    let out = '';
    const timer = setTimeout(() => reject(new Error(`Mock server start timeout. Output: ${out}`)), 8000);
    proc.stdout.on('data', (d) => {
      out += d.toString();
      if (out.includes('[mock-ubus] Serving')) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.stderr.on('data', (d) => { out += d.toString(); });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Mock server exited early (${code}): ${out}`));
    });
  });
  return proc;
}

async function startChrome() {
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'melon-cdp-'));
  const proc = spawn(CHROME_BIN, [
    '--headless=new',
    '--remote-debugging-port=0',
    '--window-size=1440,920',
    '--force-device-scale-factor=2',
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-gpu',
    '--disable-background-timer-throttling',
    `--user-data-dir=${userDataDir}`,
    'about:blank',
  ], { stdio: ['ignore', 'pipe', 'pipe'] });

  const devToolsUrl = await new Promise((resolve, reject) => {
    let err = '';
    const timer = setTimeout(() => reject(new Error(`Chrome start timeout. Stderr: ${err}`)), 12000);
    proc.stderr.on('data', (d) => {
      err += d.toString();
      const m = err.match(/DevTools listening on (ws:\/\/[^\s]+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Chrome exited early (${code}): ${err}`));
    });
  });

  const httpBase = devToolsUrl.replace(/^ws:/, 'http:').replace(/\/devtools\/browser\/.*$/, '');
  const targets = await (await fetch(`${httpBase}/json/list`)).json();
  const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
  return { proc, userDataDir, wsUrl: pageTarget.webSocketDebuggerUrl };
}

async function getMockState() {
  const res = await fetch(`${BASE_URL}/__mock/state`);
  return res.json();
}

async function waitFor(cdp, expr, timeoutMs = 6000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await cdp.eval(`Boolean(${expr})`)) return true;
    await sleep(100);
  }
  return false;
}

async function checkOverflow(cdp, label, issues) {
  const info = await cdp.eval(`(() => {
    const doc = document.documentElement;
    const body = document.body;
    const main = document.querySelector('#main-viewport');
    return {
      innerWidth: window.innerWidth,
      docScrollWidth: doc.scrollWidth,
      bodyScrollWidth: body.scrollWidth,
      mainScrollWidth: main ? main.scrollWidth : 0,
      mainClientWidth: main ? main.clientWidth : 0
    };
  })()`);
  const docOverflow = info.docScrollWidth > info.innerWidth + 1;
  const mainOverflow = info.mainClientWidth > 0 && info.mainScrollWidth > info.mainClientWidth + 1;
  if (docOverflow || mainOverflow) {
    issues.push(`Horizontal overflow on ${label}: ${JSON.stringify(info)}`);
  }
  return info;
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
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 920,
      deviceScaleFactor: 2,
      mobile: false,
    });

    cdp.on('Runtime.exceptionThrown', (p) => {
      const text = p.exceptionDetails?.exception?.description || p.exceptionDetails?.text || 'Unknown exception';
      runtimeExceptions.push(text);
    });
    cdp.on('Runtime.consoleAPICalled', (p) => {
      if (p.type === 'error') {
        const text = (p.args || []).map((a) => a.value ?? a.description ?? '').join(' ');
        consoleErrors.push(text);
      }
    });
    cdp.on('Log.entryAdded', (p) => {
      if (p.entry?.level === 'error') {
        consoleErrors.push(`[Log] ${p.entry.text}`);
      }
    });
    cdp.on('Network.responseReceived', (p) => {
      if (p.response.status >= 400 && !p.response.url.includes('favicon.ico')) {
        networkFailures.push(`${p.response.status} ${p.response.url}`);
      }
    });

    // -----------------------------------------------------------------------
    // 1. Load & Login Flow
    // -----------------------------------------------------------------------
    await cdp.send('Page.navigate', { url: `${BASE_URL}/` });
    await sleep(700);

    const loginVisible = await cdp.eval(`(() => {
      const el = document.querySelector('#login-overlay');
      return el && getComputedStyle(el).display !== 'none';
    })()`);
    record('login_overlay_visible', loginVisible, 'Login overlay should be shown when unauthenticated');

    // Wrong password test
    await cdp.eval(`(() => {
      document.querySelector('#login-user').value = 'root';
      document.querySelector('#login-pass').value = 'wrong';
      document.querySelector('#login-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    await sleep(400);
    const wrongErrVisible = await cdp.eval(`(() => {
      const el = document.querySelector('#login-err');
      return el && getComputedStyle(el).display !== 'none' && el.textContent.trim().length > 0;
    })()`);
    record('login_rejects_wrong_password', wrongErrVisible, 'Error message should display for wrong password');

    // Valid login
    await cdp.eval(`(() => {
      document.querySelector('#login-user').value = 'root';
      document.querySelector('#login-pass').value = 'admin';
      document.querySelector('#login-form').dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    })()`);
    const loggedIn = await waitFor(cdp, `(() => {
      const el = document.querySelector('#login-overlay');
      return el && (getComputedStyle(el).display === 'none' || el.classList.contains('hidden'));
    })()`, 5000);
    record('login_succeeds', loggedIn, 'Login overlay should dismiss after valid login');
    await sleep(900);

    // -----------------------------------------------------------------------
    // 2. Overview Page
    // -----------------------------------------------------------------------
    const overviewText = await cdp.eval(`document.querySelector('#page-overview')?.innerText || ''`);
    const topbarText = await cdp.eval(`document.querySelector('.topbar')?.innerText || ''`);
    record('overview_rendered', overviewText.length > 100 && topbarText.includes('5G'), `len=${overviewText.length}`);
    await checkOverflow(cdp, 'overview', issues);
    screenshots.push({
      path: await cdp.screenshot('01-overview.png'),
      desc: 'Overview dashboard with live traffic, topology, rings, clients',
    });

    // -----------------------------------------------------------------------
    // 3. SMS Page (Inbox + Send SMS mutation + Push)
    // -----------------------------------------------------------------------
    await cdp.eval(`document.querySelector('.nav-item[data-page="sms"]').click()`);
    await sleep(700);
    const smsText = await cdp.eval(`document.querySelector('#page-sms')?.innerText || ''`);
    record('sms_inbox_rendered', smsText.includes('1069000188') || smsText.includes('10001'), `len=${smsText.length}`);
    await checkOverflow(cdp, 'sms:inbox', issues);
    screenshots.push({
      path: await cdp.screenshot('02-sms-inbox.png'),
      desc: 'SMS inbox with OTP extraction and quick carrier commands',
    });

    // Mutation: Send SMS
    const beforeSms = (await getMockState()).smsCount;
    await cdp.eval(`(() => {
      const firstConv = document.querySelector('#sms-conv-list .conv-item, #sms-conv-list > div');
      if (firstConv) firstConv.click();
    })()`);
    await sleep(300);
    await cdp.eval(`(() => {
      const inp = document.querySelector('#sms-compose-input');
      inp.value = 'CXLL';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#sms-btn-send').click();
    })()`);
    await sleep(600);
    const afterSms = (await getMockState()).smsCount;
    record('mutation_send_sms', afterSms === beforeSms + 1, `before=${beforeSms}, after=${afterSms}`);

    // SMS Push sub-tab
    await cdp.eval(`document.querySelector('#page-sms .tab-btn[data-tab="push"]').click()`);
    await sleep(600);
    const pushText = await cdp.eval(`document.querySelector('#page-sms [data-tabpane="sms:push"]')?.innerText || ''`);
    record('sms_push_rendered', pushText.length > 50, `len=${pushText.length}`);
    await checkOverflow(cdp, 'sms:push', issues);
    screenshots.push({
      path: await cdp.screenshot('03-sms-push.png'),
      desc: 'SMS remote push channels, masked webhook, and logs',
    });

    // -----------------------------------------------------------------------
    // 4. Clash Page (Nodes + Switch Node + Subscriptions + Import + Rules)
    // -----------------------------------------------------------------------
    await cdp.eval(`document.querySelector('.nav-item[data-page="clash"]').click()`);
    await sleep(800);
    const clashInfo = await cdp.eval(`(() => {
      const el = document.querySelector('#page-clash');
      const flags = el ? el.querySelectorAll('svg.flag, .flag svg').length : 0;
      const cards = el ? el.querySelectorAll('#clash-nodes .node-card').length : 0;
      return { len: el ? el.innerText.length : 0, flags, cards };
    })()`);
    record('clash_nodes_rendered', clashInfo.cards >= 4 && clashInfo.flags >= 4, JSON.stringify(clashInfo));
    await checkOverflow(cdp, 'clash:nodes', issues);

    // Mutation: Switch Clash node
    const beforeProxy = (await getMockState()).mihomoProxyNow;
    await cdp.eval(`(() => {
      const cards = [...document.querySelectorAll('#clash-nodes .node-card')];
      const other = cards.find((c) => !c.classList.contains('selected') && !c.classList.contains('active'));
      if (other) other.click();
    })()`);
    await sleep(600);
    const afterProxy = (await getMockState()).mihomoProxyNow;
    record('mutation_switch_clash_node', afterProxy !== beforeProxy, `before=${beforeProxy}, after=${afterProxy}`);

    // Protocol badges + Node search + Hide timeout + Mode switch (PATCH /configs)
    const nodeEnh = await cdp.eval(`(() => {
      const txt = document.querySelector('#clash-nodes')?.innerText || '';
      const hasProto = /VLESS/i.test(txt) && /TROJAN/i.test(txt);
      const totalBefore = document.querySelectorAll('#clash-nodes .node-card').length;
      const search = document.querySelector('#clash-node-search');
      search.value = 'VLESS';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      const afterSearch = document.querySelectorAll('#clash-nodes .node-card').length;
      search.value = '';
      search.dispatchEvent(new Event('input', { bubbles: true }));
      const hideCb = document.querySelector('#clash-hide-timeout');
      hideCb.checked = true;
      hideCb.dispatchEvent(new Event('change', { bubbles: true }));
      const afterHide = document.querySelectorAll('#clash-nodes .node-card').length;
      hideCb.checked = false;
      hideCb.dispatchEvent(new Event('change', { bubbles: true }));
      return { hasProto, totalBefore, afterSearch, afterHide };
    })()`);
    record('clash_node_badges_search_hide', nodeEnh.hasProto && nodeEnh.afterSearch > 0 && nodeEnh.afterSearch < nodeEnh.totalBefore && nodeEnh.afterHide < nodeEnh.totalBefore, JSON.stringify(nodeEnh));

    await cdp.eval(`document.querySelector('#clash-mode-seg button[data-mode="global"]').click()`);
    await sleep(400);
    const modeGlobal = (await getMockState()).mihomoMode;
    await cdp.eval(`document.querySelector('#clash-mode-seg button[data-mode="rule"]').click()`);
    await sleep(400);
    const modeRule = (await getMockState()).mihomoMode;
    record('mutation_clash_mode_switch', modeGlobal === 'global' && modeRule === 'rule', `global=${modeGlobal}, rule=${modeRule}`);

    screenshots.push({
      path: await cdp.screenshot('04-clash-nodes.png'),
      desc: 'Clash nodes grid with SVG flags and live traffic',
    });

    // Clash Routing Rules & Active Connections sub-tab (Tab 2)
    await cdp.eval(`document.querySelector('#page-clash .tab-btn[data-tab="routing"]').click()`);
    await sleep(700);
    const routingInfo = await cdp.eval(`(() => {
      const totalRules = document.querySelectorAll('#clash-rules-tbody tr').length;
      const s = document.querySelector('#clash-rules-search');
      s.value = 'openai';
      s.dispatchEvent(new Event('input', { bubbles: true }));
      const filteredRules = document.querySelectorAll('#clash-rules-tbody tr').length;
      s.value = '';
      s.dispatchEvent(new Event('input', { bubbles: true }));
      const totalConns = document.querySelectorAll('#clash-conns-tbody tr').length;
      return { totalRules, filteredRules, totalConns };
    })()`);
    record('clash_routing_rules_and_conns', routingInfo.totalRules >= 15 && routingInfo.filteredRules === 1 && routingInfo.totalConns >= 3, JSON.stringify(routingInfo));
    await checkOverflow(cdp, 'clash:routing', issues);
    screenshots.push({
      path: await cdp.screenshot('10-clash-routing.png'),
      desc: 'Clash routing rules table and active proxy connections',
    });

    // Mutation: Close single connection (DELETE /connections/:id)
    const beforeConns = (await getMockState()).mihomoConnsCount;
    await cdp.eval(`(() => {
      const btn = document.querySelector('#clash-conns-tbody button');
      if (btn) btn.click();
    })()`);
    await sleep(500);
    const afterOneConn = (await getMockState()).mihomoConnsCount;
    record('mutation_clash_close_one_conn', afterOneConn === beforeConns - 1, `before=${beforeConns}, after=${afterOneConn}`);

    // Mutation: Close all connections (DELETE /connections)
    await cdp.eval(`document.querySelector('#clash-btn-conns-close-all').click()`);
    await sleep(300);
    await cdp.eval(`(() => {
      const cf = document.querySelector('#confirm-modal');
      if (cf && getComputedStyle(cf).display !== 'none') {
        const ok = document.querySelector('#cf-ok');
        if (ok) ok.click();
      }
    })()`);
    await sleep(500);
    const afterAllConns = (await getMockState()).mihomoConnsCount;
    record('mutation_clash_close_all_conns', afterAllConns === 0, `afterAll=${afterAllConns}`);

    // Clash Subscriptions sub-tab + Import Subscription mutation
    await cdp.eval(`document.querySelector('#page-clash .tab-btn[data-tab="subs"]').click()`);
    await sleep(600);
    const beforeSubs = (await getMockState()).vpn.subscriptions.length;
    for (const [i, hours] of ['24', '12', ''].entries()) {
      const name = 'QA subscription ' + i;
      const sent = await cdp.eval(`(() => {
        const select = document.querySelector('#clash-sub-interval');
        if (${i} !== 0) select.value = '${hours}';
        document.querySelector('#clash-sub-name').value = '${name}';
        document.querySelector('#clash-sub-url').value = 'https://qa.example.com/sub.yaml?token=qa-only';
        document.querySelector('#clash-btn-import').click();
        return select.value;
      })()`);
      const visible = await waitFor(cdp, `document.querySelector('#clash-sub-list').innerText.includes('${name}')`);
      const subs = (await getMockState()).vpn.subscriptions;
      const label = hours ? '每 ' + hours + ' 小时' : '仅手动';
      const rendered = await cdp.eval(`(() => {
        const list = document.querySelector('#clash-sub-list');
        const row = [...list.querySelectorAll('.card')].find(el => el.innerText.includes('${name}'));
        return row?.querySelector('.clash-sub-act')?.dataset.id.startsWith('profile-sub-') && row.innerText.includes('${label}') && !list.innerText.includes('qa-only') &&
          !document.querySelector('#clash-sub-url').value;
      })()`);
      record('mutation_import_subscription_' + (hours || 'manual'), visible && rendered && sent === hours &&
        subs.length === beforeSubs + i + 1 && subs.at(-1).interval === (hours ? Number(hours) : null));
    }
    record('reject_legacy_subscription_intervals', await cdp.eval(`(async () => {
      for (const interval of ['24h','12h','manual','0','1000']) {
        try {
          await MelonUbus.call('melonair','sub_add',{name:'invalid',url:'https://qa.example.com/sub',interval});
          return false;
        } catch (err) { if (!err.message.includes('1 to 999 hours')) return false; }
      }
      return true;
    })()`));
    record('subscription_failure_preserves_input', await cdp.eval(`(async () => {
      const original = MelonUbus.call;
      const url = document.querySelector('#clash-sub-url');
      const btn = document.querySelector('#clash-btn-import');
      let polls = 0, writes = 0;
      try {
        MelonUbus.call = async function(obj,method,...args) {
          if (obj === 'melonair' && method === 'sub_add') { writes++; return {ok:1, started:1, kind:'sub-add'}; }
          if (method === 'job') return {job:{kind:'sub-add',started:12,log:'could not download it https://example.invalid/private-token',state:++polls === 1 ? 'running' : 'failed'}};
          return original.call(this,obj,method,...args);
        };
        url.value = 'http://qa.example.com/sub';
        btn.click();
        if (writes || !document.querySelector('#toast-host').innerText.includes('HTTPS')) return false;
        url.value = 'https://qa.example.com/retry';
        btn.click();
        await new Promise(resolve => setTimeout(resolve, 80));
        if (!btn.disabled || !url.value || polls !== 1) return false;
        for (let i = 0; i < 40 && btn.disabled; i++) await new Promise(resolve => setTimeout(resolve, 50));
        return !btn.disabled && writes === 1 && polls === 2 && url.value.endsWith('/retry') &&
          document.querySelector('#toast-host').innerText.includes('尚未解析配置') &&
          !document.body.innerText.includes('private-token');
      } finally { MelonUbus.call = original; url.value = ''; }
    })()`));
    record('subscription_rejects_links_and_empty_success', await cdp.eval(`(async () => {
      const original = MelonUbus.call;
      const url = document.querySelector('#clash-sub-url');
      const btn = document.querySelector('#clash-btn-import');
      try {
        for (const [state,log,expected] of [
          ['failed','the subscription gives links, and it is set to mihomo','节点列表'],
          ['done','subscription sub: 0 added, 0 updated, 0 removed, 1 skipped (0 profiles)','未生成可用配置']
        ]) {
          MelonUbus.call = async function(obj,method,...args) {
            if (obj === 'melonair' && method === 'sub_add') return {kind:'sub-add',started:1};
            if (obj === 'mu300vpn' && method === 'job') return {job:{kind:'sub-add',started:13,state,log}};
            return original.call(this,obj,method,...args);
          };
          url.value = 'https://qa.example.com/fixture';
          btn.click();
          for (let i=0; i<40 && btn.disabled; i++) await new Promise(resolve => setTimeout(resolve,50));
          if (btn.disabled || !url.value || !document.querySelector('#toast-host').innerText.includes(expected)) return false;
        }
        return true;
      } finally { MelonUbus.call = original; url.value = ''; }
    })()`));
    await checkOverflow(cdp, 'clash:subs', issues);
    screenshots.push({
      path: await cdp.screenshot('05-clash-subs.png'),
      desc: 'Clash subscription import form and quota progress bars',
    });

    record('subscription_refresh_does_not_block_nodes_on_return', await cdp.eval(`(async () => {
      const original = MelonUbus.call;
      const nav = MelonApp.navigate;
      const cache = MelonApp.state.cache;
      let release, nodeRead = false;
      const held = new Promise(done => { release = done; });
      try {
        MelonUbus.call = async function(obj,method,params,...args) {
          if (method === 'sub_refresh' && obj !== 'melonair') throw new Error('wrong subscription endpoint');
          if (method === 'job') await held;
          if (method === 'mihomo_api' && params.path === '/proxies') nodeRead = true;
          return original.call(this,obj,method,params,...args);
        };
        document.querySelector('#clash-btn-refresh-all').click();
        nav('settings');
        nav('clash');
        for (let i=0; i<40 && !nodeRead; i++) await new Promise(resolve => setTimeout(resolve,50));
        const blocked = document.querySelector('#clash-sub-list').inert && cache.pendingWrite('subscriptions');
        release();
        for (let i=0; i<40 && document.querySelector('#clash-sub-list').inert; i++) await new Promise(resolve => setTimeout(resolve,50));
        return nodeRead && !!blocked && !cache.pendingWrite('subscriptions') && !document.querySelector('#clash-sub-list').inert;
      } finally { release(); MelonUbus.call = original; }
    })()`));

    record('subscription_read_failure_keeps_preview_until_retry', await cdp.eval(`(async () => {
      const original = MelonUbus.batch;
      const list = document.querySelector('#clash-sub-list');
      const before = list.textContent;
      try {
        MelonUbus.batch = function(calls,...args) {
          if (calls[0][1] === 'subscriptions') return Promise.reject(new Error('offline'));
          return original.call(this,calls,...args);
        };
        MelonApp.navigate('clash','subs');
        await new Promise(requestAnimationFrame);
        if (!list.inert || !before || list.textContent !== before) return false;
      } finally { MelonUbus.batch = original; }
      MelonApp.navigate('clash','subs');
      for (let i=0; i<40 && list.inert; i++) await new Promise(resolve => setTimeout(resolve,50));
      return !list.inert && list.textContent === before;
    })()`));

    // Clash Whitelist & Logs sub-tab
    await cdp.eval(`document.querySelector('#page-clash .tab-btn[data-tab="rules"]').click()`);
    await sleep(600);
    const rulesText = await cdp.eval(`document.querySelector('#page-clash [data-tabpane="clash:rules"]')?.innerText || ''`);
    record('clash_rules_rendered', rulesText.includes('192.168.77') && rulesText.includes('TUN'), `len=${rulesText.length}`);
    await checkOverflow(cdp, 'clash:rules', issues);

    // -----------------------------------------------------------------------
    // 5. Cellular Page (All 3 tabs)
    // -----------------------------------------------------------------------
    await cdp.eval(`document.querySelector('.nav-item[data-page="cellular"]').click()`);
    await sleep(700);
    await cdp.eval("document.querySelector('#page-cellular [data-tab=lock]').click()");
    const cellLockText = await cdp.eval(`document.querySelector('#page-cellular [data-tabpane="cellular:lock"]')?.innerText || ''`);
    record('cellular_lock_rendered', cellLockText.includes('N78') || cellLockText.includes('n78'), `len=${cellLockText.length}`);
    await checkOverflow(cdp, 'cellular:lock', issues);
    screenshots.push({
      path: await cdp.screenshot('06-cellular-bands.png'),
      desc: 'Cellular 5G/4G mode switch and band lock matrix',
    });

    await cdp.eval(`document.querySelector('#page-cellular .tab-btn[data-tab="quota"]').click()`);
    await sleep(500);
    const cellQuotaText = await cdp.eval(`document.querySelector('#page-cellular [data-tabpane="cellular:quota"]')?.innerText || ''`);
    record('cellular_quota_rendered', cellQuotaText.includes('TTL') && cellQuotaText.includes('APN'), `len=${cellQuotaText.length}`);
    await checkOverflow(cdp, 'cellular:quota', issues);

    await cdp.eval(`document.querySelector('#page-cellular .tab-btn[data-tab="neigh"]').click()`);
    await sleep(500);
    const cellNeighRows = await cdp.eval(`document.querySelectorAll('#cell-neigh-tbody tr').length`);
    record('cellular_neigh_rendered', cellNeighRows >= 3, `rows=${cellNeighRows}`);
    await checkOverflow(cdp, 'cellular:neigh', issues);

    // -----------------------------------------------------------------------
    // 6. Wi-Fi Page (AP + Hidden SSID mutation + Clients QoS/ACL mutations + USB/Vine)
    // -----------------------------------------------------------------------
    await cdp.eval(`document.querySelector('.nav-item[data-page="wifi"]').click()`);
    await sleep(700);

    // Mutation: Toggle Hidden SSID & Save
    const beforeHidden = String((await getMockState()).uci.wireless.default_radio0.hidden);
    await cdp.eval(`(() => {
      document.querySelector('#wifi-hidden-sw').click();
      document.querySelector('#wifi-btn-save').click();
    })()`);
    await sleep(3000);
    const afterHidden = String((await getMockState()).uci.wireless.default_radio0.hidden);
    record('mutation_toggle_hidden_ssid', afterHidden !== beforeHidden, `before=${beforeHidden}, after=${afterHidden}`);
    await checkOverflow(cdp, 'wifi:hotspot', issues);
    screenshots.push({
      path: await cdp.screenshot('07-wifi-ap.png'),
      desc: 'Wi-Fi AP settings with live SVG QR preview',
    });

    // Clients & ACL sub-tab
    await cdp.eval(`document.querySelector('#page-wifi .tab-btn[data-tab="clients"]').click()`);
    await sleep(600);

    // Mutation: Change QoS limit
    const beforeLimit = (await getMockState()).clients[0].limit_mbps;
    await cdp.eval(`(() => {
      const sel = document.querySelector('#wifi-clients-tbody select');
      if (sel) {
        const nextVal = sel.value === '10' ? '20' : '10';
        sel.value = nextVal;
        sel.dispatchEvent(new Event('change', { bubbles: true }));
      }
    })()`);
    await sleep(600);
    const afterLimit = (await getMockState()).clients[0].limit_mbps;
    record('mutation_qos_limit', afterLimit !== beforeLimit, `before=${beforeLimit}, after=${afterLimit}`);

    // Mutation: Add MAC ACL
    const testMac = 'aa:bb:cc:11:22:33';
    await cdp.eval(`(() => {
      const nm = document.querySelector('#wifi-acl-name');
      const mc = document.querySelector('#wifi-acl-mac');
      nm.value = 'QA-Device';
      nm.dispatchEvent(new Event('input', { bubbles: true }));
      mc.value = '${testMac}';
      mc.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#wifi-acl-add').click();
    })()`);
    await sleep(3000);
    const macList = (await getMockState()).uci.wireless.default_radio0.maclist || [];
    record('mutation_add_mac_acl', macList.map((m) => m.toLowerCase()).includes(testMac), `maclist=${JSON.stringify(macList)}`);
    await checkOverflow(cdp, 'wifi:clients', issues);
    screenshots.push({
      path: await cdp.screenshot('08-wifi-clients.png'),
      desc: 'Connected clients QoS speed limits and MAC ACL',
    });

    // USB & Vine sub-tab
    await cdp.eval(`document.querySelector('#page-wifi .tab-btn[data-tab="usb"]').click()`);
    await sleep(500);
    const usbText = await cdp.eval(`document.querySelector('#page-wifi [data-tabpane="wifi:usb"]')?.innerText || ''`);
    record('wifi_usb_vine_rendered', usbText.includes('NCM') && usbText.includes('Vine'), `len=${usbText.length}`);
    await checkOverflow(cdp, 'wifi:usb', issues);

    // -----------------------------------------------------------------------
    // 7. Settings + AI Drawer + Dark Mode
    // -----------------------------------------------------------------------
    await cdp.eval(`document.querySelector('.nav-item[data-page="settings"]').click()`);
    await sleep(700);
    const settingsInfo = await cdp.eval(`(() => {
      const el = document.querySelector('#page-settings');
      const txt = el ? el.innerText : '';
      const hasLuci = Boolean(el && el.querySelector('a[href="/cgi-bin/luci"]'));
      return { len: txt.length, hasLuci, hasAndroid: txt.includes('Android'), hasMask: txt.includes('sk-...9a2f') || txt.includes('9a2f') };
    })()`);
    record('settings_rendered', settingsInfo.hasLuci && settingsInfo.hasAndroid, JSON.stringify(settingsInfo));
    await checkOverflow(cdp, 'settings', issues);
    screenshots.push({
      path: await cdp.screenshot('09-settings.png'),
      desc: 'System settings, CPU governor, AI config, LuCI link',
    });

    // AI Drawer
    await cdp.eval(`document.querySelector('#btn-ai').click()`);
    await sleep(400);
    await cdp.eval(`(() => {
      const inp = document.querySelector('#ai-input');
      inp.value = '诊断当前 5G 信号';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.querySelector('#ai-send').click();
    })()`);
    await sleep(600);
    const aiBodyText = await cdp.eval(`document.querySelector('#ai-body')?.innerText || ''`);
    record('ai_drawer_chat', aiBodyText.includes('n78') || aiBodyText.includes('RSRP'), `replyLen=${aiBodyText.length}`);
    await cdp.eval(`document.querySelector('#ai-close').click()`);
    await sleep(300);

    // Dark Mode toggle
    await cdp.eval(`document.querySelector('#btn-theme').click()`);
    await sleep(300);
    const darkBg = await cdp.eval(`getComputedStyle(document.body).backgroundColor`);
    const isDark = await cdp.eval(`document.documentElement.dataset.theme === 'dark' || document.documentElement.classList.contains('dark') || document.body.classList.contains('dark')`);
    record('dark_mode_toggle', isDark, `bg=${darkBg}`);
    await checkOverflow(cdp, 'dark-mode', issues);
    // Toggle back to light
    await cdp.eval(`document.querySelector('#btn-theme').click()`);
    await sleep(200);

    // Zero errors check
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

main().catch((err) => {
  console.error('Fatal verification error:', err);
  process.exit(1);
});
