/**
 * System & Settings Page (`#page-settings`).
 * - Switch back to Android via mu300dash.act
 * - CPU governor/profile via mu300dash.cpu_get / cpu_set
 * - LED toggle via mu300dash.led_get / led_set
 * - TCP BBR via mu300dash.tcp_get / tcp_set
 * - Opt-in Cloud AI API config via melonair.ai_config_get / ai_config_set (masked secret)
 * - Direct link to native LuCI (/cgi-bin/luci)
 */

import { generatePassword } from '../password.js';
import {
  registerPage,
  paintSwitch,
  ubus,
  state,
  toast,
  confirmModal,
  openAiDrawer,
  helpTip,
  escapeHtml,
  ledTimeoutSeconds,
  formatUptime
} from '../app.js';

function renderShell(container, signal) {
  container.innerHTML = `
    <section class="card account-card">
      <div class="card-hd"><span class="card-title">账户与安全</span><span class="pill green">已登录</span></div>
      <div class="toggle-row">
        <div><div class="toggle-name">管理员账号 · root</div>
          <div class="toggle-sub">Melon Air、LuCI 与 SSH 共用此密码。请通过可信管理连接修改，保存后须重新登录。</div></div>
        <button class="btn sm" id="account-edit" aria-expanded="false">修改密码</button>
      </div>
      <form id="account-form" hidden>
        <input type="hidden" autocomplete="username" value="root">
        <div class="grid-3">
          <label class="field-lbl">原密码<input class="input" type="password" autocomplete="current-password" required name="current"></label>
          <label class="field-lbl">新密码<input class="input" type="password" autocomplete="new-password" required name="next" minlength="8" placeholder="至少 8 位"></label>
          <label class="field-lbl">确认新密码<input class="input" type="password" autocomplete="new-password" required name="repeat"></label>
        </div>
        <div class="account-actions">
          <button class="btn sm" id="account-generate" type="button">生成 16 位密码</button>
          <button class="btn sm" id="account-reveal" type="button">显示新密码</button>
          <span class="card-sub">含大小写字母、数字和标点，请先保存到密码管理器</span>
          <button class="btn primary" type="submit">保存并重新登录</button>
        </div>
      </form>
    </section>
    <div class="grid-2">
      <!-- Hardware, Thermal & LEDs -->
      <div class="card">
        <div class="card-hd">
          <span class="card-title">硬件温控与灯光</span>
          <span class="pill green num" id="set-temp-pill">--°C</span>
        </div>

        <div class="toggle-row">
          <div>
            <div class="toggle-name">CPU 温控性能档位 ${helpTip('sys_cpu')}</div>
            <div class="toggle-sub">仅调整频率上限，不改电压保安全</div>
          </div>
          <div class="seg" id="set-cpu-seg">
            <button data-profile="saving" type="button">省电</button>
            <button data-profile="balanced" type="button">均衡</button>
            <button data-profile="performance" type="button">性能</button>
          </div>
        </div>

        <div class="toggle-row">
          <div>
            <div class="toggle-name">机身指示灯自动熄灭</div>
            <div class="toggle-sub" id="set-led-sub">正在读取…</div>
          </div>
          <button class="switch" id="set-led-sw" type="button" aria-label="切换指示灯自动熄灭"></button>
        </div>

        <div class="toggle-row">
          <div>
            <div class="toggle-name">TCP 拥塞控制算法 ${helpTip('sys_bbr')}</div>
            <div class="toggle-sub" id="set-tcp-sub">BBR 可显著提升高丢包 5G 弱网吞吐</div>
          </div>
          <div class="seg" id="set-tcp-seg">
            <button data-tcp="cubic" type="button">CUBIC</button>
            <button data-tcp="bbr" type="button">BBR</button>
          </div>
        </div>
      </div>

      <!-- Dual-Boot Slot & Native LuCI -->
      <div class="card">
        <div class="card-hd">
          <span class="card-title">双系统槽位与原生 LuCI</span>
          <span class="pill gray" id="set-slot-pill">当前系统未知</span>
        </div>

        <div class="toggle-row">
          <div>
            <div class="toggle-name">双系统切换</div>
            <div class="toggle-sub" id="set-boot-sub">Slot A 完整保留原厂 Android 系统</div>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap">
            <button class="btn sm danger" id="set-btn-android" type="button">切回 Android</button>
            <button class="btn sm" id="set-btn-reboot" type="button">重启 OpenWrt</button>
          </div>
        </div>

        <div class="toggle-row">
          <div>
            <div class="toggle-name">基带重置 (Modem Reset)</div>
            <div class="toggle-sub">当蜂窝断流或异常锁频时软重启基带</div>
          </div>
          <button class="btn sm" id="set-btn-modem-reset" type="button">重置基带</button>
        </div>

        <div class="toggle-row">
          <div>
            <div class="toggle-name">原生 LuCI 完整管理后台</div>
            <div class="toggle-sub">高级防火墙、接口、软件包与底层配置</div>
          </div>
          <a class="btn primary sm" href="/cgi-bin/luci" target="_blank" rel="noopener">打开原生 LuCI (/cgi-bin/luci) →</a>
        </div>

        <div style="margin-top:12px;padding:10px 12px;border-radius:10px;background:var(--surface-soft);font-size:12px;color:var(--muted);display:flex;flex-wrap:wrap;gap:14px" class="num" id="set-sys-meta">
          <span>加载设备信息中…</span>
        </div>
      </div>
    </div>

    <!-- Opt-in Cloud AI Assistant Configuration -->
    <div class="card" id="set-ai-card" inert>
      <div class="card-hd">
        <div>
          <span class="card-title">✦ 云端 AI 诊断助手配置（可选 Opt-in）</span>
          <div class="card-sub" style="margin-top:3px">调用 OpenAI 兼容云端 API，密钥仅以 0600 权限保存在路由器本地 /etc/melon-air/ai.conf，永不回显明文</div>
        </div>
        <div style="display:flex;align-items:center;gap:10px">
          <span class="pill gray" id="set-ai-pill">—</span>
          <button class="btn sm" id="set-btn-open-ai" type="button">✦ 打开诊断抽屉</button>
        </div>
      </div>

      <div class="toggle-row" style="padding-top:0;margin-bottom:14px">
        <div>
          <div class="toggle-name">启用云端 AI 诊断与账单解析</div>
          <div class="toggle-sub">开启后可在 ⌘K 面板、短信页与顶栏随时唤起 AI 助手</div>
        </div>
        <button class="switch" id="set-ai-enabled" type="button" aria-label="启用云端 AI"></button>
      </div>

      <div class="grid-3" style="margin-bottom:14px">
        <div>
          <label class="field-lbl" for="set-ai-url">API Endpoint (HTTPS)</label>
          <input class="input num" id="set-ai-url" placeholder="https://api.openai.com/v1" />
        </div>
        <div>
          <label class="field-lbl" for="set-ai-model">模型名称 (Model)</label>
          <input class="input num" id="set-ai-model" placeholder="gpt-4o-mini" />
        </div>
        <div>
          <label class="field-lbl" for="set-ai-key">API Key（<span id="set-ai-key-hint">—</span>）</label>
          <input class="input num" id="set-ai-key" type="password" placeholder="输入新密钥（留空保持已存密钥）" autocomplete="off" />
        </div>
      </div>

      <div style="display:flex;gap:10px;align-items:center">
        <button class="btn primary" id="set-ai-save" type="button" disabled>保存 AI 配置</button>
        <button class="btn danger sm" id="set-ai-clear-key" type="button" style="display:none">清除已保存密钥</button>
      </div>
    </div>
  `;

  bindEvents(container, signal);
}

