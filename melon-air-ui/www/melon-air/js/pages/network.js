import { readHotspot } from '../wireless.js';
import { paintSwitch, navigate, openQrModal, openSpeedTestModal, refreshTopbar, state, toast, ubus } from '../app.js';

export async function showWifiQr() {
  try {
    const { ap, ssid, key, hidden } = await readHotspot();
    if (!ssid || (ap.encryption !== 'none' && !key)) throw new Error('未读取到完整的热点配置');
    openQrModal({ ssid, password: key, hidden });
  } catch (err) {
    toast('生成二维码失败：' + err.message, 'error');
  }
}

export async function toggleRadio(event) {
  const sw = event.currentTarget;
  const cache = state.cache;
  const wifi = sw.dataset.op === 'wifi';
  const name = wifi ? 'Wi-Fi 热点' : '蜂窝数据';
  const enable = !sw.classList.contains('on');
  sw.disabled = true;
  try {
    const arg = wifi ? (enable ? 'on' : 'off') : (enable ? 'up' : 'down');
    const result = await ubus.call('mu300dash', 'act', { op: sw.dataset.op, arg });
    if (result.ok !== 1) throw new Error(result.error || '设备未确认操作');
    if (cache !== state.cache) return;
    toast(name + '切换请求已提交，等待设备确认', 'info');
    await refreshTopbar({ force: true });
  } catch (err) {
    toast(name + '切换失败：' + err.message, 'error');
  } finally {
    sw.disabled = sw.hasAttribute('aria-busy');
  }
}

const icons = {
  approval: 'M12 2 3.5 5v6q0 7 8.5 11 8.5-4 8.5-11V5zM8 11l3 3 5-6',
  clients: 'M13 18H3a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v5m-5 3h7v8h-7z',
  wifi: 'M2 8Q12 0 22 8M5 12Q12 6 19 12M8 16Q12 12 16 16M12 20h.1',
  band: 'M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M8 8a6 6 0 0 0 0 8M16 8a6 6 0 0 1 0 8M12 12v9m0-11a1.3 1.3 0 1 0 .01 0',
  qr: 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM21 14v3m-3 4h3m-7 0h.1',
  mode: 'M5 5a10 10 0 0 0 0 14M19 5a10 10 0 0 1 0 14M8 8a6 6 0 0 0 0 8M16 8a6 6 0 0 1 0 8M8 22l4-11 4 11M10 18h4',
  signal: 'M4 19v-3m5 3v-7m5 7V8m5 11V4',
  speedtest: 'M13 2 4 14h7l-1 8 9-12h-7z'
};

function row(key, label, suffix = '', tag = 'div') {
  return `<${tag} class="network-row" id="net-${key}">
    <svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[key]}"/></svg>
    <span>${label}</span><span class="net-value"></span>${suffix}</${tag}>`;
}

export default {
  mount(root, { signal }) {
    const arrow = '<span class="chevron"></span>';
    root.innerHTML = `
      <div class="access-point">
        <img src="hotspot.svg" alt="">
        <h1 id="net-ssid">—</h1>
        <span id="net-state">读取中</span>
      </div>
      <section><h2>接入管理</h2><div class="ios-group">
        ${row('approval', '访客审批', arrow, 'button')}
        ${row('clients', '已连接设备', arrow, 'button')}
      </div></section>
      <section><h2>无线热点</h2><div class="ios-group">
        ${row('wifi', 'Wi-Fi', '<span class="network-switch"></span>', 'button')}
        ${row('band', '频段与信道')}
        ${row('qr', '共享二维码', arrow, 'button')}
      </div></section>
      <section><h2>蜂窝网络</h2><div class="ios-group">
        ${row('mode', '网络制式')}
        ${row('signal', '信号强度', '<span class="signal-bars"><i></i><i></i><i></i><i></i></span>')}
        ${row('speedtest', '内置一键测速', arrow, 'button')}
      </div></section>`;
    const wifi = root.querySelector('#net-wifi');
    wifi.dataset.op = 'wifi';
    wifi.setAttribute('role', 'switch');
    wifi.onclick = toggleRadio;
    root.querySelector('#net-approval').onclick = () => navigate('wifi', 'approval');
    root.querySelector('#net-clients').onclick = () => navigate('wifi', 'clients');
    root.querySelector('#net-qr').onclick = showWifiQr;
    root.querySelector('#net-speedtest').onclick = () => openSpeedTestModal();
    function renderCounts() {
      const { portal, devices } = state.cache;
      root.querySelector('#net-approval .net-value').textContent = portal?.pending.length || '';
      root.querySelector('#net-clients .net-value').textContent = devices
        ? devices.filter(c => c.online).length + ' 台' : '—';
    }
    renderCounts();
    const counts = ubus.poll(async () => {
      const cache = state.cache;
      const [portalCurrent, devicesCurrent] = await Promise.all([
        cache.readAfterWrites('portal', signal), cache.readAfterWrites('devices', signal)
      ]);
      if (signal.aborted) return;
      const [portal, devices] = await ubus.batch([['melonair', 'portal_status', {}], ['melonair', 'clients_list', {}]]);
      if (signal.aborted) return;
      if (portalCurrent() && portal.ok && portal.data.pending) cache.portal = portal.data;
      if (devicesCurrent() && devices.ok && devices.data.clients) cache.devices = devices.data.clients;
      renderCounts();
    }, 5000);
    signal.addEventListener('abort', counts.stop);
    if (state.status) this.updateStatus(state.status, true);
    else paintSwitch(wifi, null);
    refreshTopbar();
  },

  updateStatus(status, cached = false) {
    const info = status.info || status;
    const wifi = info.wifi;
    const signal = status.sig || status.cell;
    const rsrp = signal?.sig?.rsrp;
    const set = (selector, text) => { document.querySelector(selector).textContent = text; };
    const online = Boolean(info.wan?.up && !info.modem?.data_paused);
    set('#net-state', info.modem?.data_paused ? '蜂窝数据已暂停' : info.wan?.up == null ? '网络状态未知' : online ? '已联网' : '未联网');
    document.getElementById('net-state').classList.toggle('online', online);
    set('#net-ssid', wifi?.ssid || '—');
    const sw = document.getElementById('net-wifi');
    sw.inert = cached;
    paintSwitch(sw, wifi?.up);
    const band = ({ '5g': '5 GHz', '2g': '2.4 GHz' })[wifi?.band] || wifi?.band;
    set('#net-band .net-value', [band, wifi?.channel === 'auto' ? '自动' : wifi?.channel].filter(Boolean).join(' · ') || '—');
    const rat = signal?.sig_src?.toLowerCase();
    set('#net-mode .net-value', ({ nr: '5G SA', lte: '4G LTE' })[rat] || rat || '—');
    set('#net-signal .net-value', rsrp == null ? '—' : rsrp + ' dBm');
    document.querySelectorAll('.signal-bars i').forEach((bar, i) => {
      bar.classList.toggle('lit', rsrp != null && rsrp >= [-125, -110, -100, -90][i]);
    });
  }
};
