import { blockWifi, guestTime, interfaceName } from '../wifi-access.js';
// Mobile summaries use the same RPCs as their desktop counterparts.
import { paintSwitch as setSwitch, ubus, state, toast, escapeHtml as esc, confirmModal, ledTimeoutSeconds, formatUptime, formatBytes, formatMbps, renderWaveSvg } from '../app.js';

const paths = {
  proxy: 'M15 5a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm14 0a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM8 9l-3 5m11-5 3 5m-9.5 4h5',
  shield: 'M12 2 3.5 5v6q0 7 8.5 11 8.5-4 8.5-11V5zM8 11l3 3 5-6',
  clock: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM12 6v6l4 2',
  speed: 'M3 18a10 10 0 1 1 18 0H3Zm9-5 6-6',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 1 1 20 0ZM2 12h20M12 2q-9 10 0 20 9-10 0-20',
  signal: 'M8 8a6 6 0 0 0 0 8M16 8a6 6 0 0 1 0 8M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  phone: 'M7 2h10q2 0 2 2v16q0 2-2 2H7q-2 0-2-2V4q0-2 2-2Zm3 17h4',
  pad: 'M5 2h14q2 0 2 2v16q0 2-2 2H5q-2 0-2-2V4q0-2 2-2Zm6 17h2',
  laptop: 'M4 17V5h16v12M1 18h22l-2 2H3z',
  desktop: 'M2 4h20v13H2zm10 13v4m-4 0h8',
  down: 'M12 2v18m-7-7 7 7 7-7', up: 'M12 22V4m-7 7 7-7 7 7',
  file: 'M5 2h9l5 5v15H5zM14 2v6h5m-10 4h6m-6 4h6',
  light: 'M9 18v-2c0-2-4-4-4-8a7 7 0 0 1 14 0c0 4-4 6-4 8v2zM10 21h4',
  moon: 'M20.8 15A9 9 0 0 1 9 3a9.4 9.4 0 1 0 11.8 12Z',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0Zm-2 5 6.5 6.5',
  sliders: 'M2 6h7m5 0h8M2 12h2m5 0h13M2 18h11m5 0h4M9 6a2 2 0 1 0 4 0 2 2 0 1 0-4 0M4 12a2 2 0 1 0 4 0 2 2 0 1 0-4 0M13 18a2 2 0 1 0 4 0 2 2 0 1 0-4 0'
};

const icon = key => `<svg class="m-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="${paths[key]}"/></svg>`;
const row = (key, name, value) => `<div class="m-row">${icon(key)}<span>${name}</span><div>${value}</div></div>`;
const group = (name, body) => `<section>${name ? `<h2>${name}</h2>` : ''}<div class="ios-group">${body}</div></section>`;
const toggle = (id, name, on = false) => `<button id="${id}" role="switch" aria-label="${name}" aria-checked="${on}" class="switch${on ? ' on' : ''}"></button>`;
async function rpc(object, method, params = {}) {
  const result = await ubus.call(object, method, params);
  if (result.ok === 0) throw new Error(result.error || '设备拒绝操作');
  return result;
}

async function perform(control, action) {
  control.disabled = true;
  try {
    await action();
  } catch (e) {
    toast(e.message, 'error');
  } finally {
    control.disabled = false;
  }
}

function watch(signal, load, interval = 5000) {
  const poller = ubus.poll(load, interval, { onError: e => toast(e.message, 'error') });
  signal.addEventListener('abort', poller.stop);
  return poller.trigger;
}

