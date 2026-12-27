import { smsBody, smsRecord, extractOtp } from '../sms-record.js';
import { activePreset, callNotification, forwardingParams } from '../forwarding.js';
import { mountSimNumber } from '../sim-number.js';
/**
 * Melon Air — SMS Inbox & Remote Push Forwarding Page
 * Owns: sms.js (sub-tabs: inbox, push)
 */
import { registerPage, app, ubus, paintSwitch, state } from '../app.js';

const FWD_PRESETS = [
  { id: 'bark', name: 'Bark (iOS)', placeholder: 'https://api.day.app/<device_key>/', tpl: '{"title":"Melon Air · {sender}","body":"{text}","group":"MelonAir"}' },
  { id: 'feishu', name: '飞书机器人', placeholder: 'https://open.feishu.cn/open-apis/bot/v2/hook/...', tpl: '{"msg_type":"text","content":{"text":"[Melon Air F50]\\n发件人: {sender}\\n时间: {time}\\n内容: {text}"}}' },
  { id: 'wecom', name: '企业微信', placeholder: 'https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...', tpl: '{"msgtype":"text","text":{"content":"[Melon Air F50]\\n发件人: {sender}\\n时间: {time}\\n内容: {text}"}}' },
  { id: 'dingtalk', name: '钉钉群助', placeholder: 'https://oapi.dingtalk.com/robot/send?access_token=...', tpl: '{"msgtype":"text","text":{"content":"[Melon Air F50] {sender}: {text}"}}' },
  { id: 'telegram', name: 'Telegram', placeholder: 'Bot Token + Chat ID', tpl: '[Melon Air F50]\n发件人: {sender}\n时间: {time}\n内容: {text}' },
  { id: 'serverchan', name: 'Server酱', placeholder: '粘贴完整推送 URL 或直接输入 SendKey（SCT... / sctp...）', tpl: '{"title":"Melon Air · {sender}","desp":"时间: {time}\\n\\n{text}"}' }
];

