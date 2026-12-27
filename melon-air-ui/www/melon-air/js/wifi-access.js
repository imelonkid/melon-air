import { applyWireless } from './wireless.js';
import { ubus, confirmModal, toast } from './app.js';

export function interfaceName(client) {
  if (client.iface.startsWith('usb')) return 'USB';
  return /^(wlan|phy)/.test(client.iface) || client.signal != null ? 'Wi-Fi' : '其他';
}

export function guestTime(guest) {
  const ts = guest.ts ?? guest.submitted_at;
  return ts ? new Date(ts * 1000).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : guest.time || '—';
}

export async function saveAccess(section, macfilter, maclist) {
  if (macfilter) {
    const [response, portal] = await Promise.all([
      fetch('/cgi-bin/melon-air-peer', {
        headers: { Authorization: 'Bearer ' + ubus.getSessionId() }, cache: 'no-store', redirect: 'error'
      }),
      ubus.call('melonair', 'portal_status')
    ]);
    const peer = response.ok ? await response.json() : null;
    if (!peer?.mac) throw new Error('无法识别当前管理设备，已停止修改接入名单');
    if (maclist.includes(peer.mac) === (macfilter === 'deny')) {
      throw new Error('不能阻止当前管理设备接入');
    }
    if (macfilter === 'deny') {
      if (!Array.isArray(portal.exempted_macs)) throw new Error('无法核对免审批设备');
      if (portal.exempted_macs.some(mac => maclist.includes(mac.toLowerCase()))) {
        throw new Error('不能拉黑免审批设备');
      }
    }
  }
  await applyWireless({ [section]: { macfilter, maclist } });
}

// Re-read the AP after confirmation. Never reinterpret an allow list as a deny list.
export async function blockWifi(client) {
  const mac = client.mac.toLowerCase();
  const confirmed = await confirmModal({
    title: '拉黑并踢出设备？',
    message: `将断开 ${client.name || mac}（${mac}）的 Wi-Fi 连接，并阻止该设备再次接入。`,
    confirmText: '拉黑并踢出', danger: true
  });
  if (!confirmed) return;
  const { values } = await ubus.call('uci', 'get', { config: 'wireless' });
  const aps = Object.entries(values).filter(([, v]) => v['.type'] === 'wifi-iface' && v.mode === 'ap');
  const ap = aps.find(([, v]) => v.ifname === client.iface) || (aps.length === 1 && aps[0]);
  if (!ap) throw new Error('无法确定设备所在的无线热点');
  const [section, config] = ap;
  if (config.macfilter === 'allow') throw new Error('当前使用白名单，请在电脑端调整接入权限');
  const maclist = [...new Set([...(config.maclist || []).map(m => m.toLowerCase()), mac])];
  await saveAccess(section, 'deny', maclist);
  try {
    await ubus.call('hostapd.' + client.iface, 'del_client', { addr: mac, reason: 5, deauth: true, ban_time: 60000 });
    toast('已拉黑并踢出设备', 'success');
    return { maclist, disconnected: true };
  } catch (err) {
    toast('已拉黑，断开连接失败：' + err.message, 'warn');
    return { maclist, disconnected: false };
  }
}