const settings = {
  mount(root, { signal }) {
    root.innerHTML = `<div class="mobile-panel">
      ${group('', `<div class="m-heading"><img src="hotspot.svg" alt=""><div><strong id="device-model">—</strong><small class="online">设备在线</small></div></div>
        ${row('file', '固件', '<span id="device-fw">—</span>')}
        ${row('clock', '运行时间', '<span id="device-uptime">—</span>')}
        ${row('signal', '管理地址', '<span id="device-ip">—</span>')}`)}
      ${group('常用设置', row('light', '指示灯自动熄灭', toggle('mobile-led', '指示灯自动熄灭')) +
        row('moon', '深色模式', toggle('mobile-dark', '深色模式', state.theme === 'dark')))}
      <section><h2>设备操作</h2><button class="m-danger" id="mobile-reboot">重启设备</button></section>
    </div>`;
    const led = root.querySelector('#mobile-led');
    const cache = state.cache;
    setSwitch(led, cache.ledTimeout == null ? null : cache.ledTimeout > 0);
    led.inert = true;
    const previous = cache.ledTimeout;
    rpc('mu300dash', 'led_get').then(data => {
      if (signal.aborted || previous !== cache.ledTimeout) return;
      const seconds = ledTimeoutSeconds(data);
      if (seconds == null) return;
      led.inert = false;
      cache.ledTimeout = seconds;
      setSwitch(led, cache.ledTimeout > 0);
    }).catch(e => { if (!signal.aborted) toast(e.message, 'error'); });
    led.onclick = () => perform(led, async () => {
      const enable = !led.classList.contains('on');
      await rpc('mu300dash', 'led_set', { key: 'timeout', value: enable ? '60' : '0' });
      cache.ledTimeout = enable ? 60 : 0;
      setSwitch(led, enable);
    });
    root.querySelector('#mobile-dark').onclick = e => {
      document.getElementById('btn-theme').click();
      setSwitch(e.currentTarget, state.theme === 'dark');
    };
    root.querySelector('#mobile-reboot').onclick = () => document.getElementById('btn-reboot').click();
    if (state.status) this.updateStatus(state.status);
  },
  updateStatus(status) {
    const info = status.info || status;
    document.getElementById('device-model').textContent = info.model;
    document.getElementById('device-fw').textContent = info.fw;
    document.getElementById('device-uptime').textContent = formatUptime(info.uptime);
    document.getElementById('device-ip').textContent = info.lan?.ip || location.hostname;
  }
};

function mountClash(root, { signal }) {
  root.innerHTML = `<div class="mobile-panel">
    ${group('', `<div class="m-heading"><i class="m-tile green">${icon('proxy')}</i><div><b>代理服务</b><small id="service-state">读取中…</small></div>${toggle('mobile-clash', '代理服务')}</div>`)}
    <div id="proxy-details" class="mobile-panel" hidden>
      ${group('当前连接', row('globe', '节点', '<span id="proxy-node">—</span>') +
        row('sliders', '代理模式', '<span id="proxy-mode">—</span>') + row('signal', '活跃连接', '<span id="proxy-count">—</span>'))}
      ${group('', `<div class="speed-head num"><span class="speed-dl" id="proxy-down">—</span><span class="speed-ul" id="proxy-up">—</span></div>
        <div class="mobile-chart"></div><div class="m-total">本次已用<span id="proxy-total">—</span></div>`)}
    </div>
    <p class="m-note">节点、订阅和分流规则可在电脑端管理。</p>
  </div>`;
  const sw = root.querySelector('#mobile-clash');
  const label = root.querySelector('#service-state');
  const details = root.querySelector('#proxy-details');
  const cache = state.cache;
  const history = cache.proxyHistory ??= Array(22).fill(0);
  let changing = false;
  function renderService(status) {
    setSwitch(sw, status?.running);
    if (status?.running == null) return;
    label.textContent = status.running ? '运行中' : '已停止';
    label.classList.toggle('online', Boolean(status.running));
    details.hidden = !status.running;
  }
  sw.inert = true;
  renderService(cache.vpn);
  if (cache.vpn?.running && cache.proxy) renderProxy(cache.proxy);
  async function load() {
    if (changing) return;
    const current = cache.beginRead('vpn', signal);
    const { status } = await rpc('mu300vpn', 'status', { exit_ip: '0' });
    if (!current()) return;
    if (status?.running == null) throw new Error('未读取到代理运行状态');
    sw.inert = false;
    cache.vpn = status;
    renderService(status);
    if (!status.running) {
      delete cache.proxy;
      return;
    }
    const results = await ubus.batch(['/configs', '/proxies', '/connections', '/traffic'].map(path =>
      ['melonair', 'mihomo_api', { method: 'GET', path, body: '' }]));
    if (!current()) return;
    // RPC success and the upstream Mihomo HTTP status are independent.
    const [config, nodes, conns, rates] = results.map(({ ok, data }) =>
      ok && data.ok && data.status >= 200 && data.status < 300 ? data.data : null);
    const traffic = Number.isFinite(rates?.down) && Number.isFinite(rates?.up) ? rates : null;
    const mode = config?.mode;
    const proxies = nodes?.proxies;
    const primary = proxies?.PROXY || Object.values(proxies || {}).find(p => p.now && p.name !== 'GLOBAL');
    const group = mode === 'global' ? proxies?.GLOBAL || primary : primary;
    const node = mode === 'direct' ? '直连' : group?.now || '—';
    const count = conns?.connections === null ? 0 : Array.isArray(conns?.connections) ? conns.connections.length : null;
    const total = Number.isFinite(conns?.downloadTotal) && Number.isFinite(conns?.uploadTotal)
      ? formatBytes(conns.downloadTotal + conns.uploadTotal) : '—';
    if (traffic) {
      history.push(traffic.down * 8 / 1e6);
      history.shift();
    }
    cache.proxy = { node, mode, count, total, traffic };
    renderProxy(cache.proxy);
  }
  function renderProxy({ node, mode, count, total, traffic }) {
    root.querySelector('#proxy-node').textContent = node;
    root.querySelector('#proxy-mode').textContent = ({ rule: '规则', global: '全局', direct: '直连' })[mode] || mode || '—';
    root.querySelector('#proxy-count').textContent = count === null ? '—' : count + ' 条';
    root.querySelector('#proxy-total').textContent = total;
    for (const key of ['down', 'up']) {
      const speed = root.querySelector('#proxy-' + key);
      if (traffic) {
        const [value, unit] = formatMbps(traffic[key]).split(' ');
        speed.innerHTML = `${value}<span class="rate-unit">${unit}</span>`;
      } else {
        speed.textContent = '—';
      }
    }
    root.querySelector('.mobile-chart').innerHTML = renderWaveSvg(history, [], true);
  }
  const refresh = watch(signal, load, 3000);
  document.getElementById('mobile-refresh').addEventListener('click', refresh, { signal });
  sw.onclick = () => perform(sw, async () => {
    changing = true;
    cache.cancelRead('vpn');
    try {
      const running = !sw.classList.contains('on');
      await rpc('mu300vpn', 'service', { op: running ? 'on' : 'off' });
      toast('已提交代理切换请求，等待设备确认', 'info');
    } finally {
      changing = false;
    }
    await load();
  });
}