function bindEvents(container, signal) {
  const form = container.querySelector('#account-form');
  const edit = container.querySelector('#account-edit');
  const reveal = container.querySelector('#account-reveal');
  const { current, next, repeat } = form.elements;
  const show = visible => {
    next.type = repeat.type = visible ? 'text' : 'password';
    reveal.textContent = visible ? '隐藏新密码' : '显示新密码';
  };
  edit.disabled = ubus.getUsername() !== 'root';
  edit.onclick = () => {
    form.reset();
    show(false);
    form.hidden = !form.hidden;
    edit.textContent = form.hidden ? '修改密码' : '取消';
    edit.setAttribute('aria-expanded', String(!form.hidden));
    if (!form.hidden) current.focus();
  };
  signal.addEventListener('abort', () => form.reset());
  document.addEventListener('visibilitychange', () => show(false), { signal });
  reveal.onclick = () => show(next.type === 'password');
  container.querySelector('#account-generate').onclick = () => {
    next.value = repeat.value = generatePassword();
    show(true);
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (next.value !== repeat.value) return toast('两次输入的新密码不一致', 'warn');
    if (current.value === next.value) return toast('新密码与原密码相同', 'warn');
    if (edit.disabled) return;
    const buttons = [edit, ...form.querySelectorAll('button')];
    buttons.forEach(b => b.disabled = true);
    try {
      await ubus.changeRootPassword(current.value, next.value, signal);

    } catch (err) {
      current.value = '';
      if (!signal.aborted) toast(err.ubusStatus === 6 ? '原密码校验失败或无修改权限' : '未确认修改结果，请重新登录核对', 'error');
    } finally {
      buttons.forEach(b => b.disabled = false);
    }
  };

  // CPU profile
  container.querySelectorAll('#set-cpu-seg button').forEach(btn => {
    btn.addEventListener('click', async () => {
      const profile = btn.dataset.profile;
      try {
        await ubus.call('mu300dash', 'cpu_set', { profile });
        if (signal.aborted) return;
        state.cache.cpuProfile = profile;
        container.querySelectorAll('#set-cpu-seg button').forEach(b => b.classList.toggle('active', b === btn));
        toast(`CPU 温控档位已切换为：${btn.textContent}`, 'success');
      } catch (err) {
        toast(`切换 CPU 档位失败：${err.message}`, 'error');
      }
    });
  });

  // LED auto-off toggle
  container.querySelector('#set-led-sw')?.addEventListener('click', async e => {
    const sw = e.currentTarget;
    const nextOn = !sw.classList.contains('on');
    sw.disabled = true;
    try {
      await ubus.call('mu300dash', 'led_set', { key: 'timeout', value: nextOn ? '60' : '0' });
      if (signal.aborted) return;
      state.cache.ledTimeout = nextOn ? 60 : 0;
      paintSwitch(sw, nextOn);
      const sub = document.getElementById('set-led-sub');
      if (sub) sub.textContent = nextOn ? '无操作 60 秒后自动熄灯' : '指示灯常亮（已关闭自动熄灭）';
      toast(`指示灯自动熄灭已${nextOn ? '开启' : '关闭'}`, 'success');
    } catch (err) {
      toast(`LED 设置失败：${err.message}`, 'error');
    } finally {
      sw.disabled = false;
    }
  });

  // TCP congestion control
  container.querySelectorAll('#set-tcp-seg button').forEach(btn => {
    btn.addEventListener('click', async () => {
      const val = btn.dataset.tcp;
      try {
        await ubus.call('mu300dash', 'tcp_set', { value: val });
        if (signal.aborted) return;
        state.cache.tcp = val;
        container.querySelectorAll('#set-tcp-seg button').forEach(b => b.classList.toggle('active', b === btn));
        toast(`TCP 拥塞控制已设为 ${val.toUpperCase()}`, 'success');
      } catch (err) {
        toast(`TCP 设置失败：${err.message}`, 'error');
      }
    });
  });

  // Switch back to Android
  container.querySelector('#set-btn-android')?.addEventListener('click', async () => {
    const ok = await confirmModal({
      title: '切回原厂 Android',
      message: '设备将设置下次启动进入 Slot A 原厂 Android 系统并立即重启。确认执行？',
      confirmText: '切回 Android',
      danger: true
    });
    if (!ok || signal.aborted) return;
    try {
      await ubus.call('mu300dash', 'act', { op: 'os', arg: 'android' });
      if (signal.aborted) return;
      toast('已切换启动槽位至 Android，设备正在重启…', 'warn');
    } catch (err) {
      toast(`切换失败：${err.message}`, 'error');
    }
  });

  // Reboot
  container.querySelector('#set-btn-reboot')?.addEventListener('click', async () => {
    const ok = await confirmModal({
      title: '重启 OpenWrt',
      message: '确认重启 ZTE F50 吗？所有连接将中断约 25 秒。',
      confirmText: '确认重启',
      danger: true
    });
    if (!ok || signal.aborted) return;
    try {
      await ubus.call('mu300dash', 'act', { op: 'reboot', arg: '' });
      if (signal.aborted) return;
      toast('正在安全重启设备…', 'warn');
    } catch (err) {
      toast(`重启失败：${err.message}`, 'error');
    }
  });

  // Modem Reset
  container.querySelector('#set-btn-modem-reset')?.addEventListener('click', async () => {
    const ok = await confirmModal({
      title: '重置 5G 基带',
      message: '将软重启蜂窝基带模块，移动网络将短暂中断约 15 秒。',
      confirmText: '重置基带',
      danger: true
    });
    if (!ok || signal.aborted) return;
    try {
      await ubus.call('mu300dash', 'act', { op: 'modem-reset', arg: '' });
      if (signal.aborted) return;
      toast('已触发基带重置，请稍候重新驻网…', 'warn');
    } catch (err) {
      toast(`重置基带失败：${err.message}`, 'error');
    }
  });

  // AI Drawer
  container.querySelector('#set-btn-open-ai')?.addEventListener('click', () => openAiDrawer());

  // AI Enable switch
  container.querySelector('#set-ai-enabled')?.addEventListener('click', e => {
    paintSwitch(e.currentTarget, !e.currentTarget.classList.contains('on'));
  });

  // Save AI config
  container.querySelector('#set-ai-save')?.addEventListener('click', async e => {
    const btn = e.currentTarget;
    const enabled = document.getElementById('set-ai-enabled')?.classList.contains('on') ? '1' : '0';
    const base_url = (document.getElementById('set-ai-url')?.value || '').trim();
    const model = (document.getElementById('set-ai-model')?.value || '').trim();
    const api_key = (document.getElementById('set-ai-key')?.value || '').trim();

    if (base_url && !base_url.startsWith('https://')) {
      toast('API Endpoint 必须使用 https:// 开头', 'warn');
      return;
    }

    btn.disabled = true;
    try {
      const params = { enabled, base_url, model, clear_key: '0' };
      if (api_key) params.api_key = api_key;
      const res = await ubus.call('melonair', 'ai_config_set', params);
      if (signal.aborted) return;
      applyAiConfigUI(res);
      document.getElementById('set-ai-key').value = '';
      toast('AI 配置已安全保存 (0600)', 'success');
    } catch (err) {
      toast(`保存失败：${err.message}`, 'error');
    } finally {
      btn.disabled = false;
    }
  });

  // Clear AI key
  container.querySelector('#set-ai-clear-key')?.addEventListener('click', async () => {
    const ok = await confirmModal({
      title: '清除已保存的 API 密钥',
      message: '清除后云端 AI 助手将停止工作，直到重新填写密钥。',
      confirmText: '确认清除',
      danger: true
    });
    if (!ok || signal.aborted) return;
    try {
      const res = await ubus.call('melonair', 'ai_config_set', {
        enabled: '0',
        base_url: state.aiConfig.base_url,
        model: state.aiConfig.model,
        clear_key: '1'
      });
      if (signal.aborted) return;
      applyAiConfigUI(res);
      toast('已清除本地 API 密钥', 'success');
    } catch (err) {
      toast(`清除失败：${err.message}`, 'error');
    }
  });
}