function escapeAttr(str) {
  return app.escapeHtml(String(str ?? '')).replace(/"/g, '&quot;');
}

const avatar = `<div class="mobile-only conv-icon">
            <svg viewBox="0 0 32 32" fill="white"><circle cx="16" cy="11" r="5.5"/><path d="M5 25c1-9 21-9 22 0a14 14 0 0 1-22 0"/></svg>
          </div>`;

const smsPage = {
  _root: null,
  _poller: null,
  _activeTab: 'inbox',
  _filter: 'all',
  _search: '',
  _activePeer: null,
  _msgs: [],
  _fullTextCache: new Map(),
  _simStorage: null,
  _fwdConfig: null,
  _fwdLogs: [],
  _selectedPreset: '',
  _pendingSms: false,
  _sending: false,
  _loadingList: null,
  _loadingFwd: null,
  _newPeerMode: false,

  async mount(container, { subTab, signal, compact }) {
    this._root = container;
    this._signal = signal;
    this._activePeer = null;
    this._newPeerMode = false;
    this._search = '';
    this._filter = 'all';
    this._activeTab = subTab === 'push' ? 'push' : 'inbox';
    this._renderShell();
    if (!compact) {
      this._simNumber = mountSimNumber(container.querySelector('.sms-left'), signal);
      if (!state.cache.simPending) this._simNumber.update(state.status?.cell);
    }
    if (this._pendingSms) this._root.querySelector('#sms-btn-send').textContent = '查询发送结果';
    this._bindShellEvents();
    this._applyTab(this._activeTab);

    container.querySelector('[data-tabpane="sms:inbox"]').inert = true;
    if (this._unread != null) this._renderInbox();
    if (!compact) {
      if (this._fwdConfig) {
        this._selectedPreset = this._savedPreset;
        this._renderForwardUI();
      }
      else container.querySelectorAll('#sms-fwd-enabled-sw, #sms-fwd-calls-sw').forEach(sw => paintSwitch(sw, null));
    }
    await Promise.allSettled([
      this._loadSmsList({ silent: false }),
      !compact && this._loadForwardConfig({ silent: true })
    ]);

    if (signal.aborted) return;
    this._poller = ubus.poll(() => this._loadSmsList({ silent: true }), 15000, { immediate: false });
  },

  updateStatus(status) {
    this._simNumber?.update(state.cache.simPending ? null : status.cell);
  },

  resetSim() {
    this._pendingSms = false;
    this._msgs = [];
    this._unread = this._simStorage = null;
    this._fullTextCache.clear();
  },

  resetSession() {
    this.resetSim();
    this._activePeer = this._fwdConfig = null;
    this._selectedPreset = this._savedPreset = '';
    this._fwdLogs = [];
  },

  unmount() {
    this._simNumber = null;
    if (this._poller) {
      this._poller.stop();
      this._poller = null;
    }
    this._root = null;
  },

  onSubTab(subTab) {
    if (!this._root) return;
    const next = subTab === 'push' ? 'push' : 'inbox';
    this._applyTab(next);
    if (next === 'push' && !this._fwdConfig) {
      this._loadForwardConfig({ silent: false });
    }
  },

  _renderShell() {
    this._root.innerHTML = `
      <div class="page-tabs">
        <div class="tab-strip" data-tabgroup="sms">
          <button class="tab-btn active" data-tab="inbox"><span class="desktop-only">短信收件箱 </span><span class="mobile-only">收件箱</span><span class="badge num" id="sms-tab-unread" style="font-size:10px;display:none">0</span></button>
          <button class="tab-btn" data-tab="push"><span class="desktop-only">远程推送与日志</span><span class="mobile-only">远程推送</span></button>
        </div>
        <div style="display:flex;align-items:center;gap:10px;padding-bottom:6px">
          <span class="card-sub num" id="sms-sim-storage">SIM 空间占用 -- / --</span>
          <button class="btn sm" id="sms-btn-sync">同步 SIM</button>
          <button class="btn sm" id="sms-btn-refresh">刷新</button>
        </div>
      </div>

      <div class="tab-pane active" data-tabpane="sms:inbox">
        <div class="sms-full-shell">
          <div class="sms-left">
            <div class="inbox-search" style="display:flex;gap:6px">
              <svg class="mobile-only" viewBox="0 0 24 24"><circle cx="10" cy="10" r="7.5"/><path d="m16 16 6 6"/></svg>
              <input class="input" id="sms-search" placeholder="搜索" aria-label="搜索短信" />
              <button class="btn sm" id="sms-btn-new" title="新建对话">+</button>
            </div>
            <div class="seg" style="width:100%;display:grid;grid-template-columns:1fr 1fr" id="sms-filter-seg">
              <button class="active" data-filter="all">全部会话</button>
              <button data-filter="otp">仅含验证码</button>
            </div>
            <div class="inbox-group">
              <div id="sms-pin" hidden>
                <button id="sms-pin-open" aria-label="查看验证码会话">
                  <span class="pin-icon"><svg viewBox="0 0 24 24"><path d="M12 2 3.5 5v6q0 7 8.5 11 8.5-4 8.5-11V5z"/></svg></span>
                  <span>验证码<strong id="sms-pin-value"></strong></span>
                </button>
                <div><span id="sms-pin-time"></span><button id="sms-pin-copy" aria-label="复制验证码">
                  <svg viewBox="0 0 24 24"><rect x="9" y="9" width="12" height="12" rx="2.5"/><path d="M14 6V5q0-2-2-2H5q-2 0-2 2v7q0 2 2 2h1"/></svg>
                </button></div>
              </div>
              <div class="conv-list" id="sms-conv-list">
              <div style="font-size:12.5px;color:var(--muted);padding:12px">正在加载短信…</div>
              </div>
            </div>
          </div>

          <div class="sms-right">
            <div class="mobile-only chat-avatar">${avatar}</div>
            <div class="chat-hd">
              <div style="min-width:0">
                <div style="font-size:15.5px;font-weight:700;display:flex;align-items:center;gap:8px" id="sms-chat-peer">请选择或新建会话</div>

              </div>
              <div style="display:flex;gap:8px;flex-shrink:0">
                <button class="btn sm" id="sms-btn-ai">✦ AI 解析账单</button>
                <button class="btn sm" id="sms-btn-go-push">远程转发设置 →</button>
              </div>
            </div>
            <div id="sms-new-peer-bar" style="display:none;margin-bottom:12px;gap:8px;align-items:center">
              <input class="input num" id="sms-new-peer-in" placeholder="输入收件人号码（如 10010 或 +8613800138000）" />
              <button class="btn sm" id="sms-new-peer-cancel">取消</button>
            </div>
            <div class="bubbles" id="sms-chat-bubbles">
              <div style="color:var(--muted);font-size:13px;margin:auto">暂无选中对话</div>
            </div>
            <div class="chip-row" id="sms-quick-chips">
              <span class="chip" data-cmd="CXLL">CXLL 查流量</span>
              <span class="chip" data-cmd="CXYE">CXYE 查余额</span>
              <span class="chip" data-ussd="*101#">USSD *101#</span>
            </div>
            <div class="compose">
              <input class="input" id="sms-compose-input" placeholder="输入回复内容或运营商指令（Enter 发送）…" />
              <button class="btn primary" id="sms-btn-send" style="padding:0 22px">发送短信</button>
            </div>
          </div>
        </div>
      </div>

      <div class="tab-pane" data-tabpane="sms:push">
        <div class="push-full-shell">
          <div class="push-col-l" inert>
            <div class="card-hd" style="margin:0">
              <span class="card-title">远程实时推送通道 (mu300-sms-forward)</span>
              <span class="pill gray" id="sms-fwd-status-pill">加载中…</span>
            </div>
            <div class="toggle-row" style="padding:6px 0">
              <div>
                <div class="toggle-name">启用短信远程推送</div>
                <div class="toggle-sub">收到新短信后立即通过下方通道异步转发</div>
              </div>
              <button class="switch" id="sms-fwd-enabled-sw" type="button"></button>
            </div>
            <div class="grid-3" id="sms-fwd-presets"></div>
            <div id="sms-fwd-webhook-box">
              <label class="field-lbl" id="sms-fwd-url-lbl">Webhook 地址（0600 仅 root 权限存储，保存后永不回显明文）</label>
              <div class="sub-url-wrap">
                <input class="input num" id="sms-fwd-url" type="text" autocomplete="off" spellcheck="false" data-1p-ignore="true" placeholder="https://open.feishu.cn/open-apis/bot/v2/hook/..." />
                <button class="btn sm" id="sms-fwd-url-toggle" type="button">隐藏</button>
              </div>
              <div class="card-sub" id="sms-fwd-url-hint" style="margin-top:4px"></div>
            </div>
            <div id="sms-fwd-tg-box" style="display:none;grid-template-columns:1fr 1fr;gap:10px">
              <div>
                <label class="field-lbl">Telegram Bot Token (0600 加密存储)</label>
                <input class="input num" id="sms-fwd-tg-token" type="password" autocomplete="off" placeholder="123456:ABC-DEF..." />
              </div>
              <div>
                <label class="field-lbl">Telegram Chat ID</label>
                <input class="input num" id="sms-fwd-tg-chat" placeholder="-1001234567890" />
              </div>
            </div>
            <div>
              <label class="field-lbl">自定义推送消息模板（支持 {sender} {time} {text} {device} {sim}）</label>
              <textarea class="input num" id="sms-fwd-tpl" rows="3"></textarea>
            </div>
            <div class="toggle-row" style="padding:8px 0;display:none">
              <div>
                <div class="toggle-name">未接来电同步推送 (AT+CLCC)</div>
                <div class="toggle-sub">监听来电与未接提醒并同步推送至手机</div>
              </div>
              <button class="switch" id="sms-fwd-calls-sw" type="button"></button>
            </div>
            <div style="display:flex;gap:10px;margin-top:auto">
              <button class="btn primary" id="sms-fwd-save" disabled>保存转发配置</button>
              <button class="btn" id="sms-fwd-test">⚡ 发送测试通知</button>
            </div>
          </div>

          <div class="push-col-r">
            <div class="card-hd" style="margin:0">
              <span class="card-title">最近推送投递日志</span>
              <button class="btn sm" id="sms-fwd-clear-logs">清空日志</button>
            </div>
            <div id="sms-fwd-logs" style="display:flex;flex-direction:column;gap:8px;font-size:12.5px;overflow-y:auto;max-height:360px" class="num">
              <div style="color:var(--muted)">暂无投递日志</div>
            </div>
            <div class="card" style="margin-top:auto;padding:14px 16px">
              <div style="font-size:13px;font-weight:700;margin-bottom:6px">双向远程直连入口（Vine WireGuard）</div>
              <div style="font-size:12px;color:var(--muted);line-height:1.6">
                外出无需公网 IP，连入你的 WireGuard 内网即可直接访问
                <code style="font-family:monospace;color:var(--ink)" id="sms-vine-url">http://10.66.0.50</code>
                翻看完整历史短信、发短信与锁频。
              </div>
            </div>
          </div>
        </div>
      </div>
    `;
  },

  _bindShellEvents() {
    const r = this._root;
    r.querySelectorAll('[data-tabgroup="sms"] .tab-btn').forEach(btn => {
      btn.addEventListener('click', () => app.navigate('sms', btn.dataset.tab));
    });

    r.querySelector('#sms-pin-copy').onclick = () => app.copyText(r.querySelector('#sms-pin-value').dataset.code, '验证码');
    r.querySelector('#sms-pin-open').onclick = () => this._openThread(r.querySelector('#sms-pin-open').dataset.peer);
    r.querySelector('#sms-btn-sync').addEventListener('click', () => this._syncSim());
    r.querySelector('#sms-btn-refresh').addEventListener('click', () => this._loadSmsList({ silent: false }));
    r.querySelector('#sms-btn-go-push').addEventListener('click', () => {
      app.navigate('sms', 'push');
    });

    r.querySelector('#sms-search').addEventListener('input', e => {
      this._search = e.target.value.trim().toLowerCase();
      this._renderConversations();
    });

    r.querySelectorAll('#sms-filter-seg button').forEach(btn => {
      btn.addEventListener('click', () => {
        this._filter = btn.dataset.filter;
        r.querySelectorAll('#sms-filter-seg button').forEach(b => b.classList.toggle('active', b === btn));
        this._renderConversations();
      });
    });

    const shell = r.querySelector('.sms-full-shell');
    r.querySelector('#sms-btn-new').addEventListener('click', () => {
      shell.classList.add('show-chat');
      if (matchMedia('(max-width: 860px)').matches) window.scrollTo(0, 0);
      this._newPeerMode = true;
      this._renderActiveThread();
      r.querySelector('#sms-new-peer-bar').style.display = 'flex';
      r.querySelector('#sms-new-peer-in').focus();
    });

    r.querySelector('#sms-new-peer-cancel').addEventListener('click', () => {
      this._newPeerMode = false;
      r.querySelector('#sms-new-peer-bar').style.display = 'none';
      r.querySelector('#sms-new-peer-in').value = '';
      this._renderActiveThread();
    });

    r.querySelector('#sms-btn-ai').addEventListener('click', () => {
      const threads = this._groupThreads();
      const current = threads.find(t => t.peer === this._activePeer);
      const texts = current
        ? current.msgs.slice(-5).map(m => `[${m.time || ''}] ${m.dir === 'out' ? '我' : current.peer}: ${this._fullTextCache.get(m.id) ?? (m.text || m.preview || '')}`).join('\n')
        : '';
      app.openAiDrawer({
        mode: 'sms',
        title: 'AI 短信与账单解析',
        smsText: texts || '当前未选中包含账单的短信会话。',
        prompt: '请帮我结构化解析以上运营商短信中的剩余流量、已用流量、话费余额与到期提醒。'
      });
    });

    r.querySelectorAll('#sms-quick-chips .chip').forEach(chip => {
      chip.addEventListener('click', () => {
        if (chip.dataset.cmd) {
          const input = r.querySelector('#sms-compose-input');
          input.value = chip.dataset.cmd;
          input.focus();
          app.toast(`已填入指令 ${chip.dataset.cmd}，按 Enter 发送`, 'info');
        } else if (chip.dataset.ussd) {
          this._sendUssd(chip.dataset.ussd);
        }
      });
    });

    const composeInput = r.querySelector('#sms-compose-input');
    composeInput.addEventListener('keydown', e => {
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        this._sendSms();
      }
    });
    r.querySelector('#sms-btn-send').addEventListener('click', () => this._sendSms());

    // Push tab controls
    r.querySelector('#sms-fwd-enabled-sw').addEventListener('click', e => {
      paintSwitch(e.currentTarget, !e.currentTarget.classList.contains('on'));
    });
    r.querySelector('#sms-fwd-calls-sw').addEventListener('click', e => {
      paintSwitch(e.currentTarget, !e.currentTarget.classList.contains('on'));
    });
    r.querySelector('#sms-fwd-url-toggle')?.addEventListener('click', e => {
      const inp = r.querySelector('#sms-fwd-url');
      if (!inp) return;
      const hidden = inp.type === 'password';
      inp.type = hidden ? 'text' : 'password';
      e.currentTarget.textContent = hidden ? '隐藏' : '显示';
    });
    r.querySelector('#sms-fwd-save').addEventListener('click', () => this._saveForwardConfig());
    r.querySelector('#sms-fwd-test').addEventListener('click', () => this._testForward());
    r.querySelector('#sms-fwd-clear-logs').addEventListener('click', () => this._clearForwardLogs());
  },

  _applyTab(tab) {
    if (tab !== 'inbox') {
      this._simNumber?.mask();
      this._activePeer = null;
      this._root.querySelector('#sms-chat-bubbles').replaceChildren();
      this._root.querySelector('#sms-chat-peer').textContent = '请选择或新建会话';
    }
    this._activeTab = tab;
    if (!this._root) return;
    this._root.querySelectorAll('[data-tabgroup="sms"] .tab-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    this._root.querySelectorAll('[data-tabpane^="sms:"]').forEach(p => {
      p.classList.toggle('active', p.dataset.tabpane === `sms:${tab}`);
    });
  },

  async _loadSmsList({ silent = false } = {}) {
    if (this._loadingList === this._signal || !this._root) return;
    const signal = this._signal;
    this._loadingList = signal;
    try {
      const verified = await app.refreshTopbar();
      if (!verified || signal.aborted || state.cache.simPending) return;
      const res = await ubus.call('mu300dash', 'sms_list', { page: '1' });
      if (signal.aborted || state.cache.simPending) return;
      this._root.querySelector('[data-tabpane="sms:inbox"]').inert = false;
      const msgs = Array.isArray(res.msgs) ? res.msgs.map(smsRecord) : [];
      this._msgs = msgs;
      this._simStorage = res.sim_storage || null;

      const unread = Number(res.unread ?? msgs.filter(m => m.status === 'unread').length) || 0;
      this._unread = unread;
      this._renderInbox();
      await this._renderActiveThread();
    } catch (err) {
      if (signal.aborted) return;
      if (!silent) app.toast(`加载短信失败：${err.message}`, 'error');
      const listEl = this._root?.querySelector('#sms-conv-list');
      if (listEl && !this._msgs.length) {
        listEl.innerHTML = `<div style="font-size:12.5px;color:var(--red-fg);padding:12px">无法读取短信：${app.escapeHtml(err.message)}</div>`;
      }
    } finally {
      if (this._loadingList === signal) this._loadingList = null;
    }
  },

  _renderInbox() {
    this._setUnread(this._unread);
    const storage = this._root.querySelector('#sms-sim-storage');
    if (storage && this._simStorage) {
      storage.textContent = `SIM 空间占用 ${this._simStorage.used ?? '--'} / ${this._simStorage.total ?? '--'}`;
    }
    this._renderConversations();
  },

  _setUnread(unread) {
    this._unread = unread;
    app.setSmsUnread(unread);
    const badge = this._root.querySelector('#sms-tab-unread');
    if (badge) {
      badge.textContent = String(unread);
      badge.style.display = unread > 0 ? 'inline-block' : 'none';
    }
  },

  _groupThreads() {
    const map = new Map();
    for (const m of this._msgs) {
      const peer = m.peer;
      if (!map.has(peer)) {
        map.set(peer, { peer, msgs: [], unread: 0, hasOtp: false, lastTime: m.time || '' });
      }
      const t = map.get(peer);
      const text = this._fullTextCache.get(m.id) ?? (m.text || m.preview || '');
      const otp = m.otp || extractOtp(text);
      const enriched = { ...m, _text: text, _otp: otp };
      t.msgs.push(enriched);
      if (m.status === 'unread') t.unread += 1;
      if (otp) t.hasOtp = true;
      if (m.time && (!t.lastTime || m.time > t.lastTime)) t.lastTime = m.time;
    }
    const threads = Array.from(map.values());
    for (const t of threads) {
      t.msgs.sort((a, b) => {
        const na = Number(a.id);
        const nb = Number(b.id);
        if (Number.isFinite(na) && Number.isFinite(nb) && a.id !== '' && b.id !== '') {
          return na - nb;
        }
        return String(a.time || '').localeCompare(String(b.time || ''));
      });
    }
    threads.sort((a, b) => String(b.lastTime || '').localeCompare(String(a.lastTime || '')));
    return threads;
  },

  _renderConversations() {
    if (!this._root) return;
    const listEl = this._root.querySelector('#sms-conv-list');
    const q = this._search;
    const all = this._groupThreads();
    const pin = this._root.querySelector('#sms-pin');
    const latest = !q && all.flatMap(t => t.msgs)
      .filter(m => m.dir !== 'out' && m._otp)
      .sort((a, b) => String(b.time).localeCompare(String(a.time)) || Number(b.id) - Number(a.id))[0];
    pin.hidden = !latest;
    if (latest) {
      const code = String(latest._otp);
      const value = pin.querySelector('#sms-pin-value');
      value.textContent = code.replace(/^(\d{3})(\d{3})$/, '$1 $2');
      value.classList.toggle('long-code', code.length > 6);
      value.dataset.code = code;
      pin.querySelector('#sms-pin-time').textContent = String(latest.time || '').slice(11, 16);
      pin.querySelector('#sms-pin-open').dataset.peer = String(latest.peer || latest.sender || latest.num || '未知号码');
    }
    const threads = all.filter(t => {
      if (this._filter === 'otp' && !t.hasOtp) return false;
      if (!q) return true;
      return t.peer.toLowerCase().includes(q) || t.msgs.some(m => m._text.toLowerCase().includes(q));
    });

    if (!threads.length) {
      listEl.innerHTML = '<div style="font-size:12.5px;color:var(--muted);padding:12px">未找到匹配短信会话</div>';
      return;
    }

    listEl.innerHTML = threads.map(t => {
      const last = t.msgs[t.msgs.length - 1];
      const active = t.peer === this._activePeer ? 'active' : '';
      const shortTime = String(last.time || '').split(' ')[1]?.slice(0, 5) || String(last.time || '').split(' ')[0] || '';
      return `
        <div class="conv-item ${active} ${last === latest ? 'pinned-peer' : ''} ${t.unread ? 'has-unread' : ''}" data-peer="${escapeAttr(t.peer)}">
          ${avatar}
          <span class="mobile-only conv-time">${app.escapeHtml(shortTime)}</span>
          <span class="mobile-only chevron"></span>
          <div class="conv-top">
            <span class="num">${app.escapeHtml(t.peer)}</span>
            ${t.hasOtp
              ? '<span class="pill green" style="font-size:10px;padding:1px 6px">验证码</span>'
              : `<span style="font-size:11px;color:var(--subtle)" class="num">${app.escapeHtml(shortTime)}</span>`}
          </div>
          <div class="conv-prev">${app.escapeHtml(last._text)}</div>
        </div>`;
    }).join('');

    listEl.querySelectorAll('.conv-item').forEach(el => {
      el.addEventListener('click', () => this._openThread(el.dataset.peer));
    });
  },

  refresh() {
    return this._loadSmsList({ silent: false });
  },

  back() {
    this._activePeer = null;
    this._root.querySelector('.sms-full-shell').classList.remove('show-chat');
    document.querySelector('.topbar').classList.remove('subpage');
    document.getElementById('mobile-title').textContent = '短信';
    return true;
  },

  _openThread(peer) {
    this._root.querySelector('.sms-full-shell').classList.add('show-chat');
    this._activePeer = peer;
    this._newPeerMode = false;
    this._root.querySelector('#sms-new-peer-bar').style.display = 'none';
    this._renderConversations();
    this._renderActiveThread();
    if (matchMedia('(max-width: 860px)').matches) {
      document.querySelector('.topbar').classList.add('subpage');
      document.getElementById('mobile-title').textContent = peer;
      window.scrollTo(0, 0);
    }
  },

  async _renderActiveThread() {
    if (!this._root) return;
    const peerEl = this._root.querySelector('#sms-chat-peer');
    const bubblesEl = this._root.querySelector('#sms-chat-bubbles');
    if (this._newPeerMode) {
      peerEl.textContent = '新建短信';
      bubblesEl.replaceChildren();
      return;
    }
    const threads = this._groupThreads();
    const thread = threads.find(t => t.peer === this._activePeer);

    if (!thread) {
      peerEl.textContent = '请选择或新建会话';
      bubblesEl.innerHTML = '<div style="color:var(--muted);font-size:13px;margin:auto">暂无选中对话</div>';
      return;
    }

    peerEl.innerHTML = `<span class="num">${app.escapeHtml(thread.peer)}</span> <span class="pill gray num" style="font-size:11px;padding:1px 7px">${thread.msgs.length} 条</span>`;

    // Fetch full text for messages that only have preview
    const toFetch = document.hidden ? [] : this._msgs.filter(m => m.id && m.peer === thread.peer &&
      !this._fullTextCache.has(m.id) && (!m.text || m.status === 'unread'));
    if (toFetch.length > 0) {
      const signal = this._signal;
      const results = await ubus.batch(toFetch.map(m => ['mu300dash', 'sms_show', { id: String(m.id) }]));
      if (signal.aborted) return;
      results.forEach((r, idx) => {
        if (!r.ok || r.data?.error || typeof r.data?.text !== 'string') return;
        const msg = toFetch[idx];
        if (!this._msgs.includes(msg)) return;
        this._fullTextCache.set(msg.id, smsBody(r.data.text));
        if (msg.status === 'unread' && msg.dir !== 'out') {
          msg.status = 'read';
          this._unread = Math.max(0, this._unread - 1);
        }
      });
      this._setUnread(this._unread);
      this._renderConversations();
    }

    if (this._newPeerMode || this._activePeer !== thread.peer) return;
    const updated = this._groupThreads().find(t => t.peer === thread.peer);
    if (!updated) return;
    bubblesEl.innerHTML = updated.msgs.map(m => {
      const { _text: fullText, _otp: otp } = m;
      const isOut = m.dir === 'out';
      return `
        <time class="mobile-only sms-time">${app.escapeHtml(m.time || '')}</time>
        <div class="bub ${isOut ? 'out' : ''}">
          <div class="sms-body">${app.escapeHtml(fullText)}</div>
          ${otp && !isOut ? `
            <div style="margin-top:8px;display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <span class="otp-code" style="font-size:14px">${app.escapeHtml(otp)}</span>
              <button class="btn primary sm sms-copy-otp" data-otp="${escapeAttr(otp)}">一键复制验证码</button>
            </div>` : ''}
          <div class="bub-meta num">
            <span>${app.escapeHtml(m.time || '')}</span>
            <span style="display:inline-flex;align-items:center;gap:8px">
              <span>${isOut ? '已发送' : (m.status === 'unread' ? '未读' : '已读')}</span>
              ${m.id ? `<button class="btn sm sms-del-msg" data-id="${escapeAttr(m.id)}" style="padding:1px 6px;font-size:10.5px;border:none;background:transparent;color:inherit;opacity:.7">删除</button>` : ''}
            </span>
          </div>
        </div>`;
    }).join('');

    bubblesEl.scrollTop = bubblesEl.scrollHeight;

    bubblesEl.querySelectorAll('.sms-copy-otp').forEach(btn => {
      btn.addEventListener('click', () => app.copyText(btn.dataset.otp, `验证码 ${btn.dataset.otp}`));
    });
    bubblesEl.querySelectorAll('.sms-del-msg').forEach(btn => {
      btn.addEventListener('click', () => this._deleteSms(btn.dataset.id));
    });
  },

  async _deleteSms(id) {
    const ok = await app.confirmModal({
      title: '删除这条短信？',
      message: '将从本机短信池移除该记录（不删除 SIM 卡内其他短信）。',
      confirmText: '确认删除',
      danger: true
    });
    if (!ok) return;
    try {
      await ubus.call('mu300dash', 'sms_delete', { id: String(id), sim: '0' });
      this._fullTextCache.delete(id);
      delete state.cache.smsSummary;
      state.latestOtp = null;
      app.toast('短信已删除', 'success');
      await this._loadSmsList({ silent: true });
    } catch (err) {
      app.toast(`删除失败：${err.message}`, 'error');
    }
  },

  async _syncSim() {
    const btn = this._root?.querySelector('#sms-btn-sync');
    if (btn) { btn.disabled = true; btn.textContent = '同步中…'; }
    try {
      await ubus.call('mu300dash', 'sms_sync', {});
      app.toast('已触发 SIM 卡短信同步 (AT+CMGL)', 'success');
      setTimeout(() => this._loadSmsList({ silent: true }), 1200);
    } catch (err) {
      app.toast(`同步失败：${err.message}`, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '同步 SIM'; }
    }
  },

  async _sendUssd(code) {
    try {
      app.toast(`正在发送 USSD ${code}…`, 'info');
      const res = await ubus.call('mu300dash', 'at', { cmd: `AT+CUSD=1,"${code}",15`, confirm: '0' });
      if (res && res.reply) {
        app.toast(`USSD 响应：${String(res.reply).slice(0, 80)}`, 'success');
      } else {
        app.toast(`已发送 USSD ${code}`, 'success');
      }
    } catch (err) {
      app.toast(`USSD 执行失败：${err.message}`, 'error');
    }
  },

  async _sendSms() {
    if (this._sending || !this._root) return;
    const input = this._root.querySelector('#sms-compose-input');
    const text = input.value.trim();
    const num = this._newPeerMode
      ? this._root.querySelector('#sms-new-peer-in').value.trim()
      : (this._activePeer || '');

    const queryOnly = !!this._pendingSms;
    if (!queryOnly && !num) {
      app.toast('请先选择收件人或点击 + 输入目标号码', 'warn');
      return;
    }
    if (!queryOnly && !text) {
      app.toast('请输入短信内容', 'warn');
      return;
    }

    const btn = this._root.querySelector('#sms-btn-send');
    this._sending = true;
    btn.disabled = true;
    const signal = this._signal;
    btn.textContent = queryOnly ? '查询中…' : '发送中…';
    try {
      let sent = false;
      if (!queryOnly) {
        // A lost reply can still mean the modem accepted the request.
        this._pendingSms = true;
        const res = await ubus.call('mu300dash', 'sms_send', { num, text });
        if (signal.aborted) return;
        sent = !res.started && res.ok === 1;
        if (sent) this._pendingSms = false;
      }
      // sms_job exposes only the device's latest job. A later query must never resend.
      if (this._pendingSms) {
        const until = Date.now() + 20000;
        do {
          if (!queryOnly) await new Promise(r => setTimeout(r, 800));
          if (signal.aborted) return;
          const job = await ubus.call('mu300dash', 'sms_job', {});
          if (signal.aborted) return;
          if (job.none || job.done) {
            sent = job.done && job.ok === 1;
            this._pendingSms = false;
            break;
          }
        } while (!queryOnly && Date.now() < until);
      }
      if (sent && !queryOnly) {
        const peer = this._newPeerMode ? this._root.querySelector('#sms-new-peer-in').value.trim() : this._activePeer;
        if (peer === num && input.value.trim() === text) {
          input.value = '';
          this._activePeer = num;
          this._newPeerMode = false;
          this._root.querySelector('#sms-new-peer-bar').style.display = 'none';
        }
        app.toast('已发送至 ' + num, 'success');
      } else if (sent) {
        app.toast('设备最近一次发送成功，请核对会话，避免重复发送', 'info');
      } else {
        app.toast('发送结果尚未确认，请先核对会话再重发', 'warn');
      }
      if (!this._pendingSms) await this._loadSmsList({ silent: true });
    } catch (err) {
      if (signal.aborted) return;
      if (err.deviceRejected) this._pendingSms = false;
      app.toast('未确认发送成功：' + err.message + '，请核对会话后再重发', 'error');
    } finally {
      this._sending = false;
      btn.disabled = false;
      btn.textContent = this._pendingSms ? '查询发送结果' : '发送短信';
    }
  },

  // ============ Remote Push Tab ============
  async _loadForwardConfig({ silent = false } = {}) {
    if (this._loadingFwd === this._signal || !this._root) return;
    const signal = this._signal;
    this._loadingFwd = signal;
    try {
      const res = await ubus.call('mu300dash', 'forward_get', {});
      if (signal.aborted) return;
      if (['enabled', 'telegram', 'webhook', 'email', 'sms'].some(key => res[key] == null)) {
        throw new Error('未读取到完整的短信推送开关');
      }
      this._fwdConfig = res;
      this._fwdLogs = Array.isArray(res.logs) ? res.logs : (Array.isArray(res.log) ? res.log : []);
      this._selectedPreset = activePreset(res, FWD_PRESETS);
      this._savedPreset = this._selectedPreset;
      this._root.querySelector('.push-col-l').inert = false;
      this._renderForwardUI();
    } catch (err) {
      if (signal.aborted) return;
      this._root.querySelector('.push-col-l').inert = true;
      this._root.querySelector('#sms-fwd-save').disabled = true;
      this._root.querySelector('#sms-fwd-status-pill').textContent = '读取失败，暂不可编辑';
      if (!silent) app.toast(`加载远程推送配置失败：${err.message}`, 'error');
    } finally {
      if (this._loadingFwd === signal) this._loadingFwd = null;
    }
  },

  _renderForwardUI(choosingPreset = false) {
    if (!this._root) return;
    const cfg = this._fwdConfig || {};
    const enabled = cfg.enabled === 1 || cfg.enabled === '1' || cfg.enabled === true;

    const pill = this._root.querySelector('#sms-fwd-status-pill');
    pill.className = `pill ${enabled ? 'green' : 'gray'}`;
    const status = enabled ? '已启用' : '未启用';
    const other = Number(cfg.email) === 1 || Number(cfg.sms) === 1;
    pill.textContent = !this._selectedPreset ? (other ? '保留现有邮件或短信通道 · ' + status : '请选择推送通道')
      : this._selectedPreset === 'custom' ? '自定义 Webhook · ' + status : status;
    this._root.querySelector('#sms-fwd-save').disabled = (!this._selectedPreset && !other) || this._root.querySelector('.push-col-l').inert;
    if (!choosingPreset) {
      this._root.querySelector('#sms-fwd-tpl').value = this._selectedPreset === 'telegram'
        ? cfg.template ?? '' : cfg.webhook_body ?? '';
      paintSwitch(this._root.querySelector('#sms-fwd-enabled-sw'), enabled);
      const calls = this._root.querySelector('#sms-fwd-calls-sw');
      const value = callNotification(cfg);
      calls.closest('.toggle-row').style.display = value == null ? 'none' : '';
      paintSwitch(calls, value);
    }

    const presetsEl = this._root.querySelector('#sms-fwd-presets');
    presetsEl.innerHTML = FWD_PRESETS.map(p => {
      const isSelected = p.id === this._selectedPreset;
      const isConfigured = p.id === this._savedPreset;
      return `
        <div class="node-card ${isSelected ? 'selected' : ''}" data-preset="${p.id}" style="padding:10px 12px">
          <span class="node-name" style="font-size:12.5px">${app.escapeHtml(p.name)}</span>
          <span class="pill ${isConfigured ? 'green' : 'gray'}" style="font-size:10px;padding:1px 6px">${isConfigured ? '已配' : (isSelected ? '当前' : '选用')}</span>
        </div>`;
    }).join('');

    presetsEl.querySelectorAll('.node-card').forEach(card => {
      card.addEventListener('click', () => {
        if (this._selectedPreset === card.dataset.preset) return;
        this._selectedPreset = card.dataset.preset;
        const preset = FWD_PRESETS.find(p => p.id === this._selectedPreset);
        const tplEl = this._root.querySelector('#sms-fwd-tpl');
        tplEl.value = preset.id === 'telegram' ? (cfg.template || preset.tpl)
          : preset.id === this._savedPreset ? (cfg.webhook_body || preset.tpl) : preset.tpl;
        this._renderForwardUI(true);
      });
    });

    const isTg = this._selectedPreset === 'telegram';
    this._root.querySelector('#sms-fwd-tpl').parentElement.hidden = !this._selectedPreset;
    this._root.querySelector('#sms-fwd-webhook-box').style.display = isTg || !this._selectedPreset ? 'none' : 'block';
    this._root.querySelector('#sms-fwd-tg-box').style.display = isTg ? 'grid' : 'none';

    const presetObj = FWD_PRESETS.find(p => p.id === this._selectedPreset);
    const urlInput = this._root.querySelector('#sms-fwd-url');
    const savedHint = cfg.webhook_url_hint || cfg.webhook_hint || cfg.webhook_masked || '';
    urlInput.placeholder = savedHint || presetObj?.placeholder || '请选择推送通道';
    const hintEl = this._root.querySelector('#sms-fwd-url-hint');
    if (cfg.webhook_url_set || cfg.has_webhook_url || cfg.webhook_set || savedHint) {
      hintEl.textContent = `当前已保存：${savedHint || '********'}（留空则保持原地址不变）`;
    } else if (this._selectedPreset === 'serverchan') {
      hintEl.textContent = '支持 Server酱 Turbo（https://sctapi.ftqq.com/<SendKey>.send）、Server酱³ 地址，或直接粘贴 SendKey 自动补全。';
    } else {
      hintEl.textContent = '留空则不修改已保存地址；新填写后以 0600 权限写入设备。';
    }

    const tgChat = cfg.telegram_chat || cfg.telegram_chat_id || '';
    if (tgChat && !this._root.querySelector('#sms-fwd-tg-chat').value) {
      this._root.querySelector('#sms-fwd-tg-chat').value = tgChat;
    }

    // Logs
    const logsEl = this._root.querySelector('#sms-fwd-logs');
    if (!this._fwdLogs.length) {
      logsEl.innerHTML = '<div style="color:var(--muted);padding:12px 0">暂无推送投递记录</div>';
    } else {
      logsEl.innerHTML = this._fwdLogs.map(item => {
        const result = item.result || item.status;
        const ok = item.ok === true || item.ok === 1 || result === 'ok';
        const failed = item.ok === false || item.ok === 0 || ['error', 'failed', 'fail'].includes(result);
        const title = item.text || (item.peer ? `${item.peer} → ${item.channel || 'webhook'}` : (item.target || item.msg || '推送事件'));
        const badge = item.detail || result || (ok ? '成功' : failed ? '失败' : '未知');
        const tsNum = Number(item.time);
        const timeText = (Number.isFinite(tsNum) && tsNum > 1e9)
          ? new Date(tsNum * 1000).toLocaleString('zh-CN', { hour12: false })
          : String(item.time || '');
        return `
          <div class="card" style="padding:10px 12px;background:var(--surface)">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:4px">
              <span style="font-weight:600">${app.escapeHtml(title)}</span>
              <span class="pill ${ok ? 'green' : failed ? 'red' : 'gray'}" style="font-size:10.5px;padding:1px 7px">${app.escapeHtml(badge)}</span>
            </div>
            <div style="font-size:11px;color:var(--subtle)">${app.escapeHtml(timeText)}</div>
          </div>`;
      }).join('');
    }
  },

  async _saveForwardConfig() {
    if (!this._root) return;
    const btn = this._root.querySelector('#sms-fwd-save');
    const enabled = this._root.querySelector('#sms-fwd-enabled-sw').classList.contains('on') ? '1' : '0';
    const calls = this._root.querySelector('#sms-fwd-calls-sw').classList.contains('on') ? '1' : '0';
    const tpl = this._root.querySelector('#sms-fwd-tpl').value;
    const isTg = this._selectedPreset === 'telegram';

    const signal = this._signal;
    const params = forwardingParams(this._fwdConfig, {
      enabled, calls, preset: this._selectedPreset, template: tpl
    });

    if (this._selectedPreset && !isTg) {
      let urlVal = this._root.querySelector('#sms-fwd-url').value.trim();
      if (urlVal && this._selectedPreset === 'serverchan' && !/^https?:\/\//i.test(urlVal)) {
        const sct3 = urlVal.match(/^sctp(\d+)t[A-Za-z0-9]+$/i);
        if (sct3) {
          urlVal = `https://${sct3[1]}.push.ft07.com/send/${urlVal}.send`;
        } else if (/^SCT[A-Za-z0-9]+$/i.test(urlVal)) {
          urlVal = `https://sctapi.ftqq.com/${urlVal}.send`;
        }
      }
      if (urlVal) params.webhook_url = urlVal;
    } else if (isTg) {
      const tgToken = this._root.querySelector('#sms-fwd-tg-token').value.trim();
      const tgChat = this._root.querySelector('#sms-fwd-tg-chat').value.trim();
      if (tgToken) params.telegram_token = tgToken;
      params.telegram_chat = tgChat;
    }

    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      await ubus.call('mu300dash', 'forward_set', params);
      if (signal.aborted) return;
      this._root.querySelector('#sms-fwd-url').value = '';
      this._root.querySelector('#sms-fwd-tg-token').value = '';
      app.toast('转发规则已安全保存 (0600)', 'success');
      await this._loadForwardConfig({ silent: true });
    } catch (err) {
      app.toast(`保存转发配置失败：${err.message}`, 'error');
    } finally {
      if (!signal.aborted) btn.disabled = btn.closest('.push-col-l').inert;
      btn.textContent = '保存转发配置';
    }
  },

  async _testForward() {
    if (!this._root) return;
    const cfg = this._fwdConfig || {};
    const hasUnsavedUrl = Boolean(this._root.querySelector('#sms-fwd-url')?.value.trim()
      || this._root.querySelector('#sms-fwd-tg-token')?.value.trim());
    const hasTarget = Number(cfg.webhook) === 1 || Number(cfg.telegram) === 1 || Number(cfg.email) === 1 || Number(cfg.sms) === 1;
    if (hasUnsavedUrl || !hasTarget) {
      app.toast('请先点击「保存转发配置」保存通道与地址，再发送测试通知', 'warn');
      return;
    }
    const btn = this._root.querySelector('#sms-fwd-test');
    if (btn) { btn.disabled = true; btn.textContent = '发送中…'; }
    try {
      await ubus.call('mu300dash', 'forward_test', {});
      app.toast('测试通知已发起，稍候查看右侧投递日志 ✓', 'success');
      await this._loadForwardConfig({ silent: true });
      const sig = this._signal;
      setTimeout(() => { if (!sig?.aborted) this._loadForwardConfig({ silent: true }); }, 2200);
    } catch (err) {
      app.toast(`测试推送失败：${err.message}`, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '⚡ 发送测试通知'; }
    }
  },

  async _clearForwardLogs() {
    try {
      await ubus.call('mu300dash', 'forward_log_clear', {});
      this._fwdLogs = [];
      this._renderForwardUI();
      app.toast('投递日志已清空', 'success');
    } catch (err) {
      app.toast(`清空日志失败：${err.message}`, 'error');
    }
  }
};

registerPage('sms', smsPage);
export default smsPage;