function picker(label, choices, selected) {
  return `<select class="m-picker" aria-label="${label}">${choices.map(([value, text]) =>
    `<option value="${value}" ${selected === value ? 'selected' : ''}>${text}</option>`).join('')}</select>`;
}

function limits(value) {
  const choices = [...new Set([0, 5, 10, 20, 50, 100, value])].sort((a, b) => a - b);
  return picker('设备限速', choices.map(n => [n, n ? n + ' Mbps' : '不限速']), value);
}

function deviceIcon(name) {
  if (/pad|tablet/i.test(name)) return 'pad';
  if (/book|laptop/i.test(name)) return 'laptop';
  return /pc|desktop|station/i.test(name) ? 'desktop' : 'phone';
}

function identity(client, subtitle = client.ip) {
  return `<i class="m-tile">${icon(deviceIcon(client.name))}</i>
    <div class="m-identity"><b>${esc(client.name || client.mac)}</b><small>${esc(subtitle)}</small></div>`;
}

const portalCall = (op, params) => rpc('melonair', 'portal_' + op, params);

function mountApproval(root, signal) {
  root.innerHTML = `<div class="mobile-panel">
    ${group('', row('shield', 'Wi-Fi 准入审批', toggle('mobile-portal', 'Wi-Fi 准入审批')))}
    <p class="m-note">开启后，访客需经你同意才能上网。</p>
    <section><h2>待审批 · <span id="pending-count">—</span></h2><div id="pending-list">正在读取申请…</div></section>
    <section><h2>已放行 · <span id="approved-count">—</span></h2><div class="ios-group" id="approved-list"></div></section>
  </div>`;
  const sw = root.querySelector('#mobile-portal');
  const pending = root.querySelector('#pending-list');
  const approved = root.querySelector('#approved-list');
  const cache = state.cache;
  sw.inert = true;
  setSwitch(sw, cache.portal?.enabled);
  if (cache.portal) {
    render(cache.portal);
    pending.inert = approved.inert = true;
  }
  async function load() {
    const current = await cache.readAfterWrites('portal', signal);
    if (!current()) return;
    const data = await portalCall('status');
    if (!current()) return;
    sw.inert = data.enabled == null;
    cache.portal = data;
    pending.inert = approved.inert = false;
    render(data);
  }
  function render(data) {
    setSwitch(sw, data.enabled);
    root.querySelector('#pending-count').textContent = data.pending.length;
    root.querySelector('#approved-count').textContent = data.approved.length;
    // Keep each pending form alive through polls, including its unsaved choices.
    const stale = new Set(pending.children);
    if (!stale.size) pending.replaceChildren();
    for (const guest of data.pending) {
      const mac = guest.mac.toLowerCase();
      const key = mac + '|' + (guest.ts ?? guest.submitted_at ?? '');
      const existing = [...stale].find(item => item.dataset.key === key);
      const form = existing || document.createElement('form');
      const header = `<div class="m-heading">${identity(guest)}<small>${esc(guestTime(guest))}</small></div>
        ${guest.note ? `<p>${esc(guest.note)}</p>` : ''}`;
      if (existing) {
        stale.delete(existing);
        existing.querySelector('header').innerHTML = header;
      } else {
        form.className = 'ios-group m-request';
        form.dataset.key = key;
        form.innerHTML = `<header>${header}</header>
        ${row('clock', '放行时长', picker('放行时长', [[2, '2 小时'], [24, '24 小时'], [0, '永久放行']], 24))}
        ${row('speed', '设备限速', limits(10))}
        ${row('signal', '绕过 Clash', '<input type="checkbox" role="switch" class="switch" aria-label="绕过 Clash" checked>')}
        <div class="m-actions"><button class="decline" value="reject">拒绝</button><button class="allow" value="approve">允许上网</button></div>`;
        pending.append(form);
      }
      form.onsubmit = event => {
        event.preventDefault();
        const op = event.submitter.value;
        const [ttl, limit] = form.querySelectorAll('select');
        const params = op === 'approve' ? { mac, ip: guest.ip, name: guest.name,
          ttl_hours: Number(ttl.value), limit_mbps: Number(limit.value), bypass: Number(form.querySelector('input').checked) }
          : { mac, block: 0 };
        perform(event.submitter, async () => {
          form.inert = true;
          try {
            await cache.write('portal', () => portalCall(op, params));
            delete cache.portal;
            form.remove();
            await load();
          } finally {
            form.inert = false;
          }
        });
      };
    }
    stale.forEach(item => item.remove());
    if (!data.pending.length) pending.innerHTML = '<div class="m-empty">暂无待审批申请</div>';
    approved.replaceChildren();
    for (const guest of data.approved) {
      const item = document.createElement('div');
      item.className = 'm-heading';
      const expiry = guest.expires_at ? new Date(guest.expires_at * 1000).toLocaleString('zh-CN', {
        month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit'
      }) + ' 到期' : '永久放行';
      item.innerHTML = `${identity(guest, expiry)}<button class="revoke">撤销</button>`;
      item.querySelector('button').onclick = e => perform(e.currentTarget, async () => {
        await cache.write('portal', () => portalCall('revoke', { mac: guest.mac.toLowerCase() }));
        delete cache.portal;
        await load();
      });
      approved.append(item);
    }
    if (!data.approved.length) approved.innerHTML = '<div class="m-empty">暂无已放行访客</div>';
  }
  sw.onclick = () => perform(sw, async () => {
    const enabled = sw.classList.contains('on') ? 0 : 1;
    await cache.write('portal', () => portalCall('toggle', { enabled }));
    cache.portal = { ...cache.portal, enabled };
    setSwitch(sw, enabled);
    await load();
  });
  watch(signal, load);
}