function applyAiConfigUI(cfg) {
  if (!cfg) return;
  state.aiConfig = cfg;
  const enabled = Boolean(Number(cfg.enabled));
  const hasKey = Boolean(Number(cfg.has_key));

  const sw = document.getElementById('set-ai-enabled');
  const urlEl = document.getElementById('set-ai-url');
  const modelEl = document.getElementById('set-ai-model');
  const hintEl = document.getElementById('set-ai-key-hint');
  const pillEl = document.getElementById('set-ai-pill');
  const clearBtn = document.getElementById('set-ai-clear-key');

  if (sw) paintSwitch(sw, enabled);
  if (urlEl) urlEl.value = cfg.base_url ?? '';
  if (modelEl) modelEl.value = cfg.model ?? '';
  if (hintEl) hintEl.textContent = hasKey ? `已保存 ${cfg.key_hint || '****'}` : '未配置';
  if (pillEl) {
    pillEl.textContent = enabled && hasKey ? '已启用' : enabled ? '缺少密钥' : '未启用';
    pillEl.className = `pill ${enabled && hasKey ? 'green' : enabled ? 'amber' : 'gray'}`;
  }
  if (clearBtn) clearBtn.style.display = hasKey ? '' : 'none';
}

async function loadSettings(signal) {
  const cache = state.cache;
  const { cpuProfile, ledTimeout, tcp } = cache;
  const [rSys, rCpu, rLed, rTcp, rBoot, rAi] = await ubus.batch([
    ['mu300dash', 'sysinfo', {}],
    ['mu300dash', 'cpu_get', {}],
    ['mu300dash', 'led_get', {}],
    ['mu300dash', 'tcp_get', {}],
    ['mu300dash', 'boot_get', {}],
    ['melonair', 'ai_config_get', {}]
  ]);

  if (signal.aborted) return;
  if (rSys.ok) {
    const { model, fw, kernel, uptime, temps } = rSys.data;
    cache.system = { model, fw, kernel, uptime, temps };
  }
  if (rCpu.ok && cache.cpuProfile === cpuProfile) cache.cpuProfile = rCpu.data.profile || rCpu.data.current || cpuProfile;
  if (rLed.ok && cache.ledTimeout === ledTimeout) cache.ledTimeout = ledTimeoutSeconds(rLed.data) ?? ledTimeout;
  if (rTcp.ok && cache.tcp === tcp) cache.tcp = (rTcp.data.current || rTcp.data.saved)?.toLowerCase();
  if (rCpu.ok && (rCpu.data.profile || rCpu.data.current)) document.getElementById('set-cpu-seg').inert = false;
  if (rLed.ok && ledTimeoutSeconds(rLed.data) != null) document.getElementById('set-led-sw').inert = false;
  if (rTcp.ok && (rTcp.data.current || rTcp.data.saved)) document.getElementById('set-tcp-seg').inert = false;
  if (rBoot.ok) cache.slot = rBoot.data.slot || rBoot.data.current;
  renderSettings();
  if (rAi.ok && rAi.data.enabled != null && rAi.data.has_key != null) {
    applyAiConfigUI(rAi.data);
    document.getElementById('set-ai-save').disabled = false;
    document.getElementById('set-ai-card').inert = false;
  } else {
    document.getElementById('set-ai-pill').textContent = '读取失败，暂不可编辑';
  }
}

