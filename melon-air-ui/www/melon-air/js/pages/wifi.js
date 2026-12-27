import { generatePassword } from '../password.js';
/**
 * Melon Air — Wi-Fi Hotspot, Clients (QoS + MAC ACL) & USB / Vine WireGuard Page
 * Owns: wifi.js (sub-tabs: hotspot, clients, usb)
 */
import { registerPage, app, ubus, state, paintSwitch } from '../app.js';

import { readHotspot, applyWireless, radioChanges, allowedChannels, channelAdvice } from '../wireless.js';
import { blockWifi, guestTime, interfaceName, saveAccess } from '../wifi-access.js';

const MAC_REGEX = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;
function escapeAttr(str) {
  return app.escapeHtml(String(str ?? '')).replace(/"/g, '&quot;');
}

function tip(key) {
  return typeof app.helpTip === 'function' ? app.helpTip(key) : '';
}

function buildWifiQrString({ ssid, password, hidden }) {
  const esc = s => String(s || '').replace(/([\\;,:"])/g, '\\$1');
  const auth = password ? 'WPA' : 'nopass';
  return `WIFI:T:${auth};S:${esc(ssid)};P:${esc(password)};H:${hidden ? 'true' : 'false'};;`;
}

const wifiPage = {
  _root: null,
  _poller: null,
  _activeTab: 'hotspot',
  _hotspot: null,
  _aclMode: 'off', // 'off' | 'blacklist' | 'whitelist'
  _macList: [],
  _macNotes: new Map(),
  _clients: [],
  _channelScan: null,
  _portal: null,
  _qrVisible: false,
  _qrTimer: null,
  _qrLeft: 0,
  _qrVisHandler: null,

  async mount(container, { subTab, signal }) {
    this._root = container;
    this._signal = signal;
    this._activeTab = ['hotspot', 'clients', 'usb'].includes(subTab) ? subTab : 'hotspot';
    this._hotspotDirty = false;
    this._channelScan = null;
    this._renderShell();
    this._bindEvents();
    this._hideWifiQr();
    this._applyTab(this._activeTab);

    const cache = state.cache;
    paintSwitch(container.querySelector('#wifi-hidden-sw'), cache.hotspot?.hidden);
    if (cache.hotspot) {
      this._renderWirelessSummary(cache.hotspot);
      this._renderAcl();
      container.querySelector('#wifi-running-ch').textContent = cache.hotspot.running || '';
      container.querySelector('#wifi-qr-caption').textContent = '核对密钥后显示二维码';
    }
    this._usbPolicy = null;
    if (cache.usb) this._renderUsb(cache.usb, true);
    container.querySelector('[data-tabpane="wifi:hotspot"]').inert = true;
    container.querySelector('#wifi-portal-sw').inert = true;
    this._portal = cache.portal;
    if (this._portal) this._renderPortal();
    else paintSwitch(container.querySelector('#wifi-portal-sw'), null);
    container.querySelector('#wifi-portal-pending').inert = true;
    if (cache.devices) {
      this._clients = cache.devices.filter(c => c.online || c.stale);
      this._renderClients();
      container.querySelector('#wifi-clients-tbody').inert = true;
    }

    await Promise.allSettled([
      this._loadWirelessUci(),
      this._loadClients(),
      this._loadPortalStatus({ silent: true }),
      this._loadUsbAndVine()
    ]);

    if (signal.aborted) return;
    this._poller = ubus.poll(() => {
      this._loadClients({ silent: true });
      if (this._activeTab === 'clients') this._loadPortalStatus({ silent: true });
    }, 5000, { immediate: false });
  },

  resetSession() {
    this._portal = null;
    this._clients = [];
    this._hotspot = null;
    this._macList = [];
    this._macNotes.clear();
  },

  unmount() {
    if (this._poller) {
      this._poller.stop();
      this._poller = null;
    }
    this._hideWifiQr();
    if (this._qrVisHandler) {
      document.removeEventListener('visibilitychange', this._qrVisHandler);
      this._qrVisHandler = null;
    }
    this._root = null;
    this._hotspot = null;
  },

  onSubTab(subTab) {
    if (!this._root) return;
    const next = ['hotspot', 'clients', 'usb'].includes(subTab) ? subTab : 'hotspot';
    if (next !== 'hotspot') this._hideWifiQr();
    this._applyTab(next);
    if (next === 'hotspot' && !this._hotspotDirty) this._loadWirelessUci();
    if (next === 'clients') {
      this._loadClients({ silent: true });
      this._loadPortalStatus({ silent: true });
    }
    if (next === 'usb') this._loadUsbAndVine();
  },

  _renderShell() {
    this._root.innerHTML = `
      <div class="page-tabs">
        <div class="tab-strip" data-tabgroup="wifi">
          <button class="tab-btn active" data-tab="hotspot">无线热点设置</button>
          <button class="tab-btn" data-tab="clients">终端限速与黑白名单 <span class="pill gray num" id="wifi-tab-client-cnt" style="font-size:10.5px;padding:1px 7px">0</span></button>
          <button class="tab-btn" data-tab="usb">USB 协议与 Vine 组网</button>
        </div>
        <span class="pill gray num" id="wifi-top-status" style="margin-bottom:6px">—</span>
      </div>

      <button class="btn sm" id="wifi-config-retry" hidden>重新读取热点配置</button>
      <!-- Tab 1: Hotspot Settings -->
      <div class="tab-pane active" data-tabpane="wifi:hotspot">
        <div class="grid-2" style="grid-template-columns:1.5fr 1fr">
          <div class="card">
            <div class="card-hd">
              <span class="card-title">无线热点基础与安全设置</span>
              <span class="card-sub">F50 单频硬件（5GHz / 2.4GHz 二选一）</span>
            </div>
            <div style="margin-bottom:14px">
              <label class="field-lbl">工作频段 ${tip('wifi_band')}</label>
              <div class="seg" id="wifi-band-seg">
                <button data-band="5g">5 GHz 高速</button>
                <button data-band="2g">2.4 GHz 穿墙</button>
              </div>
            </div>
            <div class="grid-2" style="margin-bottom:14px">
              <div>
                <label class="field-lbl">无线名称 (SSID 自定义)</label>
                <input class="input" id="wifi-ssid-in" placeholder="请输入热点名称" />
              </div>
              <div>
                <label class="field-lbl">Wi-Fi 连接密码 (WPA2-PSK)</label>
                <div style="display:flex;gap:6px">
                  <input class="input num" id="wifi-pwd-in" type="password" autocomplete="new-password" placeholder="至少 8 位字符" />
                  <button class="btn sm" id="wifi-pwd-toggle" type="button">显示</button>
                  <button class="btn sm" id="wifi-pwd-gen" type="button" title="生成 12 位密码，含大小写字母、数字和标点">生成</button>
                  <button class="btn sm" id="wifi-pwd-copy" type="button" title="复制 Wi-Fi 密码">复制</button>
                </div>
              </div>
            </div>
            <div class="grid-2" style="margin-bottom:14px">
              <div>
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:5px">
                  <label class="field-lbl" style="margin-bottom:0">无线信道 ${tip('wifi_channel')}</label>
                  <button class="btn sm" id="wifi-btn-scan-ch" type="button" style="padding:2px 8px;font-size:11px">扫描周边网络</button>
                </div>
                <select class="select" id="wifi-ch-in"></select>
                <div id="wifi-running-ch" class="toggle-sub"></div>
                <div id="wifi-advice" class="toggle-sub" aria-live="polite"></div>
              </div>
              <div>
                <label class="field-lbl">国家码</label>
                <select class="select" id="wifi-country-in">
                  <option value="" disabled selected>未配置，请选择</option>
                  <option value="CN">CN (中国)</option>
                  <option value="US">US (美国)</option>
                  <option value="JP">JP (日本)</option>
                  <option value="SG">SG (新加坡)</option>
                </select>
              </div>
            </div>
            <div class="toggle-row" style="margin-bottom:14px">
              <div>
                <div class="toggle-name">隐藏无线网络 (Hidden SSID) ${tip('wifi_hidden')}</div>
                <div class="toggle-sub">开启后附近设备搜不到热点名，需手动输入名称连接</div>
              </div>
              <button class="switch" id="wifi-hidden-sw" type="button"></button>
            </div>
            <p class="card-sub" role="status" id="wifi-config-note">正在读取热点配置…</p>
            <button class="btn primary" id="wifi-btn-save" disabled>保存并应用热点设置</button>
          </div>

          <div class="card" style="display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">
            <div style="font-size:14px;font-weight:700;margin-bottom:4px">扫码快速连接热点</div>
            <div style="font-size:12px;color:var(--muted);margin-bottom:14px" id="wifi-qr-caption">等待读取热点配置</div>
            <div id="wifi-qr-box" class="qr-guard-box" style="width:176px;height:176px;padding:12px;border-radius:14px;border:1px solid var(--line);background:var(--surface-soft);display:flex;align-items:center;justify-content:center;margin-bottom:12px"></div>
            <div class="qr-ctrl-row">
              <button class="btn sm" id="wifi-qr-toggle" type="button" disabled>显示二维码（60 秒）</button>
              <span class="qr-countdown num" id="wifi-qr-timer" style="display:none"></span>
            </div>
            <span class="qr-sec-note" id="wifi-qr-note">二维码含 Wi-Fi 明文密码，展示 60 秒后自动隐藏；建议配合「扫码准入审批」防泄露。</span>
          </div>
        </div>
      </div>

      <!-- Tab 2: Clients QoS, QR Portal Admission & MAC ACL -->
      <div class="tab-pane" data-tabpane="wifi:clients">
        <div class="card" id="wifi-portal-card">
          <div class="card-hd" style="flex-wrap:wrap;gap:10px">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span class="card-title">访客审批<span class="desktop-only"> (Captive Portal)</span> ${tip('wifi_portal')}</span>
              <span class="pill gray" id="wifi-portal-pill">—</span>
            </div>
            <div style="display:flex;align-items:center;gap:10px">
              <span class="card-sub">USB 与当前管理员 MAC 永久豁免（防锁死）</span>
              <button class="switch" id="wifi-portal-sw" type="button"></button>
            </div>
          </div>

          <div class="form-grid" style="display:grid;grid-template-columns:168px minmax(0,1fr);gap:16px;align-items:start">
            <div style="display:flex;flex-direction:column;align-items:center;text-align:center;padding:12px;border-radius:12px;background:var(--surface-soft);border:1px solid var(--line)">
              <div id="wifi-portal-qr" style="width:136px;height:136px;padding:8px;border-radius:10px;background:#fff;display:flex;align-items:center;justify-content:center;margin-bottom:8px"></div>
              <div style="font-size:11.5px;font-weight:600;margin-bottom:4px">访客扫码申请上网</div>
              <button class="btn sm" id="wifi-portal-copy-url" style="font-size:11px;padding:3px 8px">复制入口链接</button>
            </div>

            <div style="display:flex;flex-direction:column;gap:12px;min-width:0">
              <div>
                <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px">
                  <span style="font-size:13px;font-weight:650">待审批队列 <span class="pill amber num" id="wifi-portal-pending-cnt" style="font-size:10.5px;padding:1px 7px;margin-left:4px">0</span></span>
                  <button class="btn sm" id="wifi-portal-refresh" style="font-size:11.5px">↻ 刷新队列</button>
                </div>
                <div id="wifi-portal-pending" style="display:flex;flex-direction:column;gap:8px">
                  <div class="card-sub" style="padding:8px 0">暂无待审批访客申请（批准后的设备会直接进入下方准入设备列表）</div>
                </div>
              </div>
            </div>
          </div>
        </div>

        <div class="card">
          <div class="card-hd">
            <span class="card-title" id="wifi-clients-title">设备列表<span class="desktop-only">（准入状态、单设备限速与 Clash 分流）</span></span>
            <span class="card-sub num" id="wifi-acl-hint">接入策略读取中…</span>
          </div>
          <div class="table-wrap">
          <table class="clean-tbl num client-list">
            <thead>
              <tr>
                <th>设备名称</th>
                <th>接口</th>
                <th>IP / MAC 地址</th>
                <th>状态 / 速率</th>
                <th>单设备限速 (QoS)</th>
                <th>开启 Clash</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody id="wifi-clients-tbody">
              <tr><td colspan="7" style="color:var(--muted);text-align:center;padding:18px">正在加载在线设备…</td></tr>
            </tbody>
          </table>
          </div>
        </div>

        <div class="card" id="wifi-acl-card" inert>
          <div class="card-hd" style="flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:12px;flex-wrap:wrap">
              <span class="card-title">接入访问控制（MAC 黑白名单）</span>
              <div class="seg" id="wifi-acl-seg">
                <button data-acl="off">关闭</button>
                <button data-acl="blacklist">黑名单（禁止接入）</button>
                <button data-acl="whitelist">白名单（仅允许接入）</button>
              </div>
            </div>
          </div>
          <div class="form-grid" style="display:grid;grid-template-columns:1fr 1fr auto;gap:10px;margin-bottom:14px">
            <input class="input" id="wifi-acl-name" placeholder="设备备注名（如：陌生手机）" />
            <input class="input num" id="wifi-acl-mac" placeholder="MAC 地址，如 AA:BB:CC:11:22:33" />
            <button class="btn primary" id="wifi-acl-add" style="white-space:nowrap">+ 添加到当前名单</button>
          </div>
          <div class="table-wrap">
          <table class="clean-tbl num">
            <thead>
              <tr>
                <th>备注名</th>
                <th>MAC 地址</th>
                <th>规则类型</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody id="wifi-acl-tbody">
              <tr><td colspan="4" style="color:var(--muted);text-align:center;padding:18px">正在读取名单…</td></tr>
            </tbody>
          </table>
          </div>
        </div>
      </div>

      <!-- Tab 3: USB & Vine WireGuard -->
      <div class="tab-pane" data-tabpane="wifi:usb">
        <div class="card">
          <div class="card-hd">
            <span class="card-title">USB 共享协议与 Vine WireGuard 内网隧道</span>
            <span class="pill gray num" id="wifi-vine-pill">Vine 状态检查中…</span>
          </div>
          <div class="toggle-row">
            <div>
              <div class="toggle-name">USB 网卡协议 ${tip('usb_proto')}</div>
              <div class="toggle-sub num" id="wifi-usb-sub">正在检测 USB 协商速率…</div>
            </div>
            <div class="seg" id="wifi-usb-seg" inert>
              <button data-proto="ncm">NCM</button>
              <button data-proto="rndis">RNDIS</button>
              <button data-proto="ecm">ECM</button>
              <button data-proto="multi">MULTI</button>
            </div>
          </div>
          <div class="toggle-row">
            <div>
              <div class="toggle-name">Vine WireGuard 异地组网</div>
              <div class="toggle-sub num" id="wifi-vine-sub">后台零公网暴露 · 加密点对点直连</div>
            </div>
            <button class="btn sm" id="wifi-vine-refresh">刷新状态</button>
          </div>
        </div>
      </div>
    `;
  },

  _bindEvents() {
    const r = this._root;
    r.querySelectorAll('[data-tabgroup="wifi"] .tab-btn').forEach(btn => {
      btn.addEventListener('click', () => app.navigate('wifi', btn.dataset.tab));
    });

    r.querySelector('#wifi-config-retry').addEventListener('click', () => this._loadWirelessUci());
    r.querySelector('#wifi-qr-toggle')?.addEventListener('click', () => {
      if (this._qrVisible) this._hideWifiQr();
      else this._revealWifiQr();
    });
    this._qrVisHandler = () => {
      if (document.hidden && this._qrVisible) this._hideWifiQr();
    };
    document.addEventListener('visibilitychange', this._qrVisHandler);
    const hotspot = r.querySelector('[data-tabpane="wifi:hotspot"]');
    const dirty = () => { this._hotspotDirty = true; };
    hotspot.addEventListener('input', dirty);
    hotspot.addEventListener('change', dirty);
    hotspot.addEventListener('click', event => {
      if (event.target.closest('#wifi-band-seg button, #wifi-pwd-gen, #wifi-hidden-sw')) dirty();
    });
    // Hotspot controls
    r.querySelectorAll('#wifi-band-seg button').forEach(btn => {
      btn.addEventListener('click', () => {
        if (this._band === btn.dataset.band) return;
        this._band = btn.dataset.band;
        this._channel = this._band === this._hotspot.band ? this._hotspot.channel : 'auto';
        this._channelScan = null;
        r.querySelectorAll('#wifi-band-seg button').forEach(b => b.classList.toggle('active', b === btn));
        this._populateChannels();
        this._syncQrPreview();
      });
    });

    r.querySelector('#wifi-ch-in').addEventListener('change', e => {
      this._channel = e.target.value;
    });
    r.querySelector('#wifi-country-in').addEventListener('change', () => {
      this._channelScan = null;
      if (!this._allowedChannels().includes(this._channel) && this._channel !== 'auto') this._channel = '';
      this._populateChannels();
      r.querySelector('#wifi-config-note').textContent = '保存后将按选择的国家码应用无线规则。';
    });
    r.querySelector('#wifi-ssid-in').addEventListener('input', () => this._syncQrPreview());
    r.querySelector('#wifi-pwd-in').addEventListener('input', () => this._syncQrPreview());
    r.querySelector('#wifi-pwd-toggle').addEventListener('click', e => {
      const inp = r.querySelector('#wifi-pwd-in');
      const isPwd = inp.type === 'password';
      inp.type = isPwd ? 'text' : 'password';
      e.currentTarget.textContent = isPwd ? '隐藏' : '显示';
    });
    r.querySelector('#wifi-pwd-gen').addEventListener('click', () => {
      const inp = r.querySelector('#wifi-pwd-in');
      const pwd = generatePassword(12);
      inp.value = pwd;
      inp.type = 'text';
      r.querySelector('#wifi-pwd-toggle').textContent = '隐藏';
      this._syncQrPreview();
      app.toast('已生成 12 位密码，含大小写字母、数字和标点，记得点击保存应用', 'success');
    });
    r.querySelector('#wifi-pwd-copy').addEventListener('click', () => {
      const pwd = r.querySelector('#wifi-pwd-in').value;
      if (!pwd) return app.toast('当前未设置密码', 'warn');
      app.copyText(pwd, 'Wi-Fi 密码');
    });
    r.querySelector('#wifi-btn-scan-ch').addEventListener('click', () => this._scanChannels());
    r.querySelector('#wifi-hidden-sw').addEventListener('click', e => {
      paintSwitch(e.currentTarget, !e.currentTarget.classList.contains('on'));
      this._syncQrPreview();
    });
    r.querySelector('#wifi-btn-save').addEventListener('click', () => this._saveHotspot());

    // Portal controls
    r.querySelector('#wifi-portal-sw').addEventListener('click', () => this._togglePortal());
    r.querySelector('#wifi-portal-refresh').addEventListener('click', () => this._loadPortalStatus({ silent: false }));
    r.querySelector('#wifi-portal-copy-url').addEventListener('click', () => {
      const url = this._portal?.portal_url || `${window.location.origin}/melon-air/portal.html`;
      app.copyText(url, '访客准入链接');
    });

    // ACL controls
    r.querySelectorAll('#wifi-acl-seg button').forEach(btn => {
      btn.addEventListener('click', () => this._setAclMode(btn.dataset.acl));
    });
    r.querySelector('#wifi-acl-add').addEventListener('click', () => this._addAclEntry());

    // USB & Vine controls
    r.querySelectorAll('#wifi-usb-seg button').forEach(btn => {
      btn.addEventListener('click', () => this._setUsbProto(btn.dataset.proto));
    });
    r.querySelector('#wifi-vine-refresh').addEventListener('click', () => this._loadUsbAndVine({ notify: true }));
  },

  _applyTab(tab) {
    this._activeTab = tab;
    if (!this._root) return;
    this._root.querySelectorAll('[data-tabgroup="wifi"] .tab-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    this._root.querySelectorAll('[data-tabpane^="wifi:"]').forEach(p => {
      p.classList.toggle('active', p.dataset.tabpane === `wifi:${tab}`);
    });
  },

  _allowedChannels() {
    const country = this._root.querySelector('#wifi-country-in').value;
    return allowedChannels(this._band, country, this._band === this._hotspot?.band ? this._hotspot.htmode : '');
  },

  _populateChannels() {
    if (!this._root) return;
    const sel = this._root.querySelector('#wifi-ch-in');
    const baseOpts = this._allowedChannels().map(val => ({ val, label: '信道 ' + val }));
    if (baseOpts.length) baseOpts.unshift({ val: 'auto', label: '自动选择（推荐）' });
    const scan = this._channelScan;
    const scanMap = new Map(scan?.channels.map(row => [String(row.channel), row]));
    const best = scan && channelAdvice(scan, this._allowedChannels(), this._hotspot.htmode);
    const advice = this._root.querySelector('#wifi-advice');
    advice.replaceChildren();
    if (best) {
      advice.textContent = '建议使用信道 ' + best.channel + ' · 同信道热点 ' + best.neighbors + ' 个 ';
      const adopt = document.createElement('button');
      adopt.className = 'btn sm';
      adopt.textContent = '采用建议';
      adopt.onclick = () => {
        this._channel = sel.value = String(best.channel);
        advice.textContent = '已选信道 ' + best.channel + '，保存后生效';
      };
      advice.append(adopt);
    } else if (scan) advice.textContent = '有效扫描数据不足，保留原设置。';

    sel.innerHTML = baseOpts.map(o => {
      const info = scanMap.get(String(o.val));
      let label = o.label;
      if (info) {
        const aps = info.neighbors ?? info.aps ?? info.count ?? 0;
        const isRec = String(best?.channel) === o.val;
        const dfsTag = this._band === '5g' && info.dfs === 0 ? ' · 无 DFS' : '';
        const tag = isRec ? '★ 推荐' : (aps >= 4 ? '较忙' : '良好');
        label = `信道 ${o.val} (${aps} 邻区 · ${tag}${dfsTag})`;
      }
      return `<option value="${o.val}">${app.escapeHtml(label)}</option>`;
    }).join('');

    if (!this._channel) {
      const empty = new Option('未配置，请选择', '');
      empty.disabled = true;
      sel.add(empty, 0);
    } else if (!baseOpts.some(o => o.val === this._channel)) {
      const saved = new Option('原信道 ' + this._channel + '（请重新选择）', this._channel);
      saved.disabled = true;
      sel.add(saved);
    }
    sel.value = this._channel;
  },

  async _scanChannels() {
    const btn = this._root?.querySelector('#wifi-btn-scan-ch');
    if (btn) { btn.disabled = true; btn.textContent = '扫描中…'; }
    try {
      const signal = this._signal;
      const band = this._band;
      this._channelScan = null;
      this._populateChannels();
      if (band !== this._hotspot.band) throw new Error('请先保存频段变更，再扫描该频段');
      const res = await ubus.call('melonair', 'wifi_channel_scan', { iface: this._hotspot.ap.ifname || 'wlan0', radio: this._hotspot.device });
      if (signal.aborted || band !== this._band) return;
      if (res.band && res.band !== band) throw new Error('扫描结果与所选频段不一致');
      this._channelScan = res;
      this._populateChannels();
    } catch (err) {
      app.toast(`信道扫描失败：${err.message}`, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '扫描周边网络'; }
    }
  },

  // ============ Captive Portal QR Admission Control ============
  async _loadPortalStatus({ silent = false } = {}) {
    if (!this._root) return;
    try {
      const current = await state.cache.readAfterWrites('portal', this._signal);
      if (!current()) return;
      const res = await ubus.call('melonair', 'portal_status', {});
      if (!current()) return;
      this._portal = state.cache.portal = res;
      this._root.querySelector('#wifi-portal-sw').inert = res.enabled == null;
      this._root.querySelector('#wifi-portal-pending').inert = false;
      this._renderPortal();
      if (!silent) app.toast('已刷新扫码准入队列', 'success');
    } catch (err) {
      if (!silent) app.toast(`加载准入状态失败：${err.message}`, 'error');
    }
  },

  _renderPortal() {
    if (!this._root) return;
    const p = this._portal || {};
    const enabled = Number(p.enabled) === 1;
    const portalUrl = p.portal_url || `${window.location.origin}/melon-air/portal.html`;
    const pending = Array.isArray(p.pending) ? p.pending : [];
    const approved = Array.isArray(p.approved) ? p.approved : [];

    const pill = this._root.querySelector('#wifi-portal-pill');
    if (pill) {
      pill.className = `pill ${enabled ? 'green' : 'gray'}`;
      pill.textContent = enabled ? '已开启拦截审批' : '未启用';
    }
    paintSwitch(this._root.querySelector('#wifi-portal-sw'), enabled);
    this._updateWifiQrNote();

    const qrBox = this._root.querySelector('#wifi-portal-qr');
    if (qrBox && !qrBox.dataset.renderedUrl || (qrBox && qrBox.dataset.renderedUrl !== portalUrl)) {
      qrBox.innerHTML = app.renderQrSvg(portalUrl, 120);
      qrBox.dataset.renderedUrl = portalUrl;
    }

    const pendCnt = this._root.querySelector('#wifi-portal-pending-cnt');
    if (pendCnt) pendCnt.textContent = String(pending.length);

    const pendEl = this._root.querySelector('#wifi-portal-pending');
    if (pendEl) {
      // Do not clobber pending queue while admin is actively editing an input/select inside it
      const ae = document.activeElement;
      const isEditingField = Boolean(ae && pendEl.contains(ae) && (ae.tagName === 'INPUT' || ae.tagName === 'SELECT'));
      if (isEditingField && pending.length && pendEl.querySelector('.portal-pend-item')) {
        // skip rebuild while focused on an input/select
      } else if (!pending.length) {
        pendEl.innerHTML = '<div class="card-sub" style="padding:6px 0">暂无待审批访客申请（批准后的设备会直接进入下方准入设备列表）</div>';
      } else {
        pendEl.innerHTML = pending.map(g => {
          const mac = String(g.mac || '').toUpperCase();
          return `
            <div class="portal-pend-item" data-mac="${escapeAttr(mac)}" data-ip="${escapeAttr(g.ip || '')}" style="padding:10px 12px;border-radius:10px;background:var(--surface-soft);border:1px solid var(--line);display:flex;flex-direction:column;gap:8px">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap">
                <div>
                  <b>${app.escapeHtml(g.name || '访客设备')}</b>
                  <span class="card-sub num" style="margin-left:8px">${app.escapeHtml(g.ip || '--')} · ${app.escapeHtml(mac)}</span>
                </div>
                <span class="card-sub num">${app.escapeHtml(g.created || guestTime(g))}</span>
              </div>
              ${g.note ? `<div style="font-size:12px;color:var(--muted)">留言：${app.escapeHtml(g.note)}</div>` : ''}
              <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center">
                <input class="input portal-in-name" value="${escapeAttr(g.name || '')}" placeholder="备注名" style="width:120px;padding:4px 8px;font-size:12px" />
                <select class="select sm portal-in-limit">
                  <option value="0">不限速</option>
                  <option value="5">限速 5M</option>
                  <option value="10" selected>限速 10M</option>
                  <option value="20">限速 20M</option>
                  <option value="50">限速 50M</option>
                </select>
                <select class="select sm portal-in-bypass">
                  <option value="1" selected>仅直连 (省流量)</option>
                  <option value="0">走 Clash 代理</option>
                </select>
                <select class="select sm portal-in-ttl">
                  <option value="2">2 小时</option>
                  <option value="24" selected>24 小时</option>
                  <option value="0">永久放行</option>
                </select>
                <button class="btn primary sm portal-btn-approve" data-mac="${escapeAttr(mac)}">批准放行</button>
                <button class="btn sm danger portal-btn-reject" data-mac="${escapeAttr(mac)}">拒绝</button>
              </div>
            </div>`;
        }).join('');

        pendEl.querySelectorAll('.portal-btn-approve').forEach(btn => {
          btn.addEventListener('click', () => {
            const row = btn.closest('.portal-pend-item');
            this._approvePortalGuest({
              mac: btn.dataset.mac,
              ip: row.dataset.ip || '',
              name: row.querySelector('.portal-in-name').value.trim() || '访客设备',
              limit_mbps: Number(row.querySelector('.portal-in-limit').value) || 0,
              bypass: Number(row.querySelector('.portal-in-bypass').value) || 0,
              ttl_hours: Number(row.querySelector('.portal-in-ttl').value) || 0
            });
          });
        });
        pendEl.querySelectorAll('.portal-btn-reject').forEach(btn => {
          btn.addEventListener('click', () => this._rejectPortalGuest(btn.dataset.mac));
        });
      }
    }

    // Keep unified device table in sync with latest approved guests & portal mode
    this._renderClients();
  },

  async _togglePortal() {
    const sw = this._root.querySelector('#wifi-portal-sw');
    const next = !sw.classList.contains('on');
    sw.disabled = true;
    try {
      await state.cache.write('portal', () => ubus.call('melonair', 'portal_toggle', { enabled: next ? 1 : 0 }));
      if (!sw.isConnected) return;
      this._portal.enabled = Number(next);
      paintSwitch(sw, next);
      app.toast(next ? '已开启扫码审批准入（USB 与管理员已豁免）✓' : '已关闭扫码审批准入', 'success');
      await this._loadPortalStatus({ silent: true });
    } catch (err) {
      app.toast(`切换准入开关失败：${err.message}`, 'error');
    } finally {
      sw.disabled = false;
    }
  },

  async _approvePortalGuest(payload) {
    try {
      await state.cache.write('portal', () => ubus.call('melonair', 'portal_approve', {
        ...payload,
        mac: payload.mac.toLowerCase()
      }));
      app.toast(`已批准放行 ${payload.name} ✓`, 'success');
      await Promise.allSettled([this._loadPortalStatus({ silent: true }), this._loadClients({ silent: true })]);
    } catch (err) {
      app.toast(`批准放行失败：${err.message}`, 'error');
    }
  },

  async _rejectPortalGuest(mac) {
    try {
      await state.cache.write('portal', () => ubus.call('melonair', 'portal_reject', { mac: mac.toLowerCase(), block: 0 }));
      app.toast(`已拒绝 ${mac} 的上网申请`, 'info');
      await this._loadPortalStatus({ silent: true });
    } catch (err) {
      app.toast(`拒绝操作失败：${err.message}`, 'error');
    }
  },

  async _revokePortalGuest(mac) {
    try {
      await state.cache.write('portal', () => ubus.call('melonair', 'portal_revoke', { mac: mac.toLowerCase() }));
      app.toast(`已撤销 ${mac} 的放行权限`, 'success');
      await this._loadPortalStatus({ silent: true });
    } catch (err) {
      app.toast(`撤销失败：${err.message}`, 'error');
    }
  },

  _hideWifiQr() {
    if (this._qrTimer) { clearInterval(this._qrTimer); this._qrTimer = null; }
    this._qrVisible = false;
    this._qrLeft = 0;
    if (!this._root) return;
    const qrBox = this._root.querySelector('#wifi-qr-box');
    const btn = this._root.querySelector('#wifi-qr-toggle');
    const timerEl = this._root.querySelector('#wifi-qr-timer');
    if (qrBox) {
      qrBox.style.background = 'var(--surface-soft)';
      qrBox.innerHTML = `<div class="qr-shield">
        <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>
        <span>默认已隐藏</span>
      </div>`;
    }
    if (btn) btn.textContent = '显示二维码（60 秒）';
    if (timerEl) { timerEl.style.display = 'none'; timerEl.textContent = ''; }
  },

  _revealWifiQr() {
    if (!this._root || !this._hotspot) return;
    const ssid = this._root.querySelector('#wifi-ssid-in').value;
    const pwd = this._root.querySelector('#wifi-pwd-in').value;
    const hidden = this._root.querySelector('#wifi-hidden-sw').classList.contains('on');
    const encryption = this._hotspot.ap.encryption;
    if (!ssid || (!pwd && encryption !== 'none')) return;

    if (this._qrTimer) { clearInterval(this._qrTimer); this._qrTimer = null; }
    this._qrVisible = true;
    this._qrLeft = 60;
    const qrBox = this._root.querySelector('#wifi-qr-box');
    const btn = this._root.querySelector('#wifi-qr-toggle');
    const timerEl = this._root.querySelector('#wifi-qr-timer');
    if (qrBox) {
      qrBox.style.background = '#fff';
      qrBox.innerHTML = app.renderQrSvg(buildWifiQrString({ ssid, password: pwd, hidden }), 148);
    }
    if (btn) btn.textContent = '立即隐藏';
    if (timerEl) {
      timerEl.style.display = '';
      timerEl.textContent = `${this._qrLeft}s 后自动隐藏`;
    }
    this._qrTimer = setInterval(() => {
      this._qrLeft--;
      if (this._qrLeft <= 0) {
        this._hideWifiQr();
        return;
      }
      if (timerEl) timerEl.textContent = `${this._qrLeft}s 后自动隐藏`;
    }, 1000);
  },

  _updateWifiQrNote() {
    if (!this._root) return;
    const note = this._root.querySelector('#wifi-qr-note');
    if (!note) return;
    const portalOn = Boolean(this._portal?.enabled);
    note.textContent = portalOn
      ? '已开启扫码准入审批：访客扫码连入后仍需审批并可设有效期。'
      : '二维码含 Wi-Fi 明文密码，展示 60 秒后自动隐藏；建议配合「扫码准入审批」防泄露。';
    note.classList.toggle('safe', portalOn);
  },

  _syncQrPreview() {
    if (!this._root || !this._hotspot) return;
    const ssid = this._root.querySelector('#wifi-ssid-in').value;
    const pwd = this._root.querySelector('#wifi-pwd-in').value;
    const hidden = this._root.querySelector('#wifi-hidden-sw').classList.contains('on');
    const caption = this._root.querySelector('#wifi-qr-caption');
    const qrBox = this._root.querySelector('#wifi-qr-box');
    const btn = this._root.querySelector('#wifi-qr-toggle');

    const encryption = this._hotspot.ap.encryption;
    if (!ssid || (!pwd && encryption !== 'none')) {
      caption.textContent = '热点名称或密钥不完整，无法生成二维码';
      this._hideWifiQr();
      if (btn) btn.disabled = true;
      return;
    }
    const auth = !pwd ? '开放网络' : encryption === 'none' || encryption === 'psk2' ? 'WPA2-PSK' : encryption;
    caption.textContent = `${ssid} · ${auth} · ${hidden ? '已隐藏 SSID' : '公开可见'}`;
    if (btn) btn.disabled = false;
    this._updateWifiQrNote();
    if (this._qrVisible) {
      qrBox.style.background = '#fff';
      qrBox.innerHTML = app.renderQrSvg(buildWifiQrString({ ssid, password: pwd, hidden }), 148);
    } else {
      this._hideWifiQr();
    }
  },

  async _loadWirelessUci() {
    const signal = this._signal;
    const current = state.cache.beginRead('hotspot', signal);
    const note = this._root.querySelector('#wifi-config-note');
    const retry = this._root.querySelector('#wifi-config-retry');
    retry.hidden = true;
    try {
      const hotspot = await readHotspot();
      if (!current() || this._hotspotDirty) return;
      this._hotspot = hotspot;
      this._channelScan = null;
      const running = this._root.querySelector('#wifi-running-ch');
      ubus.call('hostapd.' + (hotspot.ap.ifname || 'wlan0'), 'get_status', {}, { suppressAuthPrompt: true })
        .then(status => {
          if (!signal.aborted && this._hotspot === hotspot) running.textContent = summary.running =
            status.status === 'ENABLED' && status.channel ? '当前运行信道 ' + status.channel : '热点未运行';
        }, () => { if (current() && this._hotspot === hotspot) running.textContent = '运行信道未知'; });
      const { ssid, band, channel, country, hidden, ap: i } = hotspot;
      const summary = { ssid, band, channel, country, hidden };
      state.cache.hotspot = summary;
      const mf = i.macfilter || '';
      this._aclMode = mf === 'deny' ? 'blacklist' : mf === 'allow' ? 'whitelist' : 'off';
      this._macList = Array.isArray(i.maclist) ? i.maclist.map(m => String(m).toUpperCase()) : [];

      this._renderWirelessSummary(summary);
      const password = this._root.querySelector('#wifi-pwd-in');
      password.value = hotspot.key;
      if (!hotspot.key && i.encryption !== 'none') password.placeholder = '未读取到密钥，留空保持原配置';
      this._root.querySelector('#wifi-btn-save').disabled = false;
      this._root.querySelector('#wifi-acl-card').inert = false;
      this._root.querySelector('[data-tabpane="wifi:hotspot"]').inert = false;
      paintSwitch(this._root.querySelector('#wifi-hidden-sw'), hidden);
      this._syncQrPreview();
      this._renderAcl();
    } catch (err) {
      if (!current() || this._hotspotDirty) return;
      retry.hidden = false;
      note.textContent = '无法读取当前热点配置，已暂停编辑。' + err.message;
      app.toast(note.textContent, 'error');
    }
  },

  _renderWirelessSummary({ ssid, band, channel, country }) {
    this._root.querySelector('#wifi-config-note').textContent =
      country && country !== '00' ? '' : '国家码未配置，重启后 5 GHz 热点可能无法启动。请按使用地区选择。';
    this._band = band;
    this._channel = channel;
    this._root.querySelectorAll('#wifi-band-seg button').forEach(b => b.classList.toggle('active', b.dataset.band === band));
    this._root.querySelector('#wifi-ssid-in').value = ssid;
    const select = this._root.querySelector('#wifi-country-in');
    if (country && !Array.from(select.options).some(o => o.value === country)) {
      select.add(new Option(country === '00' ? '00（世界域，请选择使用地区）' : country, country));
    }
    select.value = country;
    this._populateChannels();
    const freq = ({ '2g': '2.4 GHz', '5g': '5 GHz' })[band] || '频段未配置';
    this._root.querySelector('#wifi-top-status').textContent = `${freq} · ${ssid || '名称未配置'}`;
  },

  async _saveHotspot() {
    const current = this._hotspot;
    const signal = this._signal;
    const ssid = this._root.querySelector('#wifi-ssid-in').value;
    const key = this._root.querySelector('#wifi-pwd-in').value;
    const channel = this._root.querySelector('#wifi-ch-in').value;
    const country = this._root.querySelector('#wifi-country-in').value;
    const hidden = this._root.querySelector('#wifi-hidden-sw').classList.contains('on');
    if (!ssid.trim()) return app.toast('SSID 名称不能为空', 'warn');
    const iface = {};
    if (ssid !== current.ssid) iface.ssid = ssid;
    if (hidden !== current.hidden) iface.hidden = hidden ? '1' : '0';
    if (key !== current.key) {
      if (key && key.length < 8) return app.toast('WPA2 密码至少需要 8 位字符', 'warn');
      iface.key = key;
      if (!key) iface.encryption = 'none';
      else if (current.ap.encryption === 'none') iface.encryption = 'psk2';
    }

    const btn = this._root.querySelector('#wifi-btn-save');
    try {
      const radio = radioChanges(current, { band: this._band, channel, country });
      btn.disabled = true;
      if (iface.encryption === 'none') {
        const ok = await app.confirmModal({
          title: '关闭热点加密？', message: '清空密码后，附近的人无需密码即可连接此热点。',
          confirmText: '改为开放热点', danger: true
        });
        if (!ok || signal.aborted) return;
      }
      btn.textContent = '应用中…';
      const changed = await applyWireless({ [current.device]: radio, [current.section]: iface });
      if (signal.aborted) return;
      if (!changed) return app.toast('热点配置没有变化', 'info');
      this._root.querySelector('[data-tabpane="wifi:hotspot"]').inert = true;
      this._root.querySelector('#wifi-acl-card').inert = true;
      this._hotspotDirty = false;
      delete state.cache.hotspot;
      app.toast('热点配置已回读并确认', 'success');
      await this._loadWirelessUci();
    } catch (err) {
      if (!signal.aborted) app.toast(`保存热点配置失败：${err.message}`, 'error');
    } finally {
      btn.disabled = btn.closest('[data-tabpane]').inert;
      btn.textContent = '保存并应用热点设置';
    }
  },

  // ============ Clients QoS & MAC ACL ============
  async _loadClients({ silent = false } = {}) {
    if (!this._root) return;
    const { cache } = state;
    const signal = this._signal;
    const current = await cache.readAfterWrites('devices', signal);
    if (!current()) return;
    try {
      const res = await ubus.call('melonair', 'clients_list', {});
      if (!current()) return;
      if (!Array.isArray(res.clients)) throw new Error(res.error || '设备列表不可用');
      state.cache.devices = res.clients;
      this._root.querySelector('#wifi-clients-tbody').inert = false;
      this._clients = res.clients.filter(c => c.online || c.stale);
      this._renderClients({ isPoll: silent });
    } catch (err) {
      if (!current()) return;
      if (!silent) app.toast(`加载终端列表失败：${err.message}`, 'error');
      const tbody = this._root?.querySelector('#wifi-clients-tbody');
      if (tbody && !this._clients.length) {
        tbody.innerHTML = `<tr><td colspan="7" style="color:var(--red-fg);text-align:center;padding:18px">加载失败：${app.escapeHtml(err.message)}</td></tr>`;
      }
    }
  },

  _buildUnifiedDevices() {
    const portalOn = Number(this._portal?.enabled) === 1;
    const approvedList = Array.isArray(this._portal?.approved) ? this._portal.approved : [];
    const exemptedMacs = new Set((this._portal?.exempted_macs || []).map(m => String(m).toLowerCase()));
    const byMac = new Map();

    // 1. Live clients indexed by lowercase MAC
    for (const c of this._clients) {
      const m = String(c.mac || '').toLowerCase();
      if (!m) continue;
      byMac.set(m, c);
    }

    const rows = [];
    const used = new Set();

    if (portalOn) {
      // Approved guests first (online or offline — single source of truth)
      for (const g of approvedList) {
        const m = String(g.mac || '').toLowerCase();
        if (!m || used.has(m)) continue;
        used.add(m);
        const live = byMac.get(m);
        const exp = Number(g.expires_at) || 0;
        let ttlLabel = '永久';
        if (exp > 0) {
          const remSec = Math.max(0, exp - Math.floor(Date.now() / 1000));
          ttlLabel = remSec >= 3600 ? `剩余 ${Math.ceil(remSec / 3600)}h` : `剩余 ${Math.max(1, Math.ceil(remSec / 60))}m`;
        }
        rows.push({
          mac: m,
          ip: live?.ip || g.ip || '',
          name: g.name || live?.name || m.toUpperCase(),
          rawName: (live?.name && live.name !== g.name) ? live.name : '',
          iface: live?.iface || 'wlan0',
          online: Boolean(live?.online),
          rx_bps: live?.rx_bps || 0,
          tx_bps: live?.tx_bps || 0,
          limit_mbps: live ? Number(live.limit_mbps) || 0 : Number(g.limit_mbps) || 0,
          bypass: live ? Boolean(live.bypass) : Boolean(g.bypass),
          portalApproved: true,
          accessTag: ttlLabel,
          isUsb: live?.iface === 'usb0'
        });
      }
      // Exempted USB / admin devices from live clients
      for (const c of this._clients) {
        const m = String(c.mac || '').toLowerCase();
        if (!m || used.has(m)) continue;
        const isUsb = c.iface === 'usb0';
        const isExempt = isUsb || exemptedMacs.has(m);
        if (!isExempt) continue;
        used.add(m);
        rows.push({
          mac: m,
          ip: c.ip || '',
          name: c.name || '未知设备',
          rawName: '',
          iface: c.iface || 'usb0',
          online: Boolean(c.online),
          rx_bps: c.rx_bps || 0,
          tx_bps: c.tx_bps || 0,
          limit_mbps: Number(c.limit_mbps) || 0,
          bypass: Boolean(c.bypass),
          portalApproved: false,
          accessTag: isUsb ? 'USB 豁免' : '管理员豁免',
          isUsb
        });
      }
    } else {
      for (const c of this._clients) {
        const m = String(c.mac || '').toLowerCase();
        rows.push({
          mac: m,
          ip: c.ip || '',
          name: c.name || '未知设备',
          rawName: '',
          iface: c.iface || 'wlan0',
          online: Boolean(c.online),
          rx_bps: c.rx_bps || 0,
          tx_bps: c.tx_bps || 0,
          limit_mbps: Number(c.limit_mbps) || 0,
          bypass: Boolean(c.bypass),
          portalApproved: false,
          accessTag: '',
          isUsb: c.iface === 'usb0'
        });
      }
    }
    return { portalOn, rows };
  },

  _renderClients({ isPoll = false } = {}) {
    if (!this._root) return;
    const { portalOn, rows } = this._buildUnifiedDevices();

    const titleEl = this._root.querySelector('#wifi-clients-title');
    if (titleEl) {
      titleEl.innerHTML = portalOn
        ? '准入设备列表<span class="desktop-only">（已放行与豁免设备 · 在线状态、限速与 Clash 分流）</span>'
        : '接入设备列表<span class="desktop-only">（单设备限速、Clash 分流与一键踢出拉黑）</span>';
    }
    const cntEl = this._root.querySelector('#wifi-tab-client-cnt');
    if (cntEl) cntEl.textContent = String(rows.length);

    const tbody = this._root.querySelector('#wifi-clients-tbody');
    if (!tbody) return;

    // Never replace DOM while user is interacting with a control (e.g. QoS <select>) inside the table
    const activeEl = document.activeElement;
    const hasFocusedControl = Boolean(activeEl && tbody.contains(activeEl) && (activeEl.tagName === 'SELECT' || activeEl.tagName === 'INPUT'));
    const existingRows = tbody.querySelectorAll('tr[data-client-key]');
    const nextKeys = rows.map(c => `${c.mac}|${c.ip}|${c.online}|${c.iface}|${c.name}|${c.accessTag}|${c.portalApproved}`);
    const sameOrder = existingRows.length === nextKeys.length
      && nextKeys.every((k, i) => existingRows[i].dataset.clientKey === k);

    if (sameOrder && (hasFocusedControl || isPoll) && existingRows.length > 0) {
      const byKey = new Map(rows.map((c, i) => [nextKeys[i], c]));
      existingRows.forEach(tr => {
        const c = byKey.get(tr.dataset.clientKey);
        if (!c) return;
        const limit = tr.querySelector('.wifi-qos-sel');
        if (limit && limit !== document.activeElement) limit.value = Number(c.limit_mbps) || 0;
        tr.querySelector('.wifi-bypass-sw')?.classList.toggle('on', !Boolean(c.bypass));
        const speedEl = tr.querySelector('.wifi-client-speed');
        if (speedEl && c.online) {
          const totalBps = (Number(c.rx_bps) || 0) + (Number(c.tx_bps) || 0);
          speedEl.textContent = `在线 · ${app.formatSpeed(totalBps)}`;
        }
      });
      return;
    }

    if (!rows.length) {
      tbody.innerHTML = `<tr><td colspan="7" style="color:var(--muted);text-align:center;padding:18px">${portalOn ? '暂无已准入设备，访客提交申请并批准后会显示在这里' : '当前无接入设备'}</td></tr>`;
      return;
    }

    const limits = [0, 5, 10, 20, 50, 100];
    tbody.innerHTML = rows.map((c, i) => {
      const totalBps = (Number(c.rx_bps) || 0) + (Number(c.tx_bps) || 0);
      const lim = Number(c.limit_mbps) || 0;
      const bypass = Boolean(c.bypass);
      const ifaceLabel = c.isUsb ? 'USB' : (c.iface || 'Wi-Fi');
      const key = nextKeys[i];
      const macUpper = c.mac.toUpperCase();
      const canEditNet = Boolean(c.ip);
      const statusHtml = c.online
        ? `<span class="pill green wifi-client-speed" style="font-size:11px;padding:1px 7px">在线 · ${app.formatSpeed(totalBps)}</span>`
        : `<span class="pill gray wifi-client-speed" style="font-size:11px;padding:1px 7px">离线</span>`;
      const tagHtml = c.accessTag
        ? `<span class="pill ${c.isUsb ? 'gray' : 'green'}" style="font-size:10px;padding:1px 6px;margin-left:6px">${app.escapeHtml(c.accessTag)}</span>`
        : '';
      const rawHtml = c.rawName
        ? `<div style="font-size:11px;color:var(--subtle)">${app.escapeHtml(c.rawName)}</div>`
        : '';
      const actionBtns = [];
      if (portalOn && c.portalApproved) {
        actionBtns.push(`<button class="btn sm danger wifi-revoke-btn" data-mac="${escapeAttr(macUpper)}">撤销放行</button>`);
      }
      if (!c.isUsb) {
        actionBtns.push(`<button class="btn sm danger wifi-kick-btn" data-mac="${escapeAttr(c.mac)}" data-iface="${escapeAttr(c.iface || 'wlan0')}" data-name="${escapeAttr(c.name || c.ip)}">${portalOn ? '拉黑' : '拉黑并踢出'}</button>`);
      }
      return `
        <tr data-client-key="${escapeAttr(key)}">
          <td><div><b>${app.escapeHtml(c.name)}</b>${tagHtml}</div>${rawHtml}</td>
          <td>${app.escapeHtml(ifaceLabel)}</td>
          <td>${app.escapeHtml(c.ip || '--')}<div style="font-size:11px;color:var(--subtle)">${app.escapeHtml(macUpper)}</div></td>
          <td>${statusHtml}</td>
          <td>
            <select class="select sm wifi-qos-sel" aria-label="设备限速" ${canEditNet ? '' : 'disabled'} data-mac="${escapeAttr(c.mac)}" data-ip="${escapeAttr(c.ip)}" data-name="${escapeAttr(c.name || c.ip)}">
              ${limits.map(v => `<option value="${v}" ${lim === v ? 'selected' : ''}>${v === 0 ? '不限速' : `限速 ${v} Mbps`}</option>`).join('')}
            </select>
          </td>
          <td>
            <button class="switch ${!bypass ? 'on' : ''} wifi-bypass-sw" aria-label="开启 Clash" ${canEditNet ? '' : 'disabled'} data-ip="${escapeAttr(c.ip)}" data-name="${escapeAttr(c.name || c.ip)}" type="button"></button>
          </td>
          <td>
            ${actionBtns.length ? `<div style="display:flex;gap:6px;flex-wrap:wrap">${actionBtns.join('')}</div>` : '—'}
          </td>
        </tr>`;
    }).join('');

    tbody.querySelectorAll('.wifi-qos-sel').forEach(sel => {
      sel.addEventListener('change', () => this._setClientLimit(sel.dataset.mac, sel.dataset.ip, Number(sel.value), sel.dataset.name));
    });
    tbody.querySelectorAll('.wifi-bypass-sw').forEach(sw => {
      sw.addEventListener('click', () => this._toggleClientBypass(sw.dataset.ip, sw.dataset.name, sw));
    });
    tbody.querySelectorAll('.wifi-revoke-btn').forEach(btn => {
      btn.addEventListener('click', () => this._revokePortalGuest(btn.dataset.mac));
    });
    const signal = this._signal;
    tbody.querySelectorAll('.wifi-kick-btn').forEach(btn => {
      btn.addEventListener('click', async () => {
        btn.disabled = true;
        try {
          const result = await blockWifi(btn.dataset);
          if (!result || signal.aborted) return;
          this._macNotes.set(btn.dataset.mac.toUpperCase(), btn.dataset.name);
          this._aclMode = 'blacklist';
          this._macList = result.maclist.map(m => m.toUpperCase());
          this._renderAcl();
          this._loadClients({ silent: true });
        } catch (err) {
          app.toast(`拉黑操作失败：${err.message}`, 'error');
        } finally {
          btn.disabled = false;
        }
      });
    });
  },

  async _setClientLimit(mac, ip, limitMbps, name) {
    try {
      const signal = this._signal;
      await state.cache.write('devices', () => ubus.call('melonair', 'client_limit_set', { mac, ip, limit_mbps: limitMbps }));
      if (signal.aborted) return;
      const device = this._clients.find(c => c.mac === mac && c.ip === ip);
      if (device) device.limit_mbps = limitMbps;
      app.toast(`${name} 已设为：${limitMbps === 0 ? '不限速' : `限速 ${limitMbps} Mbps`} ✓`, 'success');
    } catch (err) {
      app.toast(`限速设置失败：${err.message}`, 'error');
      this._loadClients({ silent: true });
    }
  },

  async _toggleClientBypass(ip, name, sw) {
    const enableClash = !sw.classList.contains('on');
    try {
      await state.cache.write('devices', () => ubus.call('melonair', 'client_bypass_set', { ip, bypass: enableClash ? 0 : 1 }));
      if (!sw.isConnected) return;
      const device = this._clients.find(c => c.ip === ip);
      if (device) device.bypass = enableClash ? 0 : 1;
      sw.classList.toggle('on', enableClash);
      app.toast(`${name} 已${enableClash ? '开启 Clash 代理' : '关闭 Clash（切回 5G 直连）'}`, 'success');
    } catch (err) {
      app.toast(`Clash 授权设置失败：${err.message}`, 'error');
    }
  },

  _renderAcl() {
    if (!this._root) return;
    const hintMap = {
      off: '已关闭',
      blacklist: '黑名单模式（禁止列表设备）',
      whitelist: '白名单模式（仅允许列表设备）'
    };
    const hintEl = this._root.querySelector('#wifi-acl-hint');
    if (hintEl) hintEl.textContent = `当前接入策略：${hintMap[this._aclMode] || '已关闭'}`;

    this._root.querySelectorAll('#wifi-acl-seg button').forEach(b => {
      b.classList.toggle('active', b.dataset.acl === this._aclMode);
    });

    const tbody = this._root.querySelector('#wifi-acl-tbody');
    if (!this._macList.length) {
      tbody.innerHTML = '<tr><td colspan="4" style="color:var(--muted);text-align:center;padding:18px">当前名单为空</td></tr>';
      return;
    }

    const isWhite = this._aclMode === 'whitelist';
    tbody.innerHTML = this._macList.map(mac => {
      const note = this._macNotes.get(mac) || '已配置规则';
      return `
        <tr>
          <td><b>${app.escapeHtml(note)}</b></td>
          <td>${app.escapeHtml(mac)}</td>
          <td><span class="pill ${isWhite ? 'green' : 'red'}" style="font-size:11px">${isWhite ? '白名单允许' : '黑名单禁止'}</span></td>
          <td><button class="btn sm wifi-acl-rm" data-mac="${escapeAttr(mac)}">移除</button></td>
        </tr>`;
    }).join('');

    tbody.querySelectorAll('.wifi-acl-rm').forEach(btn => {
      btn.addEventListener('click', () => this._removeAclEntry(btn.dataset.mac));
    });
  },

  async _persistAcl() {
    const macfilter = this._aclMode === 'blacklist' ? 'deny' : this._aclMode === 'whitelist' ? 'allow' : '';
    await saveAccess(this._hotspot.section, macfilter, this._macList.map(m => m.toLowerCase()));
    this._renderAcl();
  },

  async _setAclMode(mode) {
    const prev = this._aclMode;
    this._aclMode = mode;
    try {
      await this._persistAcl();
      const map = { off: '关闭', blacklist: '黑名单模式', whitelist: '白名单模式' };
      app.toast(`接入访问控制已切换为：${map[mode]} ✓`, 'success');
    } catch (err) {
      this._aclMode = prev;
      this._renderAcl();
      app.toast(`切换访问控制失败：${err.message}`, 'error');
    }
  },

  async _addAclEntry() {
    const nameIn = this._root.querySelector('#wifi-acl-name');
    const macIn = this._root.querySelector('#wifi-acl-mac');
    const name = nameIn.value.trim() || '自定义设备';
    const mac = macIn.value.trim().toUpperCase();
    if (!MAC_REGEX.test(mac)) {
      app.toast('请输入有效的 MAC 地址，格式如 AA:BB:CC:11:22:33', 'warn');
      return;
    }
    if (this._macList.includes(mac)) {
      app.toast('该 MAC 地址已在名单中', 'info');
      return;
    }
    const prevMode = this._aclMode;
    this._macList.unshift(mac);
    this._macNotes.set(mac, name);
    if (this._aclMode === 'off') this._aclMode = 'blacklist';
    try {
      await this._persistAcl();
      nameIn.value = '';
      macIn.value = '';
      app.toast(`已添加 ${name} (${mac}) 到名单 ✓`, 'success');
    } catch (err) {
      this._aclMode = prevMode;
      this._macList = this._macList.filter(m => m !== mac);
      this._renderAcl();
      app.toast(`添加 MAC 规则失败：${err.message}`, 'error');
    }
  },

  async _removeAclEntry(mac) {
    const prev = [...this._macList];
    this._macList = this._macList.filter(m => m !== mac);
    try {
      await this._persistAcl();
      app.toast(`已移除 ${mac}`, 'success');
    } catch (err) {
      this._macList = prev;
      this._renderAcl();
      app.toast(`移除失败：${err.message}`, 'error');
    }
  },

  // ============ USB & Vine WireGuard ============
  async _loadUsbAndVine({ notify = false } = {}) {
    if (!this._root) return;
    const current = state.cache.beginRead('usb', this._signal);
    const [usbRes, sysRes, devRes] = await ubus.batch([
      ['mu300dash', 'usb_get', {}],
      ['mu300dash', 'sysinfo', {}],
      ['network.device', 'status', {}]
    ]);
    if (!current()) return;
    const devs = devRes.data || {};
    const wgKey = Object.keys(devs).find(k => /^(wg|vine|tailscale)/i.test(k));
    const view = { usb: usbRes.data, link: sysRes.data?.usblink, wgKey, wg: devs[wgKey], known: devRes.ok };
    const failed = [usbRes, sysRes, devRes].find(r => !r.ok);
    if (!failed) state.cache.usb = view;
    this._renderUsb(view);
    if (notify) {
      if (failed) app.toast('部分状态读取失败：' + failed.error.message, 'error');
      else app.toast('已刷新 USB 与 Vine 组网状态', 'success');
    }
  },

  _renderUsb({ usb, link, wgKey, wg, known }, cached = false) {
    const current = (usb?.net_current ?? usb?.mode ?? usb?.value)?.toLowerCase();
    const saved = usb?.net_mode?.toLowerCase();
    const details = [];
    if (usb?.role === 'host') details.push('USB 主机模式');
    else if (link?.mbps > 0) details.push([link.speed, link.mbps + ' Mbps'].filter(Boolean).join(' · '));
    else details.push(link?.mbps === 0 ? '未连接' : '协商速率未知');
    if (link?.max_mbps > 0) details.push('最高 ' + link.max_mbps + ' Mbps');
    details.push(current ? '当前 ' + current.toUpperCase() : '当前协议未知');
    const scope = usb?.net_scope;
    const auto = String(usb?.net_auto);
    const valid = ['once', 'permanent'].includes(scope) && ['0', '1'].includes(auto) && saved;
    const label = valid ? (scope === 'once' ? '仅一次' : '永久') + (auto === '1' ? '，开机自动使用' : '，开机不自动使用') : '启动策略未知';
    this._usbPolicy = !cached && valid ? { scope, auto, saved, label } : null;
    details.push(saved ? '已保存 ' + saved.toUpperCase() : '已保存协议未知', label);
    this._root.querySelector('#wifi-usb-sub').textContent = details.join(' · ');
    this._root.querySelector('#wifi-usb-seg').inert = cached || !valid || usb.role === 'host' || Number(usb.net_available) !== 1;
    this._root.querySelectorAll('#wifi-usb-seg button').forEach(b => {
      b.classList.toggle('active', b.dataset.proto === saved);
    });

    // Vine WireGuard interface detection
    const vinePill = this._root.querySelector('#wifi-vine-pill');
    const vineSub = this._root.querySelector('#wifi-vine-sub');
    if (!known) {
      vinePill.className = 'pill gray num';
      vinePill.textContent = '接口状态未知';
      vineSub.textContent = '读取网络接口失败，请稍后刷新';
    } else if (wg) {
      const up = Boolean(wg.up);
      const rx = wg.statistics?.rx_bytes == null ? '—' : app.formatBytes(wg.statistics.rx_bytes);
      const tx = wg.statistics?.tx_bytes == null ? '—' : app.formatBytes(wg.statistics.tx_bytes);
      if (vinePill) {
        vinePill.className = `pill ${up ? 'green' : 'gray'} num`;
        vinePill.textContent = `${wgKey} ${wg.up == null ? '状态未知' : up ? '已连接' : '未启动'}`;
      }
      if (vineSub) {
        vineSub.textContent = `接口 ${wgKey} · MTU ${wg.mtu ?? '—'} · 收 ${rx} / 发 ${tx} · 后台零公网暴露`;
      }
    } else {
      if (vinePill) {
        vinePill.className = 'pill gray num';
        vinePill.textContent = '未检测到 WG 接口';
      }
      if (vineSub) {
        vineSub.textContent = '配置 WireGuard / Vine 接口后即可异地直连管理后台，零公网暴露';
      }
    }
  },

  async _setUsbProto(proto) {
    const signal = this._signal;
    const policy = this._usbPolicy;
    if (!policy || this._savingUsb || policy.saved === proto) return;
    this._savingUsb = true;
    try {
      const ok = await app.confirmModal({
        title: '保存 USB 网卡协议 ' + proto.toUpperCase() + '？',
        message: '保留原启动策略（' + policy.label + '）。保存后请以设备显示的当前协议为准。',
        confirmText: '确认保存'
      });
      if (!ok || signal.aborted) return;
      if (this._usbPolicy !== policy) return app.toast('USB 状态已刷新，请重新选择', 'warn');
      await ubus.call('mu300dash', 'usb_set', {
        kind: 'net', value: proto, scope: policy.scope, auto: policy.auto
      });
      if (signal.aborted) return;
      delete state.cache.usb;
      await this._loadUsbAndVine();
      if (signal.aborted) return;
      if (this._usbPolicy?.saved !== proto) throw new Error('未能确认保存结果，请刷新核对');
      app.toast('已保存 USB 协议 ' + proto.toUpperCase(), 'success');
    } catch (err) {
      if (!signal.aborted) app.toast('保存 USB 协议失败：' + err.message, 'error');
    } finally {
      this._savingUsb = false;
    }
  }
};

registerPage('wifi', wifiPage);
export default wifiPage;