function mountClients(root, signal, page) {
  root.innerHTML = `<div class="mobile-panel">
    <label class="m-search">${icon('search')}<input type="search" aria-label="搜索设备" placeholder="搜索设备名称或 IP 地址"></label>
    <div id="device-list" class="mobile-panel">正在读取设备…</div>
  </div><div class="mobile-panel" id="client-detail" hidden></div>`;
  const search = root.querySelector('input');
  const list = root.querySelector('#device-list');
  const detail = root.querySelector('#client-detail');
  const title = document.getElementById('mobile-title');
  const cache = state.cache;
  let devices = [];
  let selected;
  let editing = false;
  function showList() {
    const q = search.value.trim().toLowerCase();
    list.replaceChildren();
    for (const type of ['Wi-Fi', 'USB', '其他', '在线状态待确认']) {
      const matches = devices.filter(c => (c.online ? interfaceName(c) : '在线状态待确认') === type && [c.name, c.ip, c.mac].join(' ').toLowerCase().includes(q));
      if (!matches.length) continue;
      list.insertAdjacentHTML('beforeend', group(`${type} · ${matches.length} 台`, matches.map(c =>
        !c.online ? `<div class="m-heading m-recent">${identity(c)}<small>待确认</small></div>` :
        `<button class="m-heading m-client">${identity(c)}<small>${formatMbps(c.rx_bps + c.tx_bps)}</small><span class="chevron"></span></button>`).join('')));
      list.lastElementChild.querySelectorAll('button').forEach((btn, i) => {
        btn.onclick = () => showDetail(matches[i]);
      });
    }
    if (!list.childElementCount) list.innerHTML = `<div class="m-empty">${q ? '没有匹配的设备' : '暂无在线设备'}</div>`;
  }
  if (cache.devices) {
    devices = cache.devices.filter(c => c.online || c.stale);
    showList();
    list.inert = true;
  }
  search.oninput = showList;
  page.back = () => {
    if (detail.hidden) return false;
    detail.hidden = true;
    list.parentElement.hidden = false;
    title.textContent = '已连接设备';
    showList();
    return true;
  };
  function showDetail(client) {
    selected = client;
    title.textContent = '设备详情';
    window.scrollTo(0, 0);
    list.parentElement.hidden = true;
    detail.hidden = false;
    const type = interfaceName(client);
    detail.innerHTML = `<div class="m-profile"><i class="m-tile">${icon(deviceIcon(client.name))}</i>
        <strong>${esc(client.name || client.mac)}</strong><small class="online">${type} · 已连接</small></div>
      ${group('连接信息', row('globe', 'IP 地址', esc(client.ip) || '—') +
        row('down', '下载速度', '<span id="client-down"></span>') + row('up', '上传速度', '<span id="client-up"></span>'))}
      ${client.ip ? group('设备管理', row('speed', '设备限速', limits(client.limit_mbps)) +
        row('signal', '绕过 Clash', toggle('client-bypass', '绕过 Clash', Boolean(client.bypass)))) : ''}
      ${type === 'Wi-Fi' ? '<button class="m-danger" id="client-block">拉黑并踢出</button><p class="m-note">确认后将断开连接，并阻止该设备再次接入。</p>' : ''}`;
    const limit = detail.querySelector('select');
    const bypass = detail.querySelector('#client-bypass');
    const block = detail.querySelector('#client-block');
    function update(control, action) {
      editing = true;
      perform(control, () => cache.write('devices', action)).finally(() => { editing = false; });
    }
    if (limit) limit.onchange = () => update(limit, async () => {
      const value = Number(limit.value);
      try {
        await rpc('melonair', 'client_limit_set', { mac: client.mac, ip: client.ip, limit_mbps: value });
        client.limit_mbps = value;
      } finally {
        limit.value = client.limit_mbps;
      }
    });
    if (bypass) bypass.onclick = () => update(bypass, async () => {
      const next = !bypass.classList.contains('on');
      await rpc('melonair', 'client_bypass_set', { ip: client.ip, bypass: Number(next) });
      client.bypass = Number(next);
      setSwitch(bypass, next);
    });
    if (block) block.onclick = () => update(block, async () => {
      const result = await blockWifi(client);
      if (!result || signal.aborted) return;
      delete cache.hotspot;
      if (result.disconnected) {
        devices = devices.filter(c => c.mac !== client.mac);
        cache.devices = devices;
      }
      if (selected === client) page.back();
    });
    updateSpeed(client);
  }
  function updateSpeed(client) {
    // Station counters are reported from the access point's perspective.
    detail.querySelector('#client-down').textContent = formatMbps(client.tx_bps);
    detail.querySelector('#client-up').textContent = formatMbps(client.rx_bps);
  }
  watch(signal, async () => {
    const current = await cache.readAfterWrites('devices', signal);
    if (!current()) return;
    const result = await rpc('melonair', 'clients_list');
    if (!current() || editing) return;
    cache.devices = result.clients;
    list.inert = false;
    devices = result.clients.filter(c => c.online || c.stale);
    if (detail.hidden) return showList();
    const latest = devices.find(c => c.online && c.mac === selected.mac && c.ip === selected.ip);
    if (!latest) {
      page.back();
      toast('设备已离线或地址已变化');
    } else {
      // Keep the detail handlers and shared list on the same live object.
      Object.assign(selected, latest);
      cache.devices[cache.devices.indexOf(latest)] = selected;
      devices[devices.indexOf(latest)] = selected;
      const limit = detail.querySelector('select');
      if (limit && limit !== document.activeElement) limit.value = selected.limit_mbps || 0;
      const bypass = detail.querySelector('#client-bypass');
      if (bypass) setSwitch(bypass, selected.bypass);
      updateSpeed(selected);
    }
  });
}

const wifi = {
  unmount() { this.back = null; },
  mount(root, { subTab, signal }) {
    this.back = null;
    if (subTab === 'approval') mountApproval(root, signal);
    else mountClients(root, signal, this);
  }
};

export const mobilePages = { settings, wifi, clash: { mount: mountClash } };