function renderSettings() {
  const { system: info, cpuProfile, ledTimeout, tcp, slot } = state.cache;
  if (info) {
    const tempPill = document.getElementById('set-temp-pill');
    const t = info.temps?.cpu ?? info.temps?.soc ?? info.temps?.hottest;
    if (tempPill && t != null) tempPill.textContent = [info.model, Number(t).toFixed(1) + '°C'].filter(Boolean).join(' · ');

    const meta = document.getElementById('set-sys-meta');
    if (meta) {
      meta.innerHTML = `
        <span>型号：<b>${escapeHtml(info.model || '—')}</b></span>
        <span>固件：<b>${escapeHtml(info.fw || '--')}</b></span>
        <span>内核：<b>${escapeHtml(info.kernel || '--')}</b></span>
        <span>运行：<b>${escapeHtml(formatUptime(info.uptime))}</b></span>`;
    }
  }

  document.querySelectorAll('#set-cpu-seg button').forEach(b => b.classList.toggle('active', b.dataset.profile === cpuProfile));
  document.querySelectorAll('#set-tcp-seg button').forEach(b => b.classList.toggle('active', b.dataset.tcp === tcp));
  paintSwitch(document.getElementById('set-led-sw'), ledTimeout == null ? null : ledTimeout > 0);
  if (ledTimeout != null) {
    document.getElementById('set-led-sub').textContent = ledTimeout > 0
      ? `无操作 ${ledTimeout} 秒后自动熄灯` : '指示灯常亮（已关闭自动熄灭）';
  }
  if (slot) document.getElementById('set-slot-pill').textContent = `当前：${slot}`;
}

const settingsPage = {
  mount(container, { signal }) {
    renderShell(container, signal);
    container.querySelectorAll('#set-cpu-seg, #set-tcp-seg, #set-led-sw').forEach(el => el.inert = true);
    renderSettings();
    const ai = container.querySelector('#set-ai-enabled');
    if (state.aiConfig?.enabled != null) applyAiConfigUI(state.aiConfig);
    else paintSwitch(ai, null);
    loadSettings(signal).catch(err => {
      if (!signal.aborted) toast('读取系统设置失败：' + err.message, 'error');
    });
  },
  unmount() {}
};

registerPage('settings', settingsPage);
export default settingsPage;
