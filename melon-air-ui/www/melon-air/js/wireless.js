// UCI configuration belongs to an AP and its referenced radio. Runtime status
// (including a temporary regulatory domain) is not a saved configuration.
import { applyConfig } from './uci-write.js';
import { ubus } from './ubus.js';

export async function readHotspot() {
  const { values } = await ubus.call('uci', 'get', { config: 'wireless' });
  return hotspotFrom(values);
}

function hotspotFrom(values) {
  const aps = Object.entries(values).filter(([, v]) => v['.type'] === 'wifi-iface' && v.mode === 'ap');
  if (aps.length !== 1) throw new Error('无法唯一确定无线热点，请在 LuCI 检查配置');
  const [section, ap] = aps[0];
  const radio = values[ap.device];
  if (radio?.['.type'] !== 'wifi-device') throw new Error('未找到热点对应的无线设备');
  return {
    section, device: ap.device, ap, htmode: radio.htmode, channels: radio.channels,
    disabled: Number(radio.disabled) === 1 || Number(ap.disabled) === 1,
    band: radio.band || '', channel: String(radio.channel ?? ''), country: radio.country || '',
    ssid: ap.ssid || '', key: ap.encryption === 'none' ? '' : ap.key || '',
    hidden: ['1', 1, true].includes(ap.hidden)
  };
}

async function checkHotspot(values, sid) {
  const hotspot = hotspotFrom(values);
  if (hotspot.disabled) return;
  // Reload is asynchronous. Do not confirm on the old AP's first ENABLED response.
  const channels = hotspot.channel === 'auto'
    ? allowedChannels(hotspot.band, hotspot.country, hotspot.htmode) : [hotspot.channel];
  const end = Date.now() + 25000;
  let ready = false;
  let reason = '热点未恢复';
  while (Date.now() < end) {
    await new Promise(resolve => setTimeout(resolve, ready ? 1000 : 1500));
    if (ubus.getSessionId() !== sid) throw new Error('登录会话已变更');
    try {
      const status = await ubus.call('hostapd.' + (hotspot.ap.ifname || 'wlan0'), 'get_status', {},
        { suppressAuthPrompt: true, timeoutMs: 2500 });
      const matches = status.status === 'ENABLED' && status.ssid === hotspot.ssid &&
        channels.includes(String(status.channel));
      if (matches && ready) return;
      ready = matches;
      reason = '热点未稳定运行在已保存的名称和信道上';
    } catch (err) {
      if (err.ubusStatus === 6 || err.rpcCode === -32002) throw err;
      ready = false;
      reason = err.message;
    }
  }
  throw new Error('无法确认热点运行状态：' + reason);
}

export function applyWireless(changes) {
  return applyConfig('wireless', changes, checkHotspot);
}

// SC2355 AP limits from the F50 firmware's lib/wifi-channels.sh (no DFS).
export function allowedChannels(band, country, htmode) {
  if (band === '2g') {
    const max = ['CN', 'JP', 'SG'].includes(country) ? 13 : 11;
    return Array.from({ length: max }, (_, i) => String(i + 1));
  }
  if (band !== '5g' || /^(00|AM|BH|DZ|TG|YE)$/.test(country)) return [];
  const low = ['36', '40', '44', '48'];
  const high = ['149', '153', '157', '161'];
  if (/^(AF|AI|AN|AW|AZ|BL|BT|BW|BY|EG|ET|FO|GE|GF|GI|GL|GP|IM|IR|JP|KE|KH|KW|LK|LS|MA|MF|MQ|MR|MW|NA|OM|PF|PM|QA|RE|RS|SA|SM|SR|SX|SY|TD|TN|TR|TZ|UZ|VA|VC|WF|WS|YT|ZW)$/.test(country)) return low;
  if (/20$/.test(htmode) && !/^(ID|KN|KP|LC)$/.test(country)) high.push('165');
  return /^(BD|BO|BZ|CU|EC|NG|PK)$/.test(country) ? high : low.concat(high);
}

export function radioChanges(current, { band, channel, country }) {
  if (!/^[A-Z]{2}$/.test(country)) throw new Error('请按实际使用地区选择国家码');
  if (!['2g', '5g'].includes(band)) throw new Error('请选择工作频段');
  const values = {};
  if (band !== current.band) {
    values.band = band;
    values.htmode = band === '2g' ? 'HT20' : 'VHT80';
  }
  const allowed = allowedChannels(band, country, values.htmode || current.htmode);
  if (!allowed.length || (channel !== 'auto' && !allowed.includes(channel))) {
    throw new Error('请选择与地区、频段及频宽匹配的信道');
  }
  if (channel !== current.channel) values.channel = channel;
  if (country !== current.country) values.country = country;
  if (values.band || (values.country && current.channels) || (channel === 'auto' && Object.keys(values).length)) {
    const channels = band === '5g' ? allowed.join(' ') : '';
    if (channels !== (current.channels || '')) values.channels = channels;
  }
  return values;
}

export function wifiAction(current, values) {
  if (values.band && values.band !== current.band && !values.channel && current.channel !== 'auto') {
    throw new Error('切换频段时请同时指定新信道或 auto，也可在热点设置中选择');
  }
  return radioChanges(current, { ...current, ...values });
}

// Compare whole occupied blocks first, then the primary channel within a block.
export function channelAdvice(scan, allowed, width) {
  const rows = scan.channels.filter(row => allowed.includes(String(row.channel)) &&
    !Number(row.dfs) && Number.isInteger(row.neighbors) && row.neighbors >= 0);
  if (!rows.some(row => row.neighbors)) return null;
  const block = /80$/.test(width) ? 4 : /40[+-]?$/.test(width) ? 2 : 1;
  const cost = r => r.neighbors + (r.max_rssi != null && r.max_rssi > -65 ? 1 : 0);
  const choices = [];
  for (const row of rows) {
    const n = Number(row.channel);
    if (scan.band === '2g' && ![1, 6, 11].includes(n)) continue;
    const base = n >= 149 ? 149 : 36;
    const start = n - (n - base) % (4 * block);
    const secondary = block === 2 ? n + (width.endsWith('-') ? -4 : 4) : n;
    if (scan.band === '2g' && !allowed.includes(String(secondary))) continue;
    const group = scan.band === '2g' ? rows.filter(r => Math.min(Math.abs(r.channel - n), Math.abs(r.channel - secondary)) < 5) :
      rows.filter(r => r.channel >= start && r.channel < start + block * 4);
    if (scan.band === '5g' && group.length !== block) continue;
    choices.push({ ...row, load: group.reduce((sum, r) => sum + cost(r), 0) });
  }
  choices.sort((a, b) => a.load - b.load || cost(a) - cost(b) ||
    Number(b.channel === scan.current_channel) - Number(a.channel === scan.current_channel));
  return choices[0] || null;
}
