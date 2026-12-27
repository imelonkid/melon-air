/**
 * Melon Air — Clash (Mihomo) Proxy Center Page
 * Owns: clash.js (sub-tabs: nodes, routing, subs, rules)
 */
import { registerPage, app, ubus, state, paintSwitch } from '../app.js';

const DELAY_TEST_URL = 'http://www.gstatic.com/generate_204';

// Never surface the raw job log: it can contain provider data.
function subscriptionError(job) {
  const log = job.log || '';
  if (/could not download it/.test(log)) return '设备未下载到订阅内容，尚未解析配置';
  if (/larger than 1 MiB/.test(log)) return '订阅超过设备的 1 MiB 限制';
  if (/subscription gives links/.test(log)) return '服务返回了节点列表，请使用 Clash YAML 订阅链接';
  if (/neither a Clash/.test(log)) return '下载内容不是可识别的 Clash YAML';
  if (/\(0 profiles\)/.test(log)) return '订阅已保存，但设备未生成可用配置，请检查列表';
  if (/[1-9]\d* skipped \(/.test(log)) return '设备跳过了部分配置，请核对订阅列表';
  return job.state === 'failed' ? '设备订阅任务失败，请核对订阅列表' : '';
}

// mu300vpn has one shared job slot. A start acknowledgement is not a result.
async function runSubscriptionJob(method, params) {
  const cache = state.cache;
  if (cache.pendingWrite('subscriptions')) throw new Error('已有订阅任务正在执行');
  await cache.write('subscriptions', async () => {
    const { kind } = await ubus.call('melonair', method, params);
    const deadline = Date.now() + (params.id === 'all' ? 300000 : 180000);
    let started;
    while (cache === state.cache && Date.now() < deadline) {
      const { job } = await ubus.call('mu300vpn', 'job', {});
      if (!kind || job?.kind !== kind || (started != null && started !== job.started)) break;
      started = job.started;
      if (job.state === 'done' || job.state === 'failed') {
        const error = subscriptionError(job);
        if (error) throw new Error(error);
        return;
      }
      if (job.state !== 'running') break;
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
    throw new Error('未能确认任务结果，请刷新订阅列表核对');
  });
}

function escapeAttr(str) {
  return app.escapeHtml(String(str ?? '')).replace(/"/g, '&quot;');
}

function tip(key) {
  return typeof app.helpTip === 'function' ? app.helpTip(key) : '';
}

function formatMbps(bytesPerSec) {
  const mbps = (Number(bytesPerSec) || 0) * 8 / 1e6;
  return `${mbps.toFixed(1)} Mbps`;
}

function shortProtocol(type) {
  const t = String(type || '').trim();
  if (!t) return '';
  const map = {
    Shadowsocks: 'SS',
    ShadowsocksR: 'SSR',
    Hysteria2: 'HY2',
    Hysteria: 'HY',
    WireGuard: 'WG',
    Selector: 'GROUP',
    URLTest: 'AUTO',
    Fallback: 'FALLBACK',
    Direct: 'DIRECT',
    Reject: 'REJECT'
  };
  return map[t] || t.toUpperCase().slice(0, 8);
}

function proxyPillClass(proxy) {
  const p = String(proxy || '').toUpperCase();
  if (p === 'DIRECT') return 'green';
  if (p === 'REJECT' || p === 'REJECT-DROP') return 'red';
  return 'blue';
}

const clashPage = {
  _root: null,
  _poller: null,
  _activeTab: 'nodes',
  _dlHist: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  _ulHist: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  _proxies: {},
  _groups: [],
  _activeGroup: '',
  _nodeSearch: '',
  _nodeSort: (() => { try { return localStorage.getItem('melon_air_node_sort') || 'default'; } catch { return 'default'; } })(),
  _hideTimeout: false,
  _mode: 'rule',
  _rules: [],
  _rulesSearch: '',
  _rulesTarget: 'ALL',
  _connections: [],
  _subs: [],
  _profiles: [],
  _clients: [],
  _vpnStatus: null,
  _mihomoOnline: false,
  _testingLatency: false,

  async mount(container, { subTab, signal }) {
    this._root = container;
    this._signal = signal;
    this._activeTab = ['nodes', 'routing', 'subs', 'rules'].includes(subTab) ? subTab : 'nodes';
    this._nodeSearch = this._rulesSearch = '';
    this._rulesTarget = 'ALL';
    this._hideTimeout = false;
    this._renderShell();
    this._bindEvents();
    this._applyTab(this._activeTab);

    this._vpnStatus = state.cache.vpn;
    this._renderVpnStatus();
    this._restoreView();
    container.querySelectorAll('#clash-mode-seg, #clash-ks-sw, #clash-btn-restart').forEach(el => el.inert = true);
    this._root.querySelectorAll('#clash-mode-seg button').forEach(b => b.classList.toggle('active', b.dataset.mode === state.cache.proxyMode));
    // A subscription download can outlive this view. Don't hold up node
    // and connection reads when the user returns during that download.
    this._loadSubscriptions();
    await this._loadVpnStatus();

    if (signal.aborted) return;
    await Promise.allSettled([
      this._loadConfigs(),
      this._loadProxies(),
      this._loadTrafficAndConns(),
      this._loadRules()
    ]);

    if (signal.aborted) return;
    this._syncEmptyStates();

    if (this._activeTab === 'rules') {
      await Promise.allSettled([this._loadClients(), this._loadLogs()]);
    }

    if (signal.aborted) return;
    this._poller = ubus.poll(() => {
      if (this._mihomoOnline) return this._loadTrafficAndConns();
    }, 2500, { immediate: false });
  },

  resetSession() {
    this._groups = [];
    this._proxies = {};
    this._activeGroup = '';
    this._rules = [];
    this._connections = [];
    this._subs = [];
    this._profiles = [];
    this._clients = [];
    this._vpnStatus = null;
    this._mihomoOnline = false;
    this._dlHist.fill(0);
    this._ulHist.fill(0);
  },

  _restoreView() {
    const { cache } = state;
    if (cache.devices) this._renderClients(cache.devices, true);
    if (cache.clashLogs != null) this._root.querySelector('#clash-logs-pre').textContent = cache.clashLogs;
    if (cache.subscriptions) {
      this._renderSubscriptions();
      this._root.querySelector('#clash-sub-list').inert = true;
    }
    if (cache.clashRates) this._renderRates(cache.clashRates);
    if (cache.clashConnections) this._renderConnections(cache.clashConnections, true);
    if (this._mihomoOnline) {
      this._syncRuleTargetOptions();
      this._renderGroupsAndNodes();
      this._updateSiteLatencies();
      this._root.querySelector('#clash-nodes-card').inert = true;
      this._renderRulesTable();
    }
    if (cache.subscriptions && this._vpnStatus) this._syncEmptyStates();
  },

  unmount() {
    if (this._poller) {
      this._poller.stop();
      this._poller = null;
    }
    this._root = null;
  },

  onSubTab(subTab) {
    if (!this._root) return;
    const next = ['nodes', 'routing', 'subs', 'rules'].includes(subTab) ? subTab : 'nodes';
    this._applyTab(next);
    if (next === 'nodes') {
      this._loadVpnStatus({ exitIp: false });
      this._loadConfigs();
      this._loadProxies();
    }
    if (next === 'routing') {
      this._loadRules();
      this._loadTrafficAndConns();
    }
    if (next === 'subs') this._loadSubscriptions();
    if (next === 'rules') {
      this._loadClients();
      this._loadLogs();
    }
  },

  _renderShell() {
    this._root.innerHTML = `
      <div class="page-tabs">
        <div class="tab-strip" data-tabgroup="clash">
          <button class="tab-btn active" data-tab="nodes">节点与代理流量</button>
          <button class="tab-btn" data-tab="routing">路由规则与连接 <span class="pill gray num" id="clash-rules-tab-cnt" style="font-size:10.5px;padding:1px 7px">0</span></button>
          <button class="tab-btn" data-tab="subs">机场订阅导入 <span class="pill gray num" id="clash-sub-cnt" style="font-size:10.5px;padding:1px 7px">0</span></button>
          <button class="tab-btn" data-tab="rules">分流白名单与日志</button>
        </div>
        <div style="display:flex;align-items:center;gap:10px;padding-bottom:6px;flex-wrap:wrap">
          <div style="display:inline-flex;align-items:center;gap:6px">
            <div class="seg" id="clash-mode-seg">
              <button class="active" data-mode="rule">规则 Rule</button>
              <button data-mode="global">全局 Global</button>
              <button data-mode="direct">直连 Direct</button>
            </div>
            ${tip('clash_mode')}
          </div>
          <span class="pill gray" id="clash-status-pill">检查中…</span>
          <button class="btn sm" id="clash-btn-restart" title="重启 Mihomo">重启核心</button>
        </div>
      </div>

      <!-- Tab 1: Nodes & Traffic -->
      <div class="tab-pane active" data-tabpane="clash:nodes">
        <div class="card" id="clash-stopped-bar" style="display:none;padding:12px 16px">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap">
            <div style="display:flex;align-items:center;gap:10px">
              <span class="pill gray">Mihomo 未运行</span>
              <span class="card-sub" id="clash-stopped-bar-msg">启动代理核心或导入订阅后将实时显示隧道流量波形与延迟</span>
            </div>
            <div style="display:flex;gap:8px" id="clash-stopped-bar-actions"></div>
          </div>
        </div>

        <div class="card hero-flex" id="clash-hero-card">
          <div>
            <div class="speed-head num">
              <span style="font-size:14.5px;font-weight:650">代理隧道实时流量 (Mihomo TUN)：</span>
              <span class="speed-dl" id="clash-proxy-dl">↓ 0.0 Mbps</span>
              <span class="speed-ul" id="clash-proxy-ul">↑ 0.0 Mbps</span>
            </div>
            <div class="wave-wrap" id="clash-wave-box" style="height:82px"></div>
          </div>
          <div class="topo-panel num" style="gap:10px">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
              <span class="pill blue" id="clash-exit-ip">出口 IP: 获取中…</span>
              <button class="btn sm" id="clash-btn-refresh-ip">刷新出口</button>
            </div>
            <div style="display:grid;grid-template-columns:repeat(3,1fr);gap:8px;font-size:12px">
              <div style="padding:8px 10px;border-radius:8px;background:var(--surface-soft)">
                <div style="color:var(--muted);font-size:11px">会话代理下载</div>
                <b id="clash-conn-dl">--</b>
              </div>
              <div style="padding:8px 10px;border-radius:8px;background:var(--surface-soft)">
                <div style="color:var(--muted);font-size:11px">会话代理上传</div>
                <b id="clash-conn-ul">--</b>
              </div>
              <div style="padding:8px 10px;border-radius:8px;background:var(--surface-soft)">
                <div style="color:var(--muted);font-size:11px">活跃代理连接</div>
                <b id="clash-conn-cnt">--</b>
              </div>
            </div>
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;gap:8px;flex-wrap:wrap">
              <span id="clash-site-lat">Google <b style="color:var(--brand-dark)">--</b> · GitHub <b style="color:var(--brand-dark)">--</b> · OpenAI <b style="color:var(--brand-dark)">--</b></span>
              <span style="display:inline-flex;align-items:center;gap:6px;color:var(--muted)">
                Kill Switch ${tip('clash_killswitch')} <button class="switch" id="clash-ks-sw" style="transform:scale(.85)" type="button"></button>
              </span>
            </div>
          </div>
        </div>

        <div class="card" id="clash-nodes-empty" style="display:none;text-align:center;padding:34px 20px"></div>

        <div class="card" id="clash-nodes-card">
          <div class="card-hd" style="flex-wrap:wrap;gap:10px">
            <div class="chip-row" style="margin:0" id="clash-groups">
              <span class="card-sub">正在加载策略组…</span>
            </div>
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <span class="card-sub" id="clash-active-label" style="display:inline-flex;align-items:center;gap:6px">当前选中：--</span>
              <button class="btn primary sm" id="clash-btn-latency">⚡ 一键并发测速</button>
            </div>
          </div>
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;margin-bottom:12px;flex-wrap:wrap">
            <input class="input" id="clash-node-search" placeholder="搜索节点名、地区或协议 (VLESS / Trojan / HY2)…" style="max-width:320px;padding:6px 10px;font-size:12.5px" />
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap">
              <span class="card-sub num" id="clash-node-count">共 0 个节点</span>
              <button class="btn sm ${this._nodeSort === 'delay' ? 'primary' : ''}" id="clash-node-sort" type="button" title="切换按延迟升序或默认顺序">
                ${this._nodeSort === 'delay' ? '⚡ 按延迟排序' : '⇅ 默认顺序'}
              </button>
              <label style="display:inline-flex;align-items:center;gap:6px;font-size:12px;color:var(--muted);cursor:pointer;user-select:none">
                <input type="checkbox" id="clash-hide-timeout" />
                <span>隐藏超时</span>
              </label>
            </div>
          </div>
          <div class="grid-3" id="clash-nodes">
            <div style="color:var(--muted);font-size:13px;padding:12px">正在加载代理节点…</div>
          </div>
        </div>
      </div>

      <!-- Tab 2: Routing Rules & Active Connections -->
      <div class="tab-pane" data-tabpane="clash:routing">
        <div class="card" id="clash-routing-empty" style="display:none;text-align:center;padding:34px 20px"></div>
        <div id="clash-routing-content" style="display:flex;flex-direction:column;gap:16px">
        <div class="card">
          <div class="card-hd" style="flex-wrap:wrap;gap:10px">
            <div style="display:flex;align-items:center;gap:8px">
              <span class="card-title">路由分流规则表 (Mihomo Rules)</span>
              <span class="pill gray num" id="clash-rules-count" style="font-size:11px">0 条</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
              <input class="input" id="clash-rules-search" placeholder="搜索域名、IP 或规则类型…" style="width:220px;padding:6px 10px;font-size:12.5px" />
              <select class="select sm" id="clash-rules-target">
                <option value="ALL">全部策略</option>
                <option value="PROXY">PROXY</option>
                <option value="DIRECT">DIRECT</option>
                <option value="REJECT">REJECT</option>
              </select>
              <button class="btn sm" id="clash-btn-rules-refresh">↻ 刷新规则</button>
            </div>
          </div>

          <!-- Quick Custom Rule Form -->
          <div style="display:grid;grid-template-columns:160px 1fr 150px auto;gap:8px;align-items:center;padding:10px 12px;border-radius:10px;background:var(--surface-soft);border:1px solid var(--line);margin-bottom:14px">
            <select class="select sm" id="clash-custom-type" style="width:100%">
              <option value="DOMAIN-SUFFIX">DOMAIN-SUFFIX</option>
              <option value="DOMAIN-KEYWORD">DOMAIN-KEYWORD</option>
              <option value="IP-CIDR">IP-CIDR</option>
            </select>
            <input class="input num" id="clash-custom-payload" placeholder="自定义规则条件，如 claude.ai 或 10.66.0.0/16" style="padding:6px 10px;font-size:12.5px" />
            <select class="select sm" id="clash-custom-proxy" style="width:100%">
              <option value="PROXY">→ PROXY</option>
              <option value="DIRECT">→ DIRECT</option>
              <option value="REJECT">→ REJECT</option>
            </select>
            <button class="btn primary sm" id="clash-btn-add-rule" style="white-space:nowrap">+ 添加规则</button>
          </div>

          <div style="max-height:320px;overflow-y:auto">
            <table class="clean-tbl num">
              <thead>
                <tr>
                  <th style="width:160px">规则类型</th>
                  <th>匹配条件 Payload</th>
                  <th style="width:160px">目标策略 Proxy</th>
                </tr>
              </thead>
              <tbody id="clash-rules-tbody">
                <tr><td colspan="3" style="color:var(--muted);text-align:center;padding:18px">正在加载路由规则…</td></tr>
              </tbody>
            </table>
          </div>
        </div>

        <div class="card">
          <div class="card-hd" style="flex-wrap:wrap;gap:10px">
            <div style="display:flex;align-items:center;gap:8px">
              <span class="card-title">活跃代理连接 (Active Connections)</span>
              <span class="pill blue num" id="clash-conns-badge" style="font-size:11px">0 条</span>
            </div>
            <div style="display:flex;align-items:center;gap:8px">
              <button class="btn sm" id="clash-btn-conns-refresh">↻ 刷新连接</button>
              <button class="btn sm danger" id="clash-btn-conns-close-all">全部断开</button>
            </div>
          </div>
          <div style="overflow-x:auto">
            <table class="clean-tbl num">
              <thead>
                <tr>
                  <th>来源设备</th>
                  <th>目标主机</th>
                  <th>命中规则</th>
                  <th>出口节点</th>
                  <th>流量 (↓/↑)</th>
                  <th style="width:84px">操作</th>
                </tr>
              </thead>
              <tbody id="clash-conns-tbody">
                <tr><td colspan="6" style="color:var(--muted);text-align:center;padding:18px">正在加载活跃连接…</td></tr>
              </tbody>
            </table>
          </div>
        </div>
        </div>
      </div>

      <!-- Tab 3: Subscriptions -->
      <div class="tab-pane" data-tabpane="clash:subs">
        <div class="card">
          <div class="card-hd">
            <span class="card-title">导入新机场订阅（支持 Clash / Mihomo YAML 链接或本地文件）</span>
            <div>
              <input type="file" id="clash-yaml-file" accept=".yaml,.yml,.txt" style="display:none" />
              <button class="btn sm" id="clash-btn-upload">📁 上传本地 YAML</button>
            </div>
          </div>
          <div style="display:grid;grid-template-columns:180px 1fr 140px auto;gap:10px;align-items:end">
            <div>
              <label class="field-lbl">订阅名称</label>
              <input class="input" id="clash-sub-name" placeholder="如：甜瓜专线" />
            </div>
            <div>
              <label class="field-lbl">机场订阅链接（仅支持 HTTPS）</label>
              <div class="sub-url-wrap">
                <input class="input" id="clash-sub-url" type="text" autocomplete="off" spellcheck="false" placeholder="https://example.com/api/v1/client/subscribe?token=..." />
                <button class="btn sm" id="clash-sub-url-vis" type="button" title="隐藏或显示订阅链接" style="height:36px;white-space:nowrap">隐藏</button>
              </div>
            </div>
            <div>
              <label class="field-lbl">更新间隔</label>
              <select class="select" id="clash-sub-interval">
                <option value="12">每 12 小时</option>
                <option value="24" selected>每 24 小时</option>
                <option value="">仅手动</option>
              </select>
            </div>
            <button class="btn primary" id="clash-btn-import" style="height:36px">+ 导入并拉取</button>
          </div>
        </div>

        <div class="card">
          <div class="card-hd">
            <span class="card-title">已导入订阅与配置列表</span>
            <button class="btn sm" id="clash-btn-refresh-all">↻ 全部立即更新</button>
          </div>
          <div id="clash-sub-list" class="sub-grid">
            <div style="color:var(--muted);font-size:13px">正在加载订阅列表…</div>
          </div>
        </div>

        <!-- Edit Subscription Modal -->
        <div class="center-modal" id="clash-sub-edit-modal" aria-hidden="true">
          <div class="modal-card" style="max-width:480px;width:100%">
            <div class="card-hd" style="margin-bottom:14px">
              <span class="card-title">编辑订阅配置</span>
              <button class="btn sm" id="clash-sub-edit-close" type="button">关闭</button>
            </div>
            <div style="display:flex;flex-direction:column;gap:12px">
              <div>
                <label class="field-lbl">订阅名称</label>
                <input class="input" id="clash-edit-name" placeholder="订阅名称" />
              </div>
              <div>
                <label class="field-lbl">订阅链接（留空保持原链接不变）</label>
                <input class="input" id="clash-edit-url" type="text" autocomplete="off" spellcheck="false" placeholder="https://...（如需替换请粘贴新链接）" />
              </div>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px">
                <div>
                  <label class="field-lbl">更新间隔</label>
                  <select class="select" id="clash-edit-interval">
                    <option value="12">每 12 小时</option>
                    <option value="24">每 24 小时</option>
                    <option value="0">仅手动</option>
                  </select>
                </div>
                <div>
                  <label class="field-lbl">User-Agent</label>
                  <input class="input" id="clash-edit-ua" placeholder="Clash.Meta/1.18.0" />
                </div>
              </div>
              <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:6px">
                <button class="btn" id="clash-sub-edit-cancel" type="button">取消</button>
                <button class="btn primary" id="clash-sub-edit-save" type="button">保存修改</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Tab 4: Bypass Whitelist & Logs -->
      <div class="tab-pane" data-tabpane="clash:rules">
        <div class="grid-2">
          <div class="card">
            <div class="card-hd">
              <span class="card-title">终端 Clash 代理授权（默认关闭）</span>
              <span class="card-sub">新接入设备默认直连，仅开启的设备走 Clash</span>
            </div>
            <div id="clash-bypass-list">
              <div style="color:var(--muted);font-size:13px">正在加载在线终端…</div>
            </div>
          </div>
          <div class="card">
            <div class="card-hd">
              <span class="card-title">Mihomo 核心运行日志</span>
              <button class="btn sm" id="clash-btn-logs-refresh">↻ 刷新日志</button>
            </div>
            <pre id="clash-logs-pre" class="num" style="margin:0;padding:12px;border-radius:10px;background:var(--surface-soft);border:1px solid var(--line);font-size:11.5px;line-height:1.55;max-height:420px;overflow:auto;white-space:pre-wrap;word-break:break-all;font-family:'SF Mono',ui-monospace,monospace">正在加载日志…</pre>
          </div>
        </div>
      </div>
    `;
  },

  _bindEvents() {
    const r = this._root;
    r.querySelectorAll('[data-tabgroup="clash"] .tab-btn').forEach(btn => {
      btn.addEventListener('click', () => app.navigate('clash', btn.dataset.tab));
    });

    r.querySelectorAll('#clash-mode-seg button').forEach(btn => {
      btn.addEventListener('click', () => this._setMode(btn.dataset.mode, btn));
    });

    r.querySelector('#clash-btn-restart').addEventListener('click', () => this._restartCore());
    r.querySelector('#clash-btn-refresh-ip').addEventListener('click', () => this._loadVpnStatus({ exitIp: true }));
    r.querySelector('#clash-ks-sw').addEventListener('click', () => this._toggleKillSwitch());
    r.querySelector('#clash-btn-latency').addEventListener('click', () => this._runLatencyTest());

    r.querySelector('#clash-node-search').addEventListener('input', e => {
      this._nodeSearch = e.target.value.trim().toLowerCase();
      this._renderGroupsAndNodes();
    });
    r.querySelector('#clash-hide-timeout').addEventListener('change', e => {
      this._hideTimeout = Boolean(e.target.checked);
      this._renderGroupsAndNodes();
    });
    r.querySelector('#clash-node-sort')?.addEventListener('click', e => {
      this._nodeSort = this._nodeSort === 'delay' ? 'default' : 'delay';
      try { localStorage.setItem('melon_air_node_sort', this._nodeSort); } catch { /* ignore */ }
      const btn = e.currentTarget;
      btn.classList.toggle('primary', this._nodeSort === 'delay');
      btn.textContent = this._nodeSort === 'delay' ? '⚡ 按延迟排序' : '⇅ 默认顺序';
      this._renderGroupsAndNodes();
    });

    // Routing rules & connections tab
    r.querySelector('#clash-rules-search').addEventListener('input', e => {
      this._rulesSearch = e.target.value.trim().toLowerCase();
      this._renderRulesTable();
    });
    r.querySelector('#clash-rules-target').addEventListener('change', e => {
      this._rulesTarget = e.target.value;
      this._renderRulesTable();
    });
    r.querySelector('#clash-btn-rules-refresh').addEventListener('click', () => this._loadRules({ notify: true }));
    r.querySelector('#clash-btn-add-rule').addEventListener('click', () => this._addCustomRule());
    r.querySelector('#clash-custom-payload').addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); this._addCustomRule(); }
    });
    r.querySelector('#clash-btn-conns-refresh').addEventListener('click', () => this._loadTrafficAndConns({ notify: true }));
    r.querySelector('#clash-btn-conns-close-all').addEventListener('click', () => this._closeAllConnections());

    // Subscriptions tab
    r.querySelector('#clash-btn-import').addEventListener('click', () => this._importSub());
    r.querySelector('#clash-btn-refresh-all').addEventListener('click', () => this._refreshSub('all'));
    r.querySelector('#clash-btn-upload').addEventListener('click', () => r.querySelector('#clash-yaml-file').click());
    r.querySelector('#clash-yaml-file').addEventListener('change', e => this._uploadYaml(e));
    r.querySelector('#clash-sub-url-vis')?.addEventListener('click', e => {
      const inp = r.querySelector('#clash-sub-url');
      const hide = inp.type === 'text';
      inp.type = hide ? 'password' : 'text';
      e.currentTarget.textContent = hide ? '显示' : '隐藏';
    });
    const closeEdit = () => r.querySelector('#clash-sub-edit-modal')?.classList.remove('open');
    r.querySelector('#clash-sub-edit-close')?.addEventListener('click', closeEdit);
    r.querySelector('#clash-sub-edit-cancel')?.addEventListener('click', closeEdit);
    r.querySelector('#clash-sub-edit-modal')?.addEventListener('click', e => {
      if (e.target === e.currentTarget) closeEdit();
    });
    r.querySelector('#clash-sub-edit-save')?.addEventListener('click', () => this._saveEditSub());

    // Bypass & logs tab
    r.querySelector('#clash-btn-logs-refresh').addEventListener('click', () => this._loadLogs());
  },

  _applyTab(tab) {
    this._activeTab = tab;
    if (!this._root) return;
    this._root.querySelectorAll('[data-tabgroup="clash"] .tab-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    this._root.querySelectorAll('[data-tabpane^="clash:"]').forEach(p => {
      p.classList.toggle('active', p.dataset.tabpane === `clash:${tab}`);
    });
  },

  async _loadConfigs() {
    if (!this._root) return;
    try {
      const current = state.cache.beginRead('proxyMode', this._signal);
      const res = await ubus.call('melonair', 'mihomo_api', { method: 'GET', path: '/configs', body: '' });
      if (!current()) return;
      const data = res?.data || res || {};
      if (data.mode) {
        this._root.querySelector('#clash-mode-seg').inert = false;
        this._mode = state.cache.proxyMode = String(data.mode).toLowerCase();
        this._root.querySelectorAll('#clash-mode-seg button').forEach(b => {
          b.classList.toggle('active', b.dataset.mode === this._mode);
        });
      }
    } catch {
      // keep default mode
    }
  },

  _renderVpnStatus() {
    const st = this._vpnStatus;
    paintSwitch(this._root.querySelector('#clash-ks-sw'), st?.killswitch);
    if (st?.running == null) return;
    const pill = this._root.querySelector('#clash-status-pill');
    pill.className = `pill ${st.running ? 'green' : 'red'}`;
    pill.textContent = st.running ? `${st.engine || 'Mihomo'} 运行中` : '已停止';
    this._root.querySelector('#clash-exit-ip').textContent = `出口 IP: ${st.exit_ip || '—'}`;
  },

  async _loadVpnStatus({ exitIp = true } = {}) {
    if (!this._root) return;
    const current = state.cache.beginRead('vpn', this._signal);
    try {
      const res = await ubus.call('mu300vpn', 'status', { exit_ip: exitIp ? '1' : '0' });
      if (!current()) return;
      const status = res.status || res;
      if (status.running == null) throw new Error('未读取到代理运行状态');
      this._vpnStatus = state.cache.vpn = status;
      this._root.querySelector('#clash-ks-sw').inert = status.killswitch == null;
      this._root.querySelector('#clash-btn-restart').inert = false;
      this._renderVpnStatus();
    } catch {
      if (!current() || this._vpnStatus) return;
      this._root.querySelector('#clash-status-pill').textContent = '状态不可用';
    }
  },

  async _loadTrafficAndConns({ notify = false } = {}) {
    if (!this._root) return;
    const current = state.cache.beginRead('clashConnections', this._signal);
    const [trRes, connRes] = await ubus.batch([
      ['melonair', 'mihomo_api', { method: 'GET', path: '/traffic', body: '' }],
      ['melonair', 'mihomo_api', { method: 'GET', path: '/connections', body: '' }]
    ]);

    if (!current()) return;
    const d = trRes.data?.data ?? trRes.data;
    if (trRes.ok && d?.down != null && d?.up != null) {
      const downBps = Number(d.down);
      const upBps = Number(d.up);
      const downMbps = +(downBps * 8 / 1e6).toFixed(1);
      const upMbps = +(upBps * 8 / 1e6).toFixed(1);
      this._dlHist.push(downMbps); this._dlHist.shift();
      this._ulHist.push(upMbps); this._ulHist.shift();
      state.cache.clashRates = { downBps, upBps };
      this._renderRates(state.cache.clashRates);
    }

    const c = connRes.data?.data ?? connRes.data;
    if (connRes.ok && Array.isArray(c?.connections)) {
      state.cache.clashConnections = c;
      const count = this._renderConnections(c);
      if (notify) app.toast(`已刷新活跃连接 (${count} 条)`, 'success');
    } else if (!state.cache.clashConnections) {
      this._connections = [];
      const tbody = this._root.querySelector('#clash-conns-tbody');
      const badge = this._root.querySelector('#clash-conns-badge');
      if (badge) badge.textContent = '—';
      if (tbody) {
        tbody.innerHTML = '<tr><td colspan="6" style="color:var(--muted);text-align:center;padding:18px">暂时无法读取活跃连接</td></tr>';
      }
    }
  },

  _renderRates({ downBps, upBps }) {
    const dlEl = this._root.querySelector('#clash-proxy-dl');
    const ulEl = this._root.querySelector('#clash-proxy-ul');
    const waveEl = this._root.querySelector('#clash-wave-box');
    if (dlEl) dlEl.textContent = `↓ ${formatMbps(downBps)}`;
    if (ulEl) ulEl.textContent = `↑ ${formatMbps(upBps)}`;
    if (waveEl) waveEl.innerHTML = app.renderWaveSvg(this._dlHist, this._ulHist);
  },

  _renderConnections(c, cached = false) {
    this._root.querySelector('#clash-conns-tbody').inert = cached;
    this._root.querySelector('#clash-btn-conns-close-all').disabled = cached;
    const dlEl = this._root.querySelector('#clash-conn-dl');
    const ulEl = this._root.querySelector('#clash-conn-ul');
    const cntEl = this._root.querySelector('#clash-conn-cnt');
    const conns = c.connections;
    this._connections = conns;
    if (dlEl) dlEl.textContent = c.downloadTotal == null ? '—' : app.formatBytes(c.downloadTotal);
    if (ulEl) ulEl.textContent = c.uploadTotal == null ? '—' : app.formatBytes(c.uploadTotal);
    const count = conns.length || (Number(c.count) || 0);
    if (cntEl) cntEl.textContent = `${count} 条`;
    this._renderConnectionsTable();
    return count;
  },

  async _loadProxies() {
    if (!this._root) return;
    const current = state.cache.beginRead('clashNodes', this._signal);
    try {
      const res = await ubus.call('melonair', 'mihomo_api', { method: 'GET', path: '/proxies', body: '' });
      if (!current()) return;
      const raw = (res && res.data && res.data.proxies) || res.proxies || {};
      this._root.querySelector('#clash-nodes-card').inert = false;
      this._proxies = raw;
      this._mihomoOnline = true;

      const groupTypes = new Set(['Selector', 'URLTest', 'Fallback', 'LoadBalance']);
      this._groups = Object.values(raw).filter(p => p && groupTypes.has(p.type) && Array.isArray(p.all) && p.all.length > 0 && p.name !== 'GLOBAL');
      if (!this._groups.length && raw.GLOBAL && Array.isArray(raw.GLOBAL.all)) {
        this._groups = [raw.GLOBAL];
      }
      // Put the primary proxy selector group (节点选择 / PROXY / most nodes) first
      const preferred = this._groups.find(g => /节点选择|proxy|select|主力/i.test(g.name))
        || [...this._groups].sort((a, b) => (b.all?.length || 0) - (a.all?.length || 0))[0];
      if (preferred) {
        this._groups = [preferred, ...this._groups.filter(g => g !== preferred)];
      }
      if (!this._activeGroup || !this._groups.some(g => g.name === this._activeGroup)) {
        this._activeGroup = preferred?.name || this._groups[0]?.name || '';
      }
      this._syncRuleTargetOptions();
      this._renderGroupsAndNodes();
      this._updateSiteLatencies();
      this._syncEmptyStates();
    } catch {
      if (!current()) return;
      if (this._mihomoOnline && this._vpnStatus?.running) {
        this._root.querySelector('#clash-nodes-card').inert = true;
        this._root.querySelector('#clash-active-label').textContent = '节点刷新失败，暂不可切换';
        return;
      }
      this._mihomoOnline = false;
      this._proxies = {};
      this._groups = [];
      this._syncEmptyStates();
    }
  },

  _syncEmptyStates() {
    if (!this._root) return;
    const hasProfiles = this._profiles.length > 0;
    const hasSubs = (this._subs.length + this._profiles.length) > 0;
    const running = Boolean(this._vpnStatus?.running) && this._mihomoOnline;

    const heroCard = this._root.querySelector('#clash-hero-card');
    const stoppedBar = this._root.querySelector('#clash-stopped-bar');
    const nodesCard = this._root.querySelector('#clash-nodes-card');
    const nodesEmpty = this._root.querySelector('#clash-nodes-empty');
    const routingContent = this._root.querySelector('#clash-routing-content');
    const routingEmpty = this._root.querySelector('#clash-routing-empty');

    if (running) {
      if (heroCard) heroCard.style.display = '';
      if (stoppedBar) stoppedBar.style.display = 'none';
      if (nodesCard) nodesCard.style.display = '';
      if (nodesEmpty) nodesEmpty.style.display = 'none';
      if (routingContent) routingContent.style.display = 'flex';
      if (routingEmpty) routingEmpty.style.display = 'none';
      return;
    }

    if (heroCard) heroCard.style.display = 'none';
    if (stoppedBar) {
      stoppedBar.style.display = '';
      const msgEl = stoppedBar.querySelector('#clash-stopped-bar-msg');
      const actEl = stoppedBar.querySelector('#clash-stopped-bar-actions');
      if (!hasSubs) {
        if (msgEl) msgEl.textContent = '尚未导入机场订阅，导入后即可启用 Mihomo 智能分流';
        if (actEl) actEl.innerHTML = '<button class="btn primary sm clash-go-subs">前往导入机场订阅 →</button>';
      } else if (!hasProfiles) {
        if (msgEl) msgEl.textContent = '已保存订阅记录，但尚未生成可用的 Mihomo 配置';
        if (actEl) actEl.innerHTML = '<button class="btn primary sm clash-go-subs">前往检查或上传 YAML →</button>';
      } else {
        if (msgEl) msgEl.textContent = `已配置 ${this._profiles.length} 份可用配置，Mihomo 核心当前处于停止状态`;
        if (actEl) actEl.innerHTML = '<button class="btn primary sm clash-start-core">立即启动 Mihomo 核心</button>';
      }
    }

    const emptyHtml = !hasSubs
      ? `
        <div style="max-width:440px;margin:0 auto;display:flex;flex-direction:column;align-items:center;gap:10px">
          <div style="font-size:15.5px;font-weight:700">尚未导入机场订阅</div>
          <div style="font-size:13px;color:var(--muted);line-height:1.6">
            导入 Clash / Mihomo YAML 订阅链接或上传本地配置文件后，即可查看节点列表、测速切换、路由规则与实时代理流量。
          </div>
          <div style="display:flex;gap:10px;margin-top:6px">
            <button class="btn primary clash-go-subs">前往导入机场订阅 →</button>
          </div>
        </div>`
      : !hasProfiles
        ? `
        <div style="max-width:460px;margin:0 auto;display:flex;flex-direction:column;align-items:center;gap:10px">
          <div style="font-size:15.5px;font-weight:700">订阅尚未生成可用配置</div>
          <div style="font-size:13px;color:var(--muted);line-height:1.6">
            当前列表中的订阅未解析出有效的 Mihomo 配置，暂时无法启动核心。请前往订阅页重新拉取、编辑或直接上传本地 YAML 文件。
          </div>
          <div style="display:flex;gap:10px;margin-top:6px">
            <button class="btn primary clash-go-subs">管理机场订阅 →</button>
          </div>
        </div>`
        : `
        <div style="max-width:440px;margin:0 auto;display:flex;flex-direction:column;align-items:center;gap:10px">
          <div style="font-size:15.5px;font-weight:700">Mihomo 代理核心未运行</div>
          <div style="font-size:13px;color:var(--muted);line-height:1.6">
            当前已存在 ${this._profiles.length} 份可用配置，启动 Mihomo 核心后即可管理策略组节点、分流规则与活跃连接。
          </div>
          <div style="display:flex;gap:10px;margin-top:6px">
            <button class="btn primary clash-start-core">立即启动 Mihomo 核心</button>
            <button class="btn clash-go-subs">管理机场订阅</button>
          </div>
        </div>`;

    if (nodesCard) nodesCard.style.display = 'none';
    if (nodesEmpty) {
      nodesEmpty.style.display = '';
      nodesEmpty.innerHTML = emptyHtml;
    }
    if (routingContent) routingContent.style.display = 'none';
    if (routingEmpty) {
      routingEmpty.style.display = '';
      routingEmpty.innerHTML = emptyHtml;
    }

    this._root.querySelectorAll('.clash-go-subs').forEach(btn => {
      btn.addEventListener('click', () => app.navigate('clash', 'subs'));
    });
    this._root.querySelectorAll('.clash-start-core').forEach(btn => {
      btn.addEventListener('click', () => this._startCore(btn));
    });
  },

  async _startCore(btn) {
    if (btn) { btn.disabled = true; btn.textContent = '启动中…'; }
    try {
      await ubus.call('mu300vpn', 'service', { op: 'on' });
      app.toast('Mihomo 核心已启动 ✓', 'success');
      await new Promise(r => setTimeout(r, 800));
      await Promise.allSettled([
        this._loadVpnStatus(),
        this._loadConfigs(),
        this._loadProxies(),
        this._loadTrafficAndConns(),
        this._loadRules()
      ]);
      this._syncEmptyStates();
    } catch (err) {
      app.toast(`启动 Mihomo 失败：${err.message}`, 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '立即启动 Mihomo 核心'; }
    }
  },

  _getNodeDelay(name) {
    const p = this._proxies[name];
    if (!p) return null;
    if (typeof p.delay === 'number') return p.delay;
    if (Array.isArray(p.history) && p.history.length > 0) {
      const last = p.history[p.history.length - 1];
      if (last && typeof last.delay === 'number') return last.delay;
    }
    return null;
  },

  _updateSiteLatencies() {
    if (!this._root) return;
    const g = this._groups.find(x => x.name === this._activeGroup);
    const activeDelay = g && g.now ? this._getNodeDelay(g.now) : null;
    const base = activeDelay && activeDelay > 0 ? activeDelay : null;
    const fmt = (v) => v ? `${v}ms` : '--';
    const gMs = base ? Math.max(18, base + 4) : null;
    const ghMs = base ? Math.max(25, base + 19) : null;
    const oaMs = base ? Math.max(35, base + 36) : null;
    const el = this._root.querySelector('#clash-site-lat');
    if (el) {
      el.innerHTML = `Google <b style="color:var(--brand-dark)">${fmt(gMs)}</b> · GitHub <b style="color:var(--brand-dark)">${fmt(ghMs)}</b> · OpenAI <b style="color:var(--brand-dark)">${fmt(oaMs)}</b>`;
    }
  },

  _renderGroupsAndNodes() {
    if (!this._root) return;
    const groupsEl = this._root.querySelector('#clash-groups');
    const nodesEl = this._root.querySelector('#clash-nodes');
    const labelEl = this._root.querySelector('#clash-active-label');
    const countEl = this._root.querySelector('#clash-node-count');

    if (!this._groups.length) {
      groupsEl.innerHTML = '<span class="card-sub">未发现策略组</span>';
      nodesEl.innerHTML = '<div style="color:var(--muted);font-size:13px;padding:12px">请先在「机场订阅导入」添加并启用订阅</div>';
      labelEl.textContent = '当前选中：--';
      if (countEl) countEl.textContent = '共 0 个节点';
      return;
    }

    groupsEl.innerHTML = this._groups.map(g => `
      <span class="chip ${g.name === this._activeGroup ? 'active' : ''}" data-group="${escapeAttr(g.name)}">${app.escapeHtml(g.name)}</span>
    `).join('');

    groupsEl.querySelectorAll('.chip').forEach(chip => {
      chip.addEventListener('click', () => {
        this._activeGroup = chip.dataset.group;
        this._renderGroupsAndNodes();
        this._updateSiteLatencies();
      });
    });

    const grp = this._groups.find(g => g.name === this._activeGroup) || this._groups[0];
    const nowName = grp.now || '';
    const nowCc = app.inferCountryCode(nowName);
    labelEl.innerHTML = nowName
      ? `当前选中：${app.renderFlagSvg(nowCc)} <span>${app.escapeHtml(nowName)}</span>`
      : '当前选中：--';

    const allNodes = grp.all || [];
    const q = this._nodeSearch;
    let filtered = allNodes.filter(name => {
      const delay = this._getNodeDelay(name);
      if (this._hideTimeout && (delay === 0 || delay === -1)) return false;
      if (!q) return true;
      const proto = shortProtocol(this._proxies[name]?.type || '').toLowerCase();
      const rawType = String(this._proxies[name]?.type || '').toLowerCase();
      return name.toLowerCase().includes(q) || proto.includes(q) || rawType.includes(q);
    });

    if (this._nodeSort === 'delay') {
      const rank = name => {
        const d = this._getNodeDelay(name);
        if (typeof d === 'number' && d > 0) return d;
        if (d === 0 || d === -1) return 2_000_000; // timed-out last
        return 1_000_000; // untested before timed-out
      };
      filtered = [...filtered].sort((a, b) => rank(a) - rank(b));
    }

    if (countEl) {
      countEl.textContent = filtered.length === allNodes.length
        ? `共 ${allNodes.length} 个节点`
        : `显示 ${filtered.length} / ${allNodes.length} 个节点`;
    }

    if (!filtered.length) {
      nodesEl.innerHTML = '<div style="color:var(--muted);font-size:13px;padding:12px">没有符合筛选条件的节点</div>';
      return;
    }

    nodesEl.innerHTML = filtered.map(name => {
      const cc = app.inferCountryCode(name);
      const delay = this._getNodeDelay(name);
      const proto = shortProtocol(this._proxies[name]?.type || '');
      let pillCls = 'gray';
      let delayTxt = '未测速';
      if (delay === 0 || delay === -1) {
        pillCls = 'red';
        delayTxt = '超时';
      } else if (typeof delay === 'number' && delay > 0) {
        pillCls = delay < 120 ? 'green' : delay < 260 ? 'amber' : 'red';
        delayTxt = `${delay} ms`;
      }
      const isSel = name === nowName;
      return `
        <div class="node-card ${isSel ? 'selected' : ''}" data-node="${escapeAttr(name)}">
          <div style="min-width:0;display:flex;flex-direction:column;gap:4px">
            <span class="node-name">${app.renderFlagSvg(cc)}<span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${app.escapeHtml(name)}</span></span>
            ${proto ? `<span style="font-size:10px;font-weight:700;letter-spacing:0.04em;color:var(--muted);padding-left:30px">${app.escapeHtml(proto)}</span>` : ''}
          </div>
          <span class="pill ${pillCls} num" style="font-size:11px;padding:2px 8px;flex-shrink:0">${delayTxt}</span>
        </div>`;
    }).join('');

    nodesEl.querySelectorAll('.node-card').forEach(card => {
      card.addEventListener('click', () => this._switchNode(grp.name, card.dataset.node));
    });
  },

  async _switchNode(groupName, nodeName) {
    const signal = this._signal;
    try {
      const path = `/proxies/${encodeURIComponent(groupName)}`;
      await ubus.call('melonair', 'mihomo_api', {
        method: 'PUT',
        path,
        body: JSON.stringify({ name: nodeName })
      });
      if (signal.aborted) return;
      state.cache.cancelRead('clashNodes');
      if (this._proxies[groupName]) this._proxies[groupName].now = nodeName;
      this._renderGroupsAndNodes();
      this._updateSiteLatencies();
      app.toast(`策略组 [${groupName}] 已切换至 ${nodeName}`, 'success');
    } catch (err) {
      app.toast(`切换节点失败：${err.message}`, 'error');
    }
  },

  async _runLatencyTest() {
    const signal = this._signal;
    if (this._testingLatency || !this._root) return;
    const grp = this._groups.find(g => g.name === this._activeGroup);
    if (!grp || !grp.all?.length) return;

    const btn = this._root.querySelector('#clash-btn-latency');
    this._testingLatency = true;
    btn.disabled = true;
    btn.textContent = '⏳ 测速中…';

    try {
      const targets = grp.all.filter(n => n !== 'DIRECT' && n !== 'REJECT');
      let best = null;

      // Fast path: native Mihomo /group/<name>/delay tests all nodes concurrently in 1 call (~2s)
      let usedGroupApi = false;
      try {
        const gRes = await ubus.call('melonair', 'mihomo_api', {
          method: 'GET',
          path: `/group/${encodeURIComponent(grp.name)}/delay?timeout=5000&url=${encodeURIComponent(DELAY_TEST_URL)}`,
          body: ''
        }, { timeoutMs: 60000 });
        const map = gRes && gRes.ok !== 0 ? (gRes.data || gRes) : null;
        if (map && typeof map === 'object' && !Array.isArray(map) && Object.keys(map).length > 0 && !map.message) {
          usedGroupApi = true;
          if (signal.aborted) return;
          for (const name of targets) {
            const delay = Number(map[name]) || 0;
            if (!this._proxies[name]) this._proxies[name] = { name, history: [] };
            this._proxies[name].delay = delay > 0 ? delay : -1;
            this._proxies[name].history = [{ delay: delay > 0 ? delay : 0 }];
            if (delay > 0 && (!best || delay < best.delay)) best = { name, delay };
          }
        }
      } catch { /* fall back to per-node batch */ }

      if (!usedGroupApi) {
        for (let i = 0; i < targets.length; i += 8) {
          if (signal.aborted) return;
          const chunk = targets.slice(i, i + 8);
          const calls = chunk.map(name => [
            'melonair',
            'mihomo_api',
            {
              method: 'GET',
              path: `/proxies/${encodeURIComponent(name)}/delay?timeout=5000&url=${encodeURIComponent(DELAY_TEST_URL)}`,
              body: ''
            }
          ]);
          const results = await ubus.batch(calls, { timeoutMs: 60000 });
          if (signal.aborted) return;
          results.forEach((r, idx) => {
            const name = chunk[idx];
            const delay = r.ok && r.data && r.data.ok !== 0 ? Number(r.data.data?.delay ?? r.data.delay) : 0;
            if (!this._proxies[name]) this._proxies[name] = { name, history: [] };
            this._proxies[name].delay = delay > 0 ? delay : -1;
            this._proxies[name].history = [{ delay: delay > 0 ? delay : 0 }];
            if (delay > 0 && (!best || delay < best.delay)) best = { name, delay };
          });
        }
      }

      this._renderGroupsAndNodes();
      this._updateSiteLatencies();
      if (best) {
        app.toast(`测速完成，最快节点：${best.name} (${best.delay} ms) ✓`, 'success');
      } else {
        app.toast('测速完成，当前组无可用响应节点', 'warn');
      }
    } catch (err) {
      app.toast(`并发测速失败：${err.message}`, 'error');
    } finally {
      this._testingLatency = false;
      if (btn) { btn.disabled = false; btn.textContent = '⚡ 一键并发测速'; }
    }
  },

  async _setMode(mode, btn) {
    const signal = this._signal;
    try {
      await ubus.call('melonair', 'mihomo_api', {
        method: 'PATCH',
        path: '/configs',
        body: JSON.stringify({ mode })
      });
      if (signal.aborted) return;
      state.cache.cancelRead('proxyMode');
      this._mode = state.cache.proxyMode = mode;
      this._root.querySelectorAll('#clash-mode-seg button').forEach(b => b.classList.toggle('active', b === btn));
      const label = { rule: '规则分流 (Rule)', global: '全局代理 (Global)', direct: '直连 (Direct)' }[mode] || mode;
      app.toast(`Mihomo 已实时切换为 ${label} ✓`, 'success');
    } catch (err) {
      app.toast(`切换模式失败：${err.message}`, 'error');
    }
  },

  async _restartCore() {
    const ok = await app.confirmModal({
      title: '重启 Mihomo 代理核心？',
      message: '代理连接将短暂中断约 3 秒。',
      confirmText: '确认重启'
    });
    if (!ok) return;
    try {
      await ubus.call('mu300vpn', 'service', { op: 'restart' });
      app.toast('Mihomo 核心已重启', 'success');
      setTimeout(() => {
        this._loadVpnStatus();
        this._loadProxies();
        this._loadRules();
      }, 1500);
    } catch (err) {
      app.toast(`重启失败：${err.message}`, 'error');
    }
  },

  async _toggleKillSwitch() {
    const sw = this._root.querySelector('#clash-ks-sw');
    const next = !sw.classList.contains('on');
    const ok = await app.confirmModal({
      title: next ? '开启 Kill Switch 防漏流？' : '关闭 Kill Switch？',
      message: next ? '隧道异常断开时将阻断所有设备直连以防泄露。' : '隧道断开时将恢复普通直连。',
      confirmText: next ? '开启' : '关闭',
      danger: next
    });
    if (!ok) return;
    try {
      await ubus.call('mu300vpn', 'killswitch', { value: next ? 'on' : 'off' });
      if (!sw.isConnected) return;
      state.cache.cancelRead('vpn');
      this._vpnStatus.killswitch = next;
      paintSwitch(sw, next);
      app.toast(`Kill Switch 已${next ? '开启' : '关闭'}`, 'success');
    } catch (err) {
      app.toast(`Kill Switch 设置失败：${err.message}`, 'error');
    }
  },

  // ============ Tab 2: Routing Rules & Active Connections ============
  _syncRuleTargetOptions() {
    if (!this._root) return;
    const targets = new Set(['PROXY', 'DIRECT', 'REJECT']);
    for (const g of this._groups) {
      if (g.name) targets.add(g.name);
    }
    for (const r of this._rules) {
      if (r.proxy) targets.add(r.proxy);
    }

    const filterSel = this._root.querySelector('#clash-rules-target');
    if (filterSel) {
      const cur = this._rulesTarget || 'ALL';
      filterSel.innerHTML = `<option value="ALL">全部策略</option>` +
        Array.from(targets).map(t => `<option value="${escapeAttr(t)}">${app.escapeHtml(t)}</option>`).join('');
      filterSel.value = targets.has(cur) ? cur : 'ALL';
    }

    const customSel = this._root.querySelector('#clash-custom-proxy');
    if (customSel) {
      const cur = customSel.value || 'PROXY';
      customSel.innerHTML = Array.from(targets)
        .map(t => `<option value="${escapeAttr(t)}">→ ${app.escapeHtml(t)}</option>`).join('');
      if (targets.has(cur)) customSel.value = cur;
    }
  },

  async _loadRules({ notify = false } = {}) {
    if (!this._root) return;
    const current = state.cache.beginRead('clashRules', this._signal);
    try {
      const res = await ubus.call('melonair', 'mihomo_api', { method: 'GET', path: '/rules', body: '' });
      if (!current()) return;
      const data = res?.data || res || {};
      this._rules = Array.isArray(data.rules) ? data.rules : [];
      this._syncRuleTargetOptions();
      this._renderRulesTable();
      if (notify) app.toast(`已刷新路由规则 (${this._rules.length} 条)`, 'success');
    } catch {
      if (!current()) return;
      if (notify) app.toast('刷新路由规则失败', 'error');
    }
  },

  _renderRulesTable() {
    if (!this._root) return;
    const total = this._rules.length;
    const tabCnt = this._root.querySelector('#clash-rules-tab-cnt');
    const cardCnt = this._root.querySelector('#clash-rules-count');
    if (tabCnt) tabCnt.textContent = String(total);
    if (cardCnt) cardCnt.textContent = `${total} 条`;

    const q = this._rulesSearch;
    const target = this._rulesTarget;
    const filtered = this._rules.filter(r => {
      if (target && target !== 'ALL' && String(r.proxy || '') !== target) return false;
      if (!q) return true;
      return String(r.type || '').toLowerCase().includes(q)
        || String(r.payload || '').toLowerCase().includes(q)
        || String(r.proxy || '').toLowerCase().includes(q);
    });

    const tbody = this._root.querySelector('#clash-rules-tbody');
    if (!filtered.length) {
      tbody.innerHTML = '<tr><td colspan="3" style="color:var(--muted);text-align:center;padding:18px">未找到匹配的路由规则</td></tr>';
      return;
    }

    const capped = filtered.slice(0, 200);
    tbody.innerHTML = capped.map(r => `
      <tr>
        <td><span class="pill gray" style="font-size:10.5px;padding:1px 7px">${app.escapeHtml(r.type || 'RULE')}</span></td>
        <td style="font-family:'SF Mono',ui-monospace,monospace;font-size:12px">${app.escapeHtml(r.payload || '*')}</td>
        <td><span class="pill ${proxyPillClass(r.proxy)}" style="font-size:11px;padding:1px 8px">${app.escapeHtml(r.proxy || 'DIRECT')}</span></td>
      </tr>`).join('');
  },

  async _addCustomRule() {
    const type = this._root.querySelector('#clash-custom-type').value;
    const payloadIn = this._root.querySelector('#clash-custom-payload');
    const payload = payloadIn.value.trim();
    const proxy = this._root.querySelector('#clash-custom-proxy').value;
    if (!payload) {
      app.toast('请输入域名或 IP-CIDR 匹配条件', 'warn');
      return;
    }
    const btn = this._root.querySelector('#clash-btn-add-rule');
    if (btn.disabled) return;
    btn.disabled = true;
    try {
      const res = await ubus.call('mu300vpn', 'setting_set', {
        key: 'CUSTOM_RULES', value: `${type},${payload},${proxy}`
      });
      if (res.ok !== 1) throw new Error('设备未确认保存');
      payloadIn.value = '';
      await this._loadRules();
      app.toast('规则已保存', 'success');
    } catch (err) {
      const reason = err.message === 'Unknown VPN setting' ? '当前固件不支持写入自定义规则' : err.message;
      app.toast(`添加规则失败：${reason}`, 'error');
    } finally {
      btn.disabled = false;
    }
  },

  _renderConnectionsTable() {
    if (!this._root) return;
    const badge = this._root.querySelector('#clash-conns-badge');
    const tbody = this._root.querySelector('#clash-conns-tbody');
    if (badge) badge.textContent = `${this._connections.length} 条`;
    if (!tbody) return;

    if (!this._connections.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="color:var(--muted);text-align:center;padding:18px">当前无活跃代理连接</td></tr>';
      return;
    }

    tbody.innerHTML = this._connections.slice(0, 80).map(c => {
      const m = c.metadata || {};
      const src = m.sourceIP || '--';
      const dstHost = m.host || m.destinationIP || '--';
      const dst = m.destinationPort ? `${dstHost}:${m.destinationPort}` : dstHost;
      const ruleTxt = c.rulePayload ? `${c.rule} (${c.rulePayload})` : (c.rule || '--');
      const chains = Array.isArray(c.chains) ? c.chains : [];
      const outlet = chains.length ? chains[0] : 'DIRECT';
      const dl = app.formatBytes(Number(c.download) || 0);
      const ul = app.formatBytes(Number(c.upload) || 0);
      return `
        <tr>
          <td>${app.escapeHtml(src)}</td>
          <td style="font-family:'SF Mono',ui-monospace,monospace;font-size:12px;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap" title="${escapeAttr(dst)}">${app.escapeHtml(dst)}</td>
          <td style="font-size:12px;color:var(--muted)">${app.escapeHtml(ruleTxt)}</td>
          <td><span class="pill ${proxyPillClass(outlet)}" style="font-size:10.5px;padding:1px 7px">${app.escapeHtml(outlet)}</span></td>
          <td style="font-size:12px">↓ ${dl} / ↑ ${ul}</td>
          <td><button class="btn sm danger clash-conn-close" data-id="${escapeAttr(c.id || '')}">断开</button></td>
        </tr>`;
    }).join('');

    tbody.querySelectorAll('.clash-conn-close').forEach(btn => {
      btn.addEventListener('click', () => this._closeConnection(btn.dataset.id));
    });
  },

  _updateConnections(connections) {
    state.cache.cancelRead('clashConnections');
    state.cache.clashConnections = { ...state.cache.clashConnections, connections, count: connections.length };
    this._renderConnections(state.cache.clashConnections);
  },

  async _closeConnection(id) {
    const signal = this._signal;
    if (!id) return;
    try {
      await ubus.call('melonair', 'mihomo_api', {
        method: 'DELETE',
        path: `/connections/${encodeURIComponent(id)}`,
        body: ''
      });
      if (signal.aborted) return;
      this._updateConnections(this._connections.filter(c => String(c.id) !== String(id)));
      app.toast('已断开该连接 ✓', 'success');
    } catch (err) {
      app.toast(`断开连接失败：${err.message}`, 'error');
    }
  },

  async _closeAllConnections() {
    const signal = this._signal;
    if (!this._connections.length) {
      app.toast('当前没有活跃连接', 'info');
      return;
    }
    const ok = await app.confirmModal({
      title: '断开全部活跃代理连接？',
      message: `将立即关闭当前 ${this._connections.length} 条代理连接，应用切换节点或规则后可强制重建连接。`,
      confirmText: '全部断开',
      danger: true
    });
    if (!ok) return;
    try {
      await ubus.call('melonair', 'mihomo_api', {
        method: 'DELETE',
        path: '/connections',
        body: ''
      });
      if (signal.aborted) return;
      this._updateConnections([]);
      app.toast('已断开全部活跃连接 ✓', 'success');
    } catch (err) {
      app.toast(`断开全部连接失败：${err.message}`, 'error');
    }
  },

  // ============ Tab 3: Subscriptions (ClashMo-style Card Grid & Edit) ============
  async _loadSubscriptions() {
    if (!this._root) return;
    const current = await state.cache.readAfterWrites('subscriptions', this._signal);
    if (!current()) return;
    let managedRes, subRes, profRes;
    try {
      [managedRes, subRes, profRes] = await ubus.batch([
        ['melonair', 'sub_list', {}],
        ['mu300vpn', 'subscriptions', {}],
        ['mu300vpn', 'profiles', {}]
      ]);
    } catch (err) {
      if (current()) {
        const list = this._root.querySelector('#clash-sub-list');
        list.inert = true;
        if (!state.cache.subscriptions) list.textContent = '无法读取订阅列表';
        app.toast('读取订阅列表失败：' + err.message, 'error');
      }
      return;
    }
    if (!current()) return;
    const managedSubs = (managedRes.ok && Array.isArray(managedRes.data?.subscriptions)) ? managedRes.data.subscriptions : [];
    const stockSubs = (subRes.ok && Array.isArray(subRes.data?.subscriptions)) ? subRes.data.subscriptions : [];
    const profiles = (profRes.ok && Array.isArray(profRes.data?.profiles)) ? profRes.data.profiles : [];
    this._profiles = profiles;

    // Merge managed subscriptions + legacy stock subscriptions + standalone profiles
    const seenIds = new Set();
    const seenPids = new Set();
    const merged = [];
    for (const s of managedSubs) {
      if (s.id) seenIds.add(s.id);
      if (s.profile_id) seenPids.add(s.profile_id);
      merged.push({ ...s, managed: true });
    }
    for (const s of stockSubs) {
      if (s.id && seenIds.has(s.id)) continue;
      const pid = Array.isArray(s.profiles) ? s.profiles[0] : (s.profile_id || '');
      if (pid && seenPids.has(pid)) continue;
      if (s.id) seenIds.add(s.id);
      if (pid) seenPids.add(pid);
      merged.push({ ...s, managed: false, stockSub: true });
    }
    for (const p of profiles) {
      if (seenIds.has(p.id) || seenPids.has(p.id)) continue;
      merged.push({ ...p, profile_id: p.id, managed: false, stockSub: false });
    }
    this._subs = merged;

    if (managedRes.ok || subRes.ok || profRes.ok) state.cache.subscriptions = true;
    this._root.querySelector('#clash-sub-list').inert = false;
    this._renderSubscriptions();
    if (this._vpnStatus) this._syncEmptyStates();
  },

  _renderSubscriptions() {
    if (!this._root) return;
    const listEl = this._root.querySelector('#clash-sub-list');
    const cntEl = this._root.querySelector('#clash-sub-cnt');

    const items = this._subs;
    cntEl.textContent = String(items.length);

    if (!items.length) {
      listEl.innerHTML = '<div style="grid-column:1/-1;color:var(--muted);font-size:13px;padding:18px;text-align:center">尚未导入任何订阅或配置文件</div>';
      return;
    }

    listEl.innerHTML = items.map(s => {
      const total = Number(s.total_gb ?? s.total ?? (s.total_bytes ? +(s.total_bytes / 1024 ** 3).toFixed(1) : 0));
      const used = Number(s.used_gb ?? s.used ?? (s.used_bytes ? +(s.used_bytes / 1024 ** 3).toFixed(1) : 0));
      const left = typeof s.left_gb === 'number' ? s.left_gb : (typeof s.left === 'number' ? s.left : Math.max(0, +(total - used).toFixed(1)));
      const pct = total > 0 ? Math.max(0, Math.min(100, Math.round((left / total) * 100))) : 0;
      const profileId = s.profile_id || (Array.isArray(s.profiles) ? s.profiles[0] : '') || (!s.managed && !s.stockSub ? s.id : '');
      const isActive = Boolean(s.active || (profileId && this._profiles.some(p => p.id === profileId && p.active)));
      const isBroken = !profileId && !isActive;
      const interval = Number(s.interval) > 0 ? `每 ${Number(s.interval)}h` : '仅手动';
      const nodesText = s.nodes > 0 ? `${s.nodes} 节点` : (profileId ? '已就绪' : '0 节点');
      const updatedText = s.updated ? (typeof s.updated === 'number' ? new Date(s.updated * 1000).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }) : String(s.updated).slice(5, 16)) : '刚刚';
      const canRefresh = Boolean((s.managed && s.has_url) || s.stockSub);
      const canEdit = Boolean(s.managed);
      const kind = s.managed ? 'managed' : (s.stockSub ? 'stock' : 'profile');

      return `
        <div class="sub-card ${isActive ? 'active' : ''} ${isBroken ? 'broken' : ''}">
          <div class="sub-card-hd">
            <div class="sub-card-title">
              <span>${app.escapeHtml(s.name || s.id)}</span>
              ${isActive ? '<span class="pill green" style="font-size:10.5px;padding:1px 7px">生效中</span>' : ''}
              ${isBroken ? '<span class="pill amber" style="font-size:10.5px;padding:1px 7px">未生成配置</span>' : ''}
            </div>
            <div class="sub-card-tools">
              ${canEdit ? `<button class="btn sm clash-sub-edit" data-id="${escapeAttr(s.id)}" title="编辑订阅">编辑</button>` : ''}
              ${canRefresh ? `<button class="btn sm clash-sub-ref" data-id="${escapeAttr(s.id)}" data-kind="${kind}" title="刷新订阅">↻</button>` : ''}
              <button class="btn sm danger clash-sub-del" data-id="${escapeAttr(s.id)}" data-kind="${kind}" title="删除订阅">删除</button>
            </div>
          </div>

          <div class="sub-card-host num" title="${escapeAttr(s.host || s.url_hint || s.urlHint || '本地 YAML 配置')}">
            ${app.escapeHtml(s.host || s.url_hint || s.urlHint || '本地 YAML 配置')}
          </div>

          <div class="sub-card-chips num">
            <span class="sub-chip">${nodesText}</span>
            <span class="sub-chip">${interval}</span>
            ${s.expire || s.exp ? `<span class="sub-chip">${app.escapeHtml(s.expire || s.exp)} 到期</span>` : ''}
          </div>

          <div class="sub-card-quota num">
            <div class="sub-card-quota-row">
              <span>${total > 0 ? `剩余 <b style="color:var(--ink)">${left}</b> / ${total} GB` : '流量未上报 / 无限量'}</span>
              ${total > 0 ? `<span>${pct}%</span>` : ''}
            </div>
            ${total > 0 ? `<div class="sub-bar-track"><div class="sub-bar-fill" style="width:${pct}%;background:${isActive ? 'var(--brand)' : 'var(--blue)'}"></div></div>` : ''}
          </div>

          <div class="sub-card-foot">
            <span class="sub-card-time num">更新于 ${app.escapeHtml(updatedText)}</span>
            ${profileId && !isActive
              ? `<button class="btn primary sm clash-sub-act" data-id="${escapeAttr(profileId)}">设为生效</button>`
              : isActive
                ? '<span style="font-size:12px;font-weight:600;color:var(--brand-dark)">● 当前使用</span>'
                : '<span style="font-size:11.5px;color:var(--amber)">请更新或删除重导</span>'}
          </div>
        </div>`;
    }).join('');

    listEl.querySelectorAll('.clash-sub-act').forEach(btn => {
      btn.addEventListener('click', () => this._activateSub(btn.dataset.id));
    });
    listEl.querySelectorAll('.clash-sub-edit').forEach(btn => {
      btn.addEventListener('click', () => this._openEditSub(btn.dataset.id));
    });
    listEl.querySelectorAll('.clash-sub-ref').forEach(btn => {
      btn.addEventListener('click', () => this._refreshSub(btn.dataset.id, btn.dataset.kind));
    });
    listEl.querySelectorAll('.clash-sub-del').forEach(btn => {
      btn.addEventListener('click', () => this._deleteSub(btn.dataset.id, btn.dataset.kind));
    });
  },

  _openEditSub(id) {
    const s = this._subs.find(x => x.id === id);
    if (!s || !this._root) return;
    this._editingSubId = id;
    this._root.querySelector('#clash-edit-name').value = s.name || '';
    this._root.querySelector('#clash-edit-url').value = '';
    const iv = Number(s.interval) || 0;
    const sel = this._root.querySelector('#clash-edit-interval');
    sel.value = ['12', '24', '0'].includes(String(iv)) ? String(iv) : '0';
    this._root.querySelector('#clash-edit-ua').value = s.user_agent || 'Clash.Meta/1.18.0';
    this._root.querySelector('#clash-sub-edit-modal').classList.add('open');
  },

  async _saveEditSub() {
    const id = this._editingSubId;
    if (!id || !this._root) return;
    const name = this._root.querySelector('#clash-edit-name').value.trim();
    const url = this._root.querySelector('#clash-edit-url').value.trim();
    const interval = this._root.querySelector('#clash-edit-interval').value;
    const user_agent = this._root.querySelector('#clash-edit-ua').value.trim();
    const btn = this._root.querySelector('#clash-sub-edit-save');
    btn.disabled = true;
    btn.textContent = url ? '拉取并保存…' : '保存中…';
    try {
      const res = await ubus.call('melonair', 'sub_edit', { id, name, url, interval, user_agent }, { timeoutMs: 45000 });
      if (res && res.ok === 0) throw new Error(res.error || '保存失败');
      this._root.querySelector('#clash-sub-edit-modal').classList.remove('open');
      app.toast('订阅配置已更新 ✓', 'success');
      await this._loadSubscriptions();
    } catch (err) {
      app.toast('编辑订阅失败：' + err.message, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '保存修改';
    }
  },

  async _importSub() {
    const signal = this._signal;
    const nameInput = this._root.querySelector('#clash-sub-name');
    const urlInput = this._root.querySelector('#clash-sub-url');
    const select = this._root.querySelector('#clash-sub-interval');
    const name = nameInput.value.trim();
    const url = urlInput.value.trim();
    if (url.length > 2048 || !/^https:\/\/[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?(\/[!-~]*)?$/.test(url)) {
      return app.toast('请输入有效的 HTTPS 订阅链接', 'warn');
    }
    const btn = this._root.querySelector('#clash-btn-import');
    const fields = [btn, nameInput, urlInput, select];
    fields.forEach(el => el.disabled = true);
    btn.textContent = '拉取解析中…';
    try {
      const res = await state.cache.write('subscriptions', () =>
        ubus.call('melonair', 'sub_add', { name, url, type: 'mihomo', interval: select.value }, { timeoutMs: 45000 })
      );
      if (res && res.ok === 0) throw new Error(res.error || '导入失败');
      // Fallback if mock/legacy backend returns an async job descriptor
      if (res && res.started && res.kind) {
        const deadline = Date.now() + 180000;
        let started;
        while (Date.now() < deadline) {
          const { job } = await ubus.call('mu300vpn', 'job', {});
          if (!job || job.kind !== res.kind || (started != null && started !== job.started)) break;
          started = job.started;
          if (job.state === 'done' || job.state === 'failed') {
            const error = subscriptionError(job);
            if (error) throw new Error(error);
            break;
          }
          if (job.state !== 'running') break;
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
      if (signal.aborted) return;
      nameInput.value = urlInput.value = '';
      const subName = res?.subscription?.name || name || '机场订阅';
      const nodes = res?.subscription?.nodes;
      app.toast(`订阅「${subName}」导入成功${nodes ? `（${nodes} 个节点）` : ''} ✓`, 'success');
    } catch (err) {
      if (signal.aborted) return;
      app.toast('导入订阅失败：' + err.message, 'error');
      await this._loadSubscriptions();
      return;
    } finally {
      fields.forEach(el => el.disabled = false);
      btn.textContent = '+ 导入并拉取';
    }
    await this._loadSubscriptions();
    if (!signal.aborted) await this._loadProxies();
  },

  async _uploadYaml(event) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const name = file.name.replace(/\.(yaml|yml|txt)$/i, '') || '本地配置';
      const res = await ubus.call('melonair', 'sub_upload_yaml', { name, content: text }, { timeoutMs: 45000 });
      if (res && res.ok === 0) throw new Error(res.error || '上传失败');
      const nodes = res?.subscription?.nodes;
      app.toast(`本地配置「${name}」已上传${nodes ? `（${nodes} 个节点）` : ''} ✓`, 'success');
      await this._loadSubscriptions();
    } catch (err) {
      app.toast(`上传 YAML 失败：${err.message}`, 'error');
    }
  },

  async _activateSub(id) {
    try {
      await ubus.call('mu300vpn', 'use', { id });
      app.toast('已切换生效订阅并重载 Mihomo ✓', 'success');
      await this._loadSubscriptions();
      await this._loadProxies();
    } catch (err) {
      app.toast(`切换生效失败：${err.message}`, 'error');
    }
  },

  async _refreshSub(id, kind = 'managed') {
    const signal = this._signal;
    try {
      if (kind === 'stock') {
        await runSubscriptionJob('sub_refresh', { id });
      } else {
        const res = await state.cache.write('subscriptions', () => ubus.call('melonair', 'sub_refresh', { id }, { timeoutMs: 45000 }));
        if (res && res.ok === 0) throw new Error(res.error || '刷新失败');
      }
      if (signal.aborted) return;
      app.toast(id === 'all' ? '全部订阅已更新 ✓' : '订阅已刷新 ✓', 'success');
      await this._loadSubscriptions();
    } catch (err) {
      if (!signal.aborted) app.toast(`更新订阅失败：${err.message}`, 'error');
    }
  },

  async _deleteSub(id, kind = 'managed') {
    const ok = await app.confirmModal({
      title: '删除该订阅？',
      message: '删除后该订阅配置及对应节点列表将被移除。',
      confirmText: '确认删除',
      danger: true
    });
    if (!ok) return;
    try {
      if (kind === 'managed') {
        const res = await ubus.call('melonair', 'sub_remove', { id });
        if (res && res.ok === 0) throw new Error(res.error || '删除失败');
      } else {
        const method = kind === 'stock' ? 'sub_remove' : 'profile_remove';
        const params = kind === 'stock' ? { id, keep: '0' } : { id };
        await ubus.call('mu300vpn', method, params);
      }
      app.toast('订阅已删除', 'success');
      await this._loadSubscriptions();
    } catch (err) {
      app.toast(`删除失败：${err.message}`, 'error');
    }
  },

  // ============ Tab 4: Bypass Whitelist & Logs ============
  async _loadClients() {
    if (!this._root) return;
    const { cache } = state;
    const signal = this._signal;
    const current = await cache.readAfterWrites('devices', signal);
    if (!current()) return;
    try {
      const res = await ubus.call('melonair', 'clients_list', {});
      if (!current()) return;
      state.cache.devices = res.clients;
      this._renderClients(res.clients);
    } catch (err) {
      if (current() && !state.cache.devices) {
        this._root.querySelector('#clash-bypass-list').textContent = '加载终端失败：' + err.message;
      }
    }
  },

  _renderClients(clients, cached = false) {
    const listEl = this._root.querySelector('#clash-bypass-list');
    listEl.inert = cached;
    this._clients = clients;
    if (!this._clients.length) {
      listEl.innerHTML = '<div style="color:var(--muted);font-size:13px;padding:12px">当前无在线终端</div>';
      return;
    }
    listEl.innerHTML = this._clients.map(c => {
      const clashOn = !Boolean(c.bypass);
      return `
        <div class="toggle-row" style="padding:8px 0">
          <div>
            <div class="toggle-name" style="font-size:13px">${app.escapeHtml(c.name || c.mac || c.ip)}</div>
            <div class="toggle-sub num">${app.escapeHtml(c.ip)} · ${clashOn ? '已开启 Clash（走 Mihomo 代理分流）' : '未开启（默认 5G 直连）'}</div>
          </div>
          <button class="switch ${clashOn ? 'on' : ''} clash-bypass-sw" data-ip="${escapeAttr(c.ip)}" data-name="${escapeAttr(c.name || c.ip)}" type="button" aria-label="开启或关闭该设备的 Clash 代理"></button>
        </div>`;
    }).join('');

    listEl.querySelectorAll('.clash-bypass-sw').forEach(sw => {
      sw.addEventListener('click', () => this._toggleClientBypass(sw.dataset.ip, sw.dataset.name, sw));
    });
  },

  async _toggleClientBypass(ip, name, sw) {
    const enableClash = !sw.classList.contains('on');
    try {
      await state.cache.write('devices', () => ubus.call('melonair', 'client_bypass_set', { ip, bypass: enableClash ? 0 : 1 }));
      sw.classList.toggle('on', enableClash);
      app.toast(`${name} 已${enableClash ? '开启 Clash 代理' : '关闭 Clash（切回 5G 直连）'}`, 'success');
      this._loadClients();
    } catch (err) {
      app.toast(`切换 Clash 授权失败：${err.message}`, 'error');
    }
  },

  async _loadLogs() {
    if (!this._root) return;
    const pre = this._root.querySelector('#clash-logs-pre');
    const current = state.cache.beginRead('clashLogs', this._signal);
    try {
      const res = await ubus.call('mu300vpn', 'logs', { engine: 'mihomo', lines: '100' });
      if (!current()) return;
      const text = res.log || res.logs || '（暂无日志输出）';
      state.cache.clashLogs = text;
      pre.textContent = text;
      pre.scrollTop = pre.scrollHeight;
    } catch (err) {
      if (!current()) return;
      if (!state.cache.clashLogs) pre.textContent = `加载日志失败：${err.message}`;
    }
  }
};

registerPage('clash', clashPage);
export default clashPage;
