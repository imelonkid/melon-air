import { app, ubus, state, invalidateSim, observeIdentity } from './app.js';
import { maskedNumber } from './sim-number.js';
import { trafficSummary } from './traffic.js';

const modes = { auto: '自动', auto152: '自动 (152)', sa: '5G SA', nsa: '5G NSA', '4g': '仅 4G' };
const escape = value => app.escapeHtml(String(value ?? '')).replace(/"/g, '&quot;');

// Keep only the read-only fields shown in the list, never the editor's
// phone, APN or network settings. Actions always use a fresh RPC result.
function profileView({ enabled, warning, current, history }) {
  const preview = ({ id, operator, alias, plan, phone, cap, day, warn, used }) => ({
    id, operator, alias, plan, cap, day, warn, used,
    masked: phone ? maskedNumber(phone) : ''
  });
  return { enabled, warning, current: preview(current), history: history.map(preview) };
}

export function mountProfiles(root, signal, loadDetails) {
  let data;
  let editing = false;
  const host = root.querySelector('#sim-profiles');
  const note = root.querySelector('#sim-notice');

  function render(view = data, usage = state.cache.usage) {
    if (editing || !view) return;
    const { current, history, enabled, pending } = view;
    const t = trafficSummary(usage || {});
    const cap = t.cap ? app.formatBytes(t.cap) : t.cap === 0 ? '不限量' : '—';
    const pct = t.cap && t.used != null ? Math.min(100, t.used * 100 / t.cap) : 0;
    const title = card => escape(card.alias || card.operator || 'SIM 卡');
    const number = card => card.masked || (card.phone ? maskedNumber(card.phone) : '未读取到号码');
    const totalCount = (current ? 1 : 0) + history.length;
    const renderCurrentCard = () => {
      if (!current) {
        return `<div class="sub-card">
          <div class="sub-card-hd">
            <div class="sub-card-title">等待识别 SIM 卡</div>
            <span class="pill gray" style="font-size:11px;padding:2px 8px">未识别</span>
          </div>
          <div class="card-sub">暂未确认 SIM 身份，请检查插卡和 PIN 状态后点击右上角刷新。</div>
        </div>`;
      }
      return `<div class="sub-card active">
        <div class="sub-card-hd">
          <div class="sub-card-title">
            <span>${title(current)}</span>
            <span class="pill ${enabled ? 'green' : 'gray'}" style="font-size:11px;padding:2px 8px">${enabled ? '使用中' : '共享配置'}</span>
          </div>
          <div class="sub-card-tools">
            <button class="btn sm" data-action="${enabled ? 'edit' : 'enable'}">${enabled ? '编辑档案' : '启用分卡'}</button>
          </div>
        </div>
        <div class="sub-card-host num">${escape(number(current))}</div>
        <div class="sub-card-chips">
          ${current.alias && current.operator ? `<span class="sub-chip">${escape(current.operator)}</span>` : ''}
          <span class="sub-chip">${escape(current.plan || usage?.plan || '未设置套餐')}</span>
          ${t.day ? `<span class="sub-chip">每月 ${escape(t.day)} 日重置</span>` : ''}
        </div>
        <div class="sub-card-quota num">
          <div class="sub-card-quota-row">
            <span>本期已用 <b>${t.used == null ? '—' : app.formatBytes(t.used)}</b></span>
            <span>${cap}</span>
          </div>
          <div class="sub-bar-track"><div class="sub-bar-fill" style="width:${pct}%"></div></div>
        </div>
        <div class="sub-card-foot">
          <span class="sub-card-time">${escape(enabled ? '关机换卡自动保留档案' : '启用后独立计量')}</span>
          <button class="btn sm" data-action="quota">套餐与流量 →</button>
        </div>
      </div>`;
    };
    const renderHistoryCard = (card, i) => {
      const hCap = card.cap ? app.formatBytes(card.cap) : '不限量';
      const hPct = card.cap && card.used != null ? Math.min(100, card.used * 100 / card.cap) : 0;
      return `<div class="sub-card">
        <div class="sub-card-hd">
          <div class="sub-card-title">
            <span>${title(card)}</span>
            <span class="pill gray" style="font-size:11px;padding:2px 8px">历史卡</span>
          </div>
          <div class="sub-card-tools">
            <button class="btn sm" data-action="history" data-index="${i}" ${pending ? 'disabled' : ''}>配置</button>
          </div>
        </div>
        <div class="sub-card-host num">${escape(number(card))}</div>
        <div class="sub-card-chips">
          ${card.alias && card.operator ? `<span class="sub-chip">${escape(card.operator)}</span>` : ''}
          <span class="sub-chip">${escape(card.plan || '未设置套餐')}</span>
          <span class="sub-chip">每月 ${escape(card.day)} 日重置</span>
        </div>
        <div class="sub-card-quota num">
          <div class="sub-card-quota-row">
            <span>上次记录 <b>${card.used == null ? '—' : app.formatBytes(card.used)}</b></span>
            <span>${hCap}</span>
          </div>
          <div class="sub-bar-track"><div class="sub-bar-fill" style="width:${hPct}%"></div></div>
        </div>
        <div class="sub-card-foot">
          <span class="sub-card-time">重新插卡自动恢复</span>
          <button class="btn sm" data-action="history" data-index="${i}" ${pending ? 'disabled' : ''}>查看档案</button>
        </div>
      </div>`;
    };
    host.innerHTML = `
      <section class="card">
        <div class="card-hd">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap">
            <span class="card-title">SIM 卡档案</span>
            <span class="pill gray num" style="font-size:11px;padding:1px 8px">${totalCount} 张</span>
          </div>
          <button class="btn sm" data-action="refresh">刷新</button>
        </div>
        <div class="sub-grid">
          ${renderCurrentCard()}
          ${history.map(renderHistoryCard).join('')}
        </div>
        <div class="card-sub" style="margin-top:12px">
          ${escape(enabled
            ? '请关机后换卡，开机自动识别新卡并保留旧卡的备注、套餐、APN、锁频与流量统计。'
            : '点击「启用分卡」可将现有配置与用量归入当前卡；换新卡后老卡档案自动保留在此处。')}
        </div>
      </section>`;
  }

  function editor(card, historical) {
    editing = true;
    const field = (name, label, extra = '') => `<label class="field-lbl">${label}
      <input name="${name}" class="input" ${extra} value="${escape(card[name])}"></label>`;
    host.innerHTML = `<form class="card profile-editor" autocomplete="off">
      <div class="card-hd"><span class="card-title">${historical ? '历史卡配置' : '编辑当前卡'} · ${escape(card.operator)}</span>
        <span class="card-sub">${historical ? '下次插入此卡时生效' : '套餐用量、APN 和频段在对应标签中修改'}</span></div>
      <div class="grid-3">
        ${field('alias', '卡片备注', 'maxlength="24"')}
        ${field('phone', '手机号码', 'type="password" autocomplete="off" maxlength="16" placeholder="可选，留空重新识别"')}
        ${field('plan', '套餐名称', 'maxlength="24"')}
      </div>
      <button type="button" class="btn sm" data-action="reveal">显示号码</button>
      ${historical ? `<div class="grid-3">
        ${field('gib', '月度配额 (GiB)，0 为不限量', 'type="number" min="0" max="10000" step="any" required')}
        ${field('day', '每月重置日', 'type="number" min="1" max="31" required')}
        ${field('warn', '告警阈值 (%)', 'type="number" min="1" max="100" required')}
        ${field('apn', 'APN，留空自动', 'maxlength="100"')}
        ${field('ttl', 'TTL，0 为关闭', 'type="number" min="0" max="255" required')}
        <label class="field-lbl">网络制式<select class="select" name="mode">${Object.entries(modes).map(([id,label]) =>
          `<option value="${id}" ${card.mode === id ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
        ${field('nr', 'NR 频段，如 41,78，留空自动')}
        ${field('lte', 'LTE 频段，如 1,3，留空自动')}
        <label class="field-lbl"><input type="checkbox" name="cut" ${card.cut ? 'checked' : ''}> 超额自动断网</label>
      </div>` : ''}
      <div class="account-actions">
        ${historical ? '<button type="button" class="btn danger" data-action="delete">删除档案</button>' : ''}
        <button type="button" class="btn" data-action="cancel">取消</button>
        <button class="btn primary">保存档案</button>
      </div></form>`;
    const form = host.querySelector('form');
    const fields = form.elements;
    if (historical) fields.gib.value = card.cap / 1024 ** 3;
    const hide = () => {
      fields.phone.type = 'password';
      host.querySelector('[data-action=reveal]').textContent = '显示号码';
    };
    host.querySelector('[data-action=reveal]').onclick = event => {
      if (fields.phone.type === 'text') return hide();
      fields.phone.type = 'text';
      event.target.textContent = '隐藏号码';
    };
    form.onsubmit = event => {
      event.preventDefault();
      const values = Object.fromEntries(new FormData(form));
      if (values.phone && !/^\+?\d{3,15}$/.test(values.phone)) return app.toast('请输入有效手机号码', 'warn');
      if (historical) {
        values.cut = fields.cut.checked ? '1' : '0';
        values.cap = String(Math.round(+values.gib * 1024 ** 3));
        delete values.gib;
      }
      save('sim_save', { id: card.id, ...values });
    };
    if (historical) host.querySelector('[data-action=delete]').onclick = async () => {
      if (await app.confirmModal({ title: '删除历史卡档案？', message: '同时删除此卡的配置和历史用量，无法恢复。',
        confirmText: '确认删除', danger: true }) && !signal.aborted) save('sim_delete', { id: card.id });
    };
  }

  function setBlocked(blocked, reason, preview = false) {
    root.classList.toggle('sim-pending', blocked && !preview);
    note.hidden = !reason;
    note.textContent = reason || '';
    root.querySelectorAll('[data-tabpane^="cellular:"]:not([data-tabpane="cellular:sim"])').forEach(pane => pane.inert = blocked);
  }
  async function refresh(force = false) {
    const cache = state.cache;
    const current = await cache.readAfterWrites('profiles', signal);
    if (signal.aborted) return;
    try {
      const result = await ubus.call('melonair', 'sim_profiles', {});
      if (!current()) return;
      const previous = data || state.cache.profiles;
      const changed = previous?.current?.id !== result.current?.id || previous?.enabled !== result.enabled;
      observeIdentity(result);
      if (signal.aborted) return;
      if ((previous && changed && state.cache.profiles) || !result.current && !result.pending) invalidateSim();
      const reload = !data || data.pending || changed;
      if (result.pending || reload) {
        editing = false;
        host.inert = !result.pending;
        setBlocked(true, result.warning, !result.pending && !changed && !!state.cache.profiles);
        render(result, changed ? null : state.cache.usage);
      }
      if (!result.pending && (reload || force)) {
        const next = await loadDetails(result.current, reload, current);
        if (!current()) return;
        if (next) state.cache.usage = next;
      }
      data = result;
      state.cache.simPending = data.pending;
      if (!data.pending && data.current) state.cache.profiles = profileView(data);
      setBlocked(data.pending, data.warning);
      host.inert = false;
      render();
      return true;
    } catch {
      if (!current()) return;
      invalidateSim();
      data = null;
      host.inert = false;
      setBlocked(true, '无法确认 SIM 卡状态，已暂停配置。');
      host.innerHTML = '<button class="btn" data-action="refresh">重新读取档案</button>';
      editing = false;
    }
  }
  async function save(method, params) {
    if (host.inert || signal.aborted) return;
    if (state.cache.pendingWrite('profiles')) return app.toast('正在保存，请稍后再试', 'info');
    host.inert = true;
    const cache = state.cache;
    try {
      await cache.write('profiles', () => ubus.call('melonair', method, params));
      delete cache.profiles;
      if (signal.aborted) return;
      editing = false;
      const refreshed = await refresh(true);
      if (refreshed && !signal.aborted) app.toast('SIM 卡档案已更新', 'success');
    } catch (err) {
      if (!signal.aborted) app.toast(err.message, 'error');
    } finally { host.inert = false; }
  }
  host.onclick = async event => {
    if (host.inert || signal.aborted) return;
    const btn = event.target.closest?.('[data-action]');
    if (!btn) return;
    const { action, index } = btn.dataset;
    if (action === 'refresh') return refresh(true);
    if (action === 'quota') return app.navigate('cellular', 'quota');
    if (action === 'edit') editor(data.current, false);
    if (action === 'history') editor(data.history[index], true);
    if (action === 'cancel') { editing = false; render(); }
    if (action === 'enable' && await app.confirmModal({ title: '启用分卡管理？',
      message: '保留当前配置与全部历史用量，归入当前卡。以后开机确认卡片后再启动计量和恢复网络设置。号码保存在设备本地。新卡默认不限量。请关机换卡。',
      confirmText: '确认启用' })) save('sim_enable', { id: data.current.id });
  };
  function leave() {
    if (editing) { editing = false; render(); }
  }
  document.addEventListener('visibilitychange', () => {
    const phone = host.querySelector('input[name=phone]');
    if (phone) {
      phone.type = 'password';
      host.querySelector('[data-action=reveal]').textContent = '显示号码';
    }
  }, { signal });
  signal.addEventListener('abort', () => host.replaceChildren());
  const cached = state.cache.profiles;
  host.inert = true;
  setBlocked(true, cached?.warning, !!cached);
  if (cached) render(cached);
  return { refresh, leave, get pending() { return !data || data.pending; },
    get phone() { return data?.current?.phone; }, get enabled() { return data?.enabled; }, get id() { return data?.current?.id; } };
}
