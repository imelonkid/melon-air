import { mountProfiles } from '../sim-profiles.js';
import { applyConfig } from '../uci-write.js';
import { trafficSummary } from '../traffic.js';
import { mountSimNumber } from '../sim-number.js';
import { lockMode, lockedBands, supportedBands, bandChanges, submitLocks, checkSimReady } from '../cellular-lock.js';
/**
 * Melon Air — 5G Cellular, Band Lock, Traffic Quota, APN/TTL & Neighbor Cells Page
 * Owns: cellular.js (sub-tabs: lock, quota, neigh)
 */
import { registerPage, app, ubus, state } from '../app.js';

const MODE_OPTIONS = [
  { id: 'auto',   label: '自动' },
  { id: 'sa',  label: '5G SA' },
  { id: 'nsa', label: '5G NSA' },
  { id: '4g',     label: '仅 4G' }
];

function escapeAttr(str) {
  return app.escapeHtml(String(str ?? '')).replace(/"/g, '&quot;');
}

function tip(key) {
  return typeof app.helpTip === 'function' ? app.helpTip(key) : '';
}

const cellularPage = {
  _root: null,
  _poller: null,
  _activeTab: 'lock',
  _status: null,
  _lockState: null,
  _traffic: null,
  _ttl: null,
  _selectedBands: new Set(),

  async mount(container, { subTab, signal }) {
    this._root = container;
    this._signal = signal;
    this._activeTab = ['sim', 'lock', 'quota', 'neigh'].includes(subTab) ? subTab : 'sim';
    this._bandsDirty = false;
    this._renderShell();
    this._simNumber = mountSimNumber(container.querySelector('.quota-summary'), signal,
      state.cache.profiles?.current.masked);
    this._profiles = mountProfiles(container, signal, (...args) => this._loadAll(...args));
    this._bindEvents();
    this._applyTab(this._activeTab);

    if (!state.cache.simPending) this._status ??= state.status;
    this._traffic = state.cache.usage || null;
    this._renderStatusAndCells();
    this._renderLockState();
    container.querySelector('#cell-band-chips').inert = true;
    container.querySelector('#cell-btn-apply-bands').disabled = true;
    if (this._traffic || this._status?.info?.traffic) this._renderQuota();
    this._renderTtl();
    await this._profiles.refresh();
    if (signal.aborted) return;
    this._poller = ubus.poll(() => this._loadStatusOnly(), 8000, { immediate: false });
  },

  resetSession() { this.resetSim(); },

  resetSim() {
    this._bandsDirty = false;
    this._selectedBands.clear();
    this._status = this._lockState = this._traffic = this._ttl = null;
    if (!this._root) return;
    // Clear even hidden fields before the next card's requests start. A
    // partial response must not leave another card's APN, TTL or bands.
    this._simNumber.update(null);
    this._root.querySelector('#cell-neigh-tbody').replaceChildren();
    this._root.querySelector('#cell-sig-pill').textContent = '—';
    this._root.querySelector('#cell-wan-info').textContent = '—';
    this._root.querySelector('#cell-lock-hint').textContent = '—';
    this._root.querySelector('#cell-ttl-pill').textContent = '—';
    this._root.querySelectorAll('#cell-mode-seg button, #cell-ttl-seg button').forEach(b => b.classList.remove('active'));
    this._root.querySelector('#cell-band-chips').replaceChildren();
    this._root.querySelector('#cell-btn-apply-bands').disabled = true;
    this._root.querySelector('#cell-btn-save-quota').disabled = true;
    this._root.querySelector('#cell-btn-clear-quota').disabled = true;
    this._root.querySelectorAll('[data-tabpane="cellular:quota"] input').forEach(input => {
      delete input.dataset.loaded;
      if (input.type !== 'checkbox') input.value = input.defaultValue = '';
      input.checked = input.defaultChecked = false;
    });
    this._renderQuota();
  },

  unmount() {
    this._profiles = this._simNumber = null;
    if (this._poller) {
      this._poller.stop();
      this._poller = null;
    }
    this._root = null;
  },

  onSubTab(subTab) {
    if (!this._root) return;
    const next = ['sim', 'lock', 'quota', 'neigh'].includes(subTab) ? subTab : 'sim';
    this._applyTab(next);
    this._profiles.refresh(true);
  },

  _renderShell() {
    this._root.innerHTML = `
      <div class="page-tabs">
        <div class="tab-strip" data-tabgroup="cellular">
          <button class="tab-btn" data-tab="sim">SIM 卡管理</button>
          <button class="tab-btn" data-tab="quota">套餐与流量</button>
          <button class="tab-btn" data-tab="lock">网络与频段</button>
          <button class="tab-btn" data-tab="neigh">邻区基站扫描</button>
        </div>
        <span class="pill green num" id="cell-sig-pill" style="margin-bottom:6px">信号获取中…</span>
      </div>

      <div id="sim-notice" class="card-sub" role="status" hidden></div>
      <div class="tab-pane" data-tabpane="cellular:sim"><div id="sim-profiles">读取 SIM 卡档案…</div></div>
      <!-- Tab 1: RAT Mode & Band Lock -->
      <div class="tab-pane active" data-tabpane="cellular:lock">
        <div class="card">
          <div class="card-hd">
            <span class="card-title">网络偏好制式与频段锁定</span>
            <span class="card-sub num" id="cell-lock-hint">读取锁频状态…</span>
          </div>
          <div style="margin-bottom:16px">
            <label class="field-lbl">网络制式 ${tip('cellular_rat')}</label>
            <div class="seg" id="cell-mode-seg">
              ${MODE_OPTIONS.map(m => `<button data-mode="${m.id}">${m.label}</button>`).join('')}
            </div>
          </div>
          <label class="field-lbl">NR 5G / LTE 频段锁定矩阵（点击多选） ${tip('cellular_bands')}</label>
          <div class="chip-row" id="cell-band-chips" inert>
            正在读取基带能力…
          </div>
          <div style="display:flex;gap:10px;margin-top:16px;flex-wrap:wrap">
            <button class="btn primary" id="cell-btn-apply-bands" disabled>应用频段锁定</button>
            <button class="btn" id="cell-btn-reset-bands">恢复自动全频段</button>
            <button class="btn sm" id="cell-btn-refresh-lock" style="margin-left:auto">↻ 刷新锁频状态</button>
          </div>
        </div>
      </div>

      <!-- Tab 2: Traffic Quota & APN / TTL -->
      <div class="tab-pane" data-tabpane="cellular:quota">
        <div class="grid-2">
          <div class="card">
            <div class="card-hd">
              <span class="card-title">月度流量配额与周期设置</span>
              <span class="pill green num" id="cell-quota-pct">--%</span>
            </div>
            <div class="quota-summary" style="margin-bottom:14px">
              <div style="display:flex;justify-content:space-between;font-size:12.5px;margin-bottom:6px" class="num">
                <span id="cell-quota-used-lbl">已用 -- / --</span>
                <span style="color:var(--muted)" id="cell-quota-rem-lbl">剩余 --</span>
              </div>
              <div class="sub-bar-track" style="height:7px">
                <div class="sub-bar-fill" id="cell-quota-bar" style="width:0%"></div>
              </div>
            </div>
            <div class="grid-3" style="margin-bottom:14px">
              <div>
                <label class="field-lbl">月度配额 (GiB)</label>
                <input class="input num" id="cell-cap-in" type="number" min="0" max="10000" step="any" placeholder="0 表示不限量" />
              </div>
              <div>
                <label class="field-lbl">每月重置日 (1-31)</label>
                <input class="input num" id="cell-day-in" type="number" min="1" max="31" step="1" placeholder="1" />
              </div>
              <div>
                <label class="field-lbl">告警阈值 (%)</label>
                <input class="input num" id="cell-warn-in" type="number" min="1" max="100" step="1" placeholder="90" />
              </div>
            </div>
            <label class="field-lbl"><input type="checkbox" id="cell-cut-in" disabled> 超额自动断开蜂窝数据</label>
            <div class="account-actions">
              <button class="btn primary" id="cell-btn-save-quota" disabled>保存流量配额</button>
              <button class="btn" id="cell-btn-clear-quota">清零本月统计</button>
            </div>
          </div>

          <div class="card">
            <div class="card-hd">
              <span class="card-title">APN 与 TTL</span>
              <span class="pill gray num" id="cell-ttl-pill">TTL --</span>
            </div>
            <div style="margin-bottom:14px">
              <label class="field-lbl">当前蜂窝 APN ${tip('cellular_apn')}</label>
              <div style="display:flex;gap:8px">
                <input class="input num" id="cell-apn-in" placeholder="留空自动，或输入 APN" />
                <button class="btn" id="cell-btn-save-apn">应用 APN</button>
              </div>
              <div class="card-sub num" id="cell-wan-info" style="margin-top:6px">WAN IP: --</div>
            </div>
            <div class="toggle-row" style="padding:10px 0">
              <div>
                <div class="toggle-name">出站 TTL 固定伪装 ${tip('cellular_ttl')}</div>
                <div class="toggle-sub">固定出站数据包 TTL，防止运营商识别热点共享限速</div>
              </div>
              <div class="seg" id="cell-ttl-seg" style="flex-shrink:0">
                <button data-ttl="off" style="white-space:nowrap">关闭</button>
                <button data-ttl="64" style="white-space:nowrap">TTL 64</button>
                <button data-ttl="128" style="white-space:nowrap">TTL 128</button>
              </div>
            </div>
          </div>
        </div>
      </div>

      <!-- Tab 3: Neighbor Cell Scan -->
      <div class="tab-pane" data-tabpane="cellular:neigh">
        <div class="card">
          <div class="card-hd">
            <span class="card-title">当前主服务与周边邻区基站 ${tip('cellular_cell')}</span>
            <button class="btn sm" id="cell-btn-rescan">↻ 重新扫描</button>
          </div>
          <table class="clean-tbl num">
            <thead>
              <tr>
                <th>制式 / 频段</th>
                <th>PCI</th>
                <th>频点 ARFCN</th>
                <th>RSRP</th>
                <th>SINR</th>
                <th>操作</th>
              </tr>
            </thead>
            <tbody id="cell-neigh-tbody">
              <tr><td colspan="6" style="color:var(--muted);text-align:center;padding:18px">正在读取基站信息…</td></tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  _bindEvents() {
    const r = this._root;
    r.querySelectorAll('[data-tabgroup="cellular"] .tab-btn').forEach(btn => {
      btn.addEventListener('click', () => app.navigate('cellular', btn.dataset.tab));
    });

    r.querySelectorAll('#cell-mode-seg button').forEach(btn => {
      btn.addEventListener('click', () => this._submitLock([{ kind: 'mode', val: btn.dataset.mode }]));
    });

    r.querySelector('#cell-band-chips').onclick = event => {
      const chip = event.target.closest('[data-band]');
      if (!chip) return;
      this._bandsDirty = true;
      const id = chip.dataset.band;
      if (chip.classList.toggle('active')) this._selectedBands.add(id);
      else this._selectedBands.delete(id);
    };

    r.querySelector('#cell-btn-apply-bands').addEventListener('click', () => this._applyBands());
    r.querySelector('#cell-btn-reset-bands').addEventListener('click', () => this._resetBands());
    r.querySelector('#cell-btn-refresh-lock').addEventListener('click', () => this._loadLockState(true));

    r.querySelector('#cell-btn-save-quota').addEventListener('click', () => this._saveQuota());
    r.querySelector('#cell-btn-clear-quota').addEventListener('click', () => this._clearQuota());
    r.querySelector('#cell-btn-save-apn').addEventListener('click', () => this._saveApn());

    r.querySelectorAll('#cell-ttl-seg button').forEach(btn => {
      btn.addEventListener('click', () => this._setTtl(btn.dataset.ttl, btn));
    });

    r.querySelector('#cell-btn-rescan').addEventListener('click', () => this._rescanCells());
  },

  _applyTab(tab) {
    if (tab !== 'sim') this._profiles.leave();
    if (tab !== 'quota') this._simNumber.mask();
    this._activeTab = tab;
    if (!this._root) return;
    this._root.querySelectorAll('[data-tabgroup="cellular"] .tab-btn').forEach(b => {
      b.classList.toggle('active', b.dataset.tab === tab);
    });
    this._root.querySelectorAll('[data-tabpane^="cellular:"]').forEach(p => {
      p.classList.toggle('active', p.dataset.tabpane === `cellular:${tab}`);
    });
  },

  async _loadAll(card, reload, current) {
    const statusCurrent = state.cache.beginRead('cellStatus', this._signal);
    const lockCurrent = state.cache.beginRead('locks', this._signal);
    const [stRes, lkRes, trRes, ttlRes] = await ubus.batch([
      ['mu300dash', 'status', {}],
      ['mu300dash', 'lock_get', { fresh: '0' }],
      ['mu300dash', 'traffic_get', {}],
      ['mu300dash', 'ttl_get', {}]
    ]);

    if (!current()) return;
    const root = this._root;
    const apnReady = Boolean(stRes.ok && stRes.data.info?.wan);
    root.querySelector('#cell-btn-save-apn').disabled = !apnReady;
    root.querySelector('#cell-apn-in').disabled = !apnReady;
    root.querySelector('#cell-ttl-seg').inert = !ttlRes.ok || ttlRes.data.enabled == null;
    root.querySelector('#cell-btn-save-quota').disabled = !trRes.ok;
    root.querySelector('#cell-btn-clear-quota').disabled = !trRes.ok;
    if (reload) delete root.querySelector('#cell-apn-in').dataset.loaded;
    if (stRes.ok && statusCurrent()) {
      this._status = stRes.data;
      this._renderStatusAndCells();
    }
    if (lockCurrent() && lkRes.ok && !lkRes.data.error) {
      this._lockState = lkRes.data;
      this._renderLockState();
    } else if (lockCurrent()) {
      root.querySelector('#cell-mode-seg').inert = true;
      root.querySelector('#cell-band-chips').inert = true;
      root.querySelector('#cell-btn-reset-bands').disabled = true;
      root.querySelector('#cell-btn-apply-bands').disabled = true;
      this._root.querySelector('#cell-lock-hint').textContent = lkRes.data?.error || lkRes.error.message;
    }
    if (trRes.ok) this._traffic = trRes.data;
    this._renderQuota();
    this._simNumber.update({ msisdn: card?.phone });
    if (ttlRes.ok) {
      this._ttl = ttlRes.data;
      this._renderTtl();
    }
    return this._traffic;
  },

  async _loadStatusOnly() {
    if (this._profiles?.pending) return this._profiles.refresh();
    if (!this._root || state.cache.pendingWrite('profiles')) return;
    const current = state.cache.beginRead('cellStatus', this._signal);
    try {
      const status = await ubus.call('mu300dash', 'status', {});
      if (!current()) return;
      this._status = status;
      this._renderStatusAndCells();
    } catch {
      // silent poll error
    }
  },

  async _loadLockState(fresh = false) {
    const current = state.cache.beginRead('locks', this._signal);
    try {
      const locks = await ubus.call('mu300dash', 'lock_get', { fresh: fresh ? '1' : '0' });
      if (!current()) return;
      if (locks.error) throw new Error(locks.error);
      this._bandsDirty = false;
      this._lockState = locks;
      this._renderLockState();
      if (fresh) app.toast('已刷新基带锁频状态', 'success');
    } catch (err) {
      app.toast(`读取锁频状态失败：${err.message}`, 'error');
    }
  },

  _renderStatusAndCells() {
    if (!this._root || !this._status) return;
    if (this._profiles?.enabled != null) {
      this._simNumber.update(this._profiles.enabled ? { msisdn: this._profiles.phone } : this._status.cell);
    }
    const info = this._status.info || {};
    const sigWrap = this._status.sig || this._status.cell || {};
    const sig = sigWrap.sig || {};
    const ratLabel = sigWrap.sig_src === 'nr' ? '5G SA' : sigWrap.sig_src === 'lte' ? '4G LTE' : info.wan?.up ? '蜂窝在线' : '蜂窝制式未知';
    const band = sig.band || '--';
    const rsrp = sig.rsrp !== undefined ? `${sig.rsrp} dBm` : '--';

    const pill = this._root.querySelector('#cell-sig-pill');
    if (pill) {
      pill.textContent = `${ratLabel} · ${band} · ${rsrp}`;
      pill.className = `pill ${sig.rsrp && sig.rsrp > -95 ? 'green' : 'amber'} num`;
    }

    const wan = info.wan || {};
    const apnIn = this._root.querySelector('#cell-apn-in');
    if (apnIn && (!apnIn.dataset.loaded || apnIn.value === apnIn.defaultValue)) {
      apnIn.value = apnIn.defaultValue = wan.apn === '(SIM default)' ? '' : wan.apn || '';
      apnIn.dataset.loaded = '1';
    }
    const wanInfo = this._root.querySelector('#cell-wan-info');
    if (wanInfo) {
      wanInfo.textContent = `IPv4: ${wan.ip4 || '--'} · DNS: ${wan.dns || '--'}`;
    }

    // Neighbor & Serving cells table
    const tbody = this._root.querySelector('#cell-neigh-tbody');
    if (!tbody) return;
    const rows = [];
    if (sig.pci !== undefined || sig.band) {
      rows.push({
        serving: true,
        rat: sigWrap.sig_src?.toUpperCase() || '--',
        band: sig.band || '--',
        pci: sig.pci ?? '--',
        arfcn: sig.earfcn ?? sig.arfcn ?? '--',
        rsrp: sig.rsrp,
        sinr: sig.sinr
      });
    }
    const neigh = this._status.cell?.neigh;
    if (Array.isArray(neigh)) {
      for (const n of neigh) {
        rows.push({
          serving: false,
          rat: n.rat || (String(n.band || '').startsWith('n') ? 'NR' : 'LTE'),
          band: n.band || '--',
          pci: n.pci ?? '--',
          arfcn: n.earfcn ?? n.arfcn ?? '--',
          rsrp: n.rsrp,
          sinr: n.sinr
        });
      }
    }

    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="6" style="color:var(--muted);text-align:center;padding:18px">暂无邻区扫描数据，请点击「重新扫描」</td></tr>';
      return;
    }

    tbody.innerHTML = rows.map(c => {
      const rsrpTxt = c.rsrp !== undefined && c.rsrp !== null ? `${c.rsrp} dBm` : '--';
      const sinrTxt = c.sinr !== undefined && c.sinr !== null ? `${c.sinr} dB` : '--';
      const rsrpColor = c.rsrp > -85 ? 'var(--brand-dark)' : c.rsrp > -100 ? 'var(--amber-fg)' : 'var(--red-fg)';
      return `
        <tr>
          <td><b>${app.escapeHtml(c.rat)} ${app.escapeHtml(c.band)}</b> ${c.serving ? '<span class="pill green" style="font-size:10.5px;padding:1px 6px;margin-left:4px">主服务</span>' : ''}</td>
          <td>${app.escapeHtml(c.pci)}</td>
          <td>${app.escapeHtml(c.arfcn)}</td>
          <td style="color:${rsrpColor};font-weight:700">${app.escapeHtml(rsrpTxt)}</td>
          <td>${app.escapeHtml(sinrTxt)}</td>
          <td>
            ${c.serving
              ? '<button class="btn sm" disabled>当前服务</button>'
              : `<button class="btn sm cell-lock-pci" data-pci="${escapeAttr(c.pci)}" data-arfcn="${escapeAttr(c.arfcn)}" data-rat="${escapeAttr(c.rat)}">锁定此小区</button>`}
          </td>
        </tr>`;
    }).join('');

    tbody.querySelectorAll('.cell-lock-pci').forEach(btn => {
      btn.addEventListener('click', () => this._lockCell(btn.dataset.rat, btn.dataset.pci, btn.dataset.arfcn));
    });
  },

  _renderLockState() {
    if (!this._root || !this._lockState) return;
    this._root.querySelector('#cell-mode-seg').inert = false;
    this._root.querySelector('#cell-btn-reset-bands').disabled = false;
    const lk = this._lockState;
    const mode = lockMode(lk.mode);
    this._root.querySelectorAll('#cell-mode-seg button').forEach(b => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    const bands = lockedBands(lk);
    if (!this._bandsDirty) this._selectedBands = new Set(bands);
    const chips = this._root.querySelector('#cell-band-chips');
    const available = supportedBands(lk);
    const ready = Boolean(available.length && bands?.every(b => available.includes(b)));
    chips.inert = !ready;
    this._root.querySelector('#cell-btn-apply-bands').disabled = !ready;
    chips.innerHTML = ready ? available.map(b =>
      `<button class="chip ${this._selectedBands.has(b) ? 'active' : ''}" data-band="${b}">${b.startsWith('n') ? 'NR' : 'LTE'} ${b}</button>`
    ).join('') : '频段能力不完整，已暂停锁频。请刷新锁频状态。';
    const modeLabel = MODE_OPTIONS.find(m => m.id === mode)?.label || (mode === 'auto152' ? '自动 (152)' : '未知');
    const bandsLabel = bands ? bands.join(', ') || '自动全频段' : '未知';
    this._root.querySelector('#cell-lock-hint').textContent = `当前制式：${modeLabel} · 频段：${bandsLabel}`;
  },

  async _submitLock(changes) {
    const signal = this._signal;
    const hint = this._root.querySelector('#cell-lock-hint');
    const controls = this._root.querySelector('[data-tabpane="cellular:lock"] .card');
    if (state.cache.pendingWrite('profiles')) return app.toast('正在保存，请稍后再试', 'info');
    const finish = state.cache.beginWrite('profiles');
    state.cache.cancelRead('locks');
    controls.inert = true;
    hint.textContent = '正在提交，基带可能短暂重连…';
    try {
      const completed = await submitLocks(changes, signal, this._profiles.id);
      if (signal.aborted) return;
      if (completed) await this._loadLockState();
      else hint.textContent = '已提交，请在基带重连后刷新锁频状态';
    } catch (err) {
      if (signal.aborted) return;
      hint.textContent = '未确认锁定结果，请刷新状态';
      await this._loadLockState(true);
      if (signal.aborted) return;
      app.toast(`锁定结果未确认：${err.message}`, 'error');
    } finally {
      finish();
      controls.inert = false;
    }
  },

  _applyBands() {
    const changes = bandChanges([...this._selectedBands], lockedBands(this._lockState));
    if (!changes.length) return app.toast('频段没有变化', 'info');
    return this._submitLock(changes);
  },

  async _resetBands() {
    const ok = await app.confirmModal({
      title: '恢复自动全频段？',
      message: '将清除所有制式、频段与小区锁定配置，由基带自动选择最优网络。',
      confirmText: '确认恢复'
    });
    if (!ok) return;
    return this._submitLock([{ kind: 'reset', val: 'auto' }]);
  },

  async _lockCell(rat, pci, arfcn) {
    const ok = await app.confirmModal({
      title: `锁定小区 PCI ${pci}？`,
      message: `将锁定至 ${rat} PCI=${pci}, ARFCN=${arfcn}，可能触发基带重连（中断约 20-30 秒）。`,
      confirmText: '确认锁定',
      danger: true
    });
    if (!ok) return;
    return this._submitLock([{ kind: 'cell', val: `${rat.toLowerCase()}:${arfcn},${pci}` }]);
  },

  _renderQuota(submitted = {}) {
    if (!this._root) return;
    const t = trafficSummary(this._traffic || {});
    const { used, cap, warn, day } = t;
    const cut = this._root.querySelector('#cell-cut-in');
    cut.disabled = t.cut == null;
    if (cut.checked === cut.defaultChecked || submitted.cut === Boolean(t.cut)) cut.checked = Boolean(t.cut);
    cut.defaultChecked = Boolean(t.cut);
    const pct = cap > 0 && used != null ? Math.min(100, (used / cap) * 100) : null;
    const rem = t.remaining ?? (pct == null ? null : Math.max(0, cap - used));
    const pctEl = this._root.querySelector('#cell-quota-pct');
    pctEl.textContent = pct == null ? '—' : pct.toFixed(1) + '%';
    pctEl.className = `pill ${pct == null || warn == null ? 'gray' : pct >= warn ? 'amber' : 'green'} num`;
    const usedText = used == null ? '—' : app.formatBytes(used);
    const capText = cap == null ? '—' : cap === 0 ? '未设置' : app.formatBytes(cap);
    this._root.querySelector('#cell-quota-used-lbl').textContent = `已用 ${usedText} / ${capText}`;
    this._root.querySelector('#cell-quota-rem-lbl').textContent = '剩余 ' + (cap > 0 && rem != null ? app.formatBytes(rem) : '—');
    this._root.querySelector('#cell-quota-bar').style.width = (pct ?? 0) + '%';
    for (const [field, value] of Object.entries({ cap: cap == null ? '' : +(cap / 1024 ** 3).toFixed(3), day, warn })) {
      const input = this._root.querySelector('#cell-' + field + '-in');
      const sent = submitted[field];
      if (!sent ? input.value === input.defaultValue : input.value === sent.input && sent.value === t[field]) {
        input.value = value ?? '';
      }
      input.defaultValue = value ?? '';
    }
  },

  async _saveQuota() {
    const signal = this._signal;
    const calls = [];
    const submitted = {};
    for (const field of ['cap', 'day', 'warn']) {
      const input = this._root.querySelector('#cell-' + field + '-in');
      if (input.value === input.defaultValue) continue;
      if (!input.value || !input.reportValidity()) return app.toast('请输入有效的流量配额参数', 'warn');
      const op = field === 'day' ? 'reset_day' : field;
      const value = field === 'cap' ? Math.round(input.valueAsNumber * 1024 ** 3) : input.valueAsNumber;
      submitted[field] = { input: input.value, value };
      calls.push(['mu300dash', 'traffic_set', { op, value: String(value) }]);
    }
    const cut = this._root.querySelector('#cell-cut-in');
    if (!cut.disabled && cut.checked !== cut.defaultChecked) {
      if (cut.checked && !await app.confirmModal({ title: '启用超额断网？', message: '达到本期配额后，设备会暂停蜂窝数据。', confirmText: '启用', danger: true })) return;
      submitted.cut = cut.checked;
      calls.push(['mu300dash', 'traffic_set', { op: 'cut', value: cut.checked ? 'on' : 'off' }]);
    }
    if (!calls.length) return app.toast('流量配额没有变化', 'info');
    if (signal.aborted) return;
    const btn = this._root.querySelector('#cell-btn-save-quota');
    if (btn.disabled) return;
    if (state.cache.pendingWrite('profiles')) return app.toast('正在保存，请稍后再试', 'info');
    const finish = state.cache.beginWrite('profiles');
    btn.disabled = true;
    try {
      await checkSimReady(this._profiles.id);
      if (signal.aborted) return;
      let results;
      try {
        results = await ubus.batch(calls);
      } catch (error) {
        results = calls.map(() => ({ ok: false, error }));
      }
      if (signal.aborted) return;
      const traffic = await ubus.call('mu300dash', 'traffic_get', {});
      if (signal.aborted) return;
      this._traffic = state.cache.usage = traffic;
      this._renderQuota(submitted);
      const { cap, day, warn } = trafficSummary(traffic);
      const actual = { cap, reset_day: day, warn, cut: traffic.cap?.cut == null ? null : +traffic.cap.cut ? 'on' : 'off' };
      const labels = { cap: '总量', reset_day: '重置日', warn: '预警', cut: '超额断网' };
      const saved = [], failed = [];
      calls.forEach(([, , { op, value }], index) => {
        if (String(actual[op]) === value) saved.push(labels[op]);
        else failed.push(labels[op] + '（' + (results[index].error?.message || '设备回读不一致') + '）');
      });
      if (failed.length) {
        const prefix = saved.length ? '已生效：' + saved.join('、') + '。' : '';
        app.toast(prefix + '未确认：' + failed.join('、') + '，已保留输入', 'error');
      } else app.toast('流量配额已回读确认', 'success');
    } catch (err) {
      if (!signal.aborted) app.toast('无法回读配额，请刷新核对：' + err.message, 'error');
    } finally {
      finish();
      btn.disabled = false;
    }
  },

  async _clearQuota() {
    const signal = this._signal;
    const ok = await app.confirmModal({
      title: '清零本月流量统计？',
      message: '将本期已用量校正为 0，保留其他周期的历史统计。',
      confirmText: '确认清零',
      danger: true
    });
    if (!ok || signal.aborted) return;
    if (state.cache.pendingWrite('profiles')) return app.toast('正在保存，请稍后再试', 'info');
    const finish = state.cache.beginWrite('profiles');
    try {
      await checkSimReady(this._profiles.id);
      if (signal.aborted) return;
      await ubus.call('mu300dash', 'traffic_set', { op: 'used', value: '0' });
      app.toast('本月流量计数已清零', 'success');
      const traffic = await ubus.call('mu300dash', 'traffic_get', {});
      if (signal.aborted) return;
      this._traffic = state.cache.usage = traffic;
      this._renderQuota();
    } catch (err) {
      app.toast(`清零失败：${err.message}`, 'error');
    } finally { finish(); }
  },

  async _saveApn() {
    const apn = this._root.querySelector('#cell-apn-in').value.trim();
    if (apn && !/^[A-Za-z0-9.-]{1,100}$/.test(apn)) {
      app.toast('请检查 APN 格式', 'warn');
      return;
    }
    const signal = this._signal;
    if (state.cache.pendingWrite('profiles')) return app.toast('正在保存，请稍后再试', 'info');
    const finish = state.cache.beginWrite('profiles');
    try {
      state.cache.cancelRead('cellStatus');
      const status = await checkSimReady(this._profiles.id);
      if (signal.aborted) return;
      if (status.enabled) {
        await ubus.call('melonair', 'sim_apn', { id: status.current.id, apn });
      } else {
        const { values } = await ubus.call('uci', 'get', { config: 'network', section: 'wan' });
        if (signal.aborted) return;
        if ((values.apn || '') === apn) return app.toast('APN 没有变化', 'info');
        await applyConfig('network', { wan: { apn } });
      }
      if (signal.aborted) return;
      this._root.querySelector('#cell-apn-in').defaultValue = apn;
      app.toast(`APN 已更新为 ${apn || '自动'} ✓`, 'success');
    } catch (err) {
      app.toast(`APN 设置失败：${err.message}`, 'error');
    } finally { finish(); }
  },

  _renderTtl() {
    if (!this._root || !this._ttl) return;
    const enabled = Number(this._ttl.enabled) === 1;
    const val = this._ttl.enabled == null ? '' : enabled ? String(this._ttl.value ?? '') : 'off';
    const pill = this._root.querySelector('#cell-ttl-pill');
    if (pill) {
      pill.textContent = !val ? 'TTL 状态未知' : enabled ? `TTL ${val} 已启用` : 'TTL 未启用';
      pill.className = `pill ${enabled ? 'green' : 'gray'} num`;
    }
    this._root.querySelectorAll('#cell-ttl-seg button').forEach(b => {
      b.classList.toggle('active', b.dataset.ttl === val);
    });
  },

  async _setTtl(value, btn) {
    if (state.cache.pendingWrite('profiles')) return app.toast('正在保存，请稍后再试', 'info');
    const finish = state.cache.beginWrite('profiles');
    try {
      const signal = this._signal;
      await checkSimReady(this._profiles.id);
      if (signal.aborted) return;
      await ubus.call('mu300dash', 'ttl_set', { value });
      if (signal.aborted) return;
      this._ttl = { enabled: value !== 'off' ? 1 : 0, value: value === 'off' ? 0 : Number(value) };
      this._root.querySelectorAll('#cell-ttl-seg button').forEach(b => b.classList.toggle('active', b === btn));
      this._renderTtl();
      app.toast(value === 'off' ? '已关闭 TTL 伪装' : `出站 TTL 已设为 ${value} ✓`, 'success');
    } catch (err) {
      app.toast(`TTL 设置失败：${err.message}`, 'error');
    } finally { finish(); }
  },

  async _rescanCells() {
    const current = state.cache.beginRead('cellStatus', this._signal);
    const btn = this._root.querySelector('#cell-btn-rescan');
    btn.disabled = true;
    btn.textContent = '扫描中…';
    try {
      await ubus.call('mu300dash', 'signal', {}).catch(() => null);
      const status = await ubus.call('mu300dash', 'status', {});
      if (!current()) return;
      this._status = status;
      this._renderStatusAndCells();
      app.toast('已刷新主服务与周边邻区基站 ✓', 'success');
    } catch (err) {
      app.toast(`扫描失败：${err.message}`, 'error');
    } finally {
      btn.disabled = false;
      btn.textContent = '↻ 重新扫描';
    }
  }
};

registerPage('cellular', cellularPage);
export default cellularPage;
