/**
 * OpenWrt /ubus JSON-RPC 2.0 client for Melon Air.
 * Zero external dependencies, pure ES module.
 */

const STORAGE_SID_KEY = 'melon_air_ubus_sid';
const STORAGE_USER_KEY = 'melon_air_ubus_user';
const NULL_SESSION = '00000000000000000000000000000000';

const UBUS_STATUS_TEXT = {
  0: 'OK',
  1: 'Invalid command',
  2: 'Invalid argument',
  3: 'Method not found',
  4: 'Object not found',
  5: 'No data',
  6: 'Permission denied',
  7: 'Timeout',
  8: 'Not supported',
  9: 'Unknown error',
  10: 'Connection failed'
};

export class UbusError extends Error {
  constructor(message, { rpcCode = null, ubusStatus = null, object = '', method = '' } = {}) {
    super(message);
    this.name = 'UbusError';
    this.rpcCode = rpcCode;
    this.ubusStatus = ubusStatus;
    this.object = object;
    this.method = method;
  }
}

class UbusClient {
  constructor(endpoint = '/ubus') {
    this.endpoint = endpoint;
    this._rpcId = 1;
    this._authListeners = new Set();
    this._keepaliveTimer = null;
    this._sid = this._loadSession();
    this._user = this._loadUser();
  }

  _loadSession() {
    try {
      return localStorage.getItem(STORAGE_SID_KEY) || sessionStorage.getItem(STORAGE_SID_KEY) || null;
    } catch {
      return null;
    }
  }

  _loadUser() {
    try {
      return localStorage.getItem(STORAGE_USER_KEY) || sessionStorage.getItem(STORAGE_USER_KEY) || 'root';
    } catch {
      return 'root';
    }
  }

  getSessionId() {
    return this._sid;
  }

  getUsername() {
    return this._user || 'root';
  }

  isAuthenticated() {
    return Boolean(this._sid && this._sid !== NULL_SESSION);
  }

  setSessionId(sid, username) {
    this._sid = sid || null;
    if (username) this._user = username;
    try {
      if (this._sid) {
        localStorage.setItem(STORAGE_SID_KEY, this._sid);
        if (username) localStorage.setItem(STORAGE_USER_KEY, username);
      } else {
        localStorage.removeItem(STORAGE_SID_KEY);
        sessionStorage.removeItem(STORAGE_SID_KEY);
      }
    } catch {
      // Ignore storage errors in restricted contexts
    }
  }

  clearSession() {
    this.stopKeepalive();
    this.setSessionId(null);
  }

  startKeepalive(intervalMs = 600000) {
    this.stopKeepalive();
    this._keepaliveTimer = setInterval(() => {
      if (!this.isAuthenticated()) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      this.call('system', 'board', {}, { suppressAuthPrompt: true, timeoutMs: 6000 }).catch(() => {});
    }, intervalMs);
  }

  stopKeepalive() {
    if (this._keepaliveTimer) {
      clearInterval(this._keepaliveTimer);
      this._keepaliveTimer = null;
    }
  }

  onAuthRequired(fn) {
    this._authListeners.add(fn);
    return () => this._authListeners.delete(fn);
  }

  _notifyAuthRequired(reason = 'session_expired') {
    this.clearSession();
    for (const fn of this._authListeners) {
      try {
        fn(reason);
      } catch {
        // ignore listener errors
      }
    }
  }

  async _post(payload, timeoutMs = 15000) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(this.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        credentials: 'same-origin',
        signal: controller.signal
      });
      if (!res.ok) {
        throw new UbusError(`HTTP ${res.status} ${res.statusText}`);
      }
      return await res.json();
    } catch (err) {
      if (err.name === 'AbortError') {
        throw new UbusError('请求超时，请检查路由器连接', { ubusStatus: 7 });
      }
      if (err instanceof UbusError) throw err;
      throw new UbusError(err.message || '网络请求失败');
    } finally {
      clearTimeout(timer);
    }
  }

  _unwrapResult(resp, object, method, { suppressAuthPrompt = false } = {}) {
    if (!resp || typeof resp !== 'object') {
      throw new UbusError('无效的 ubus 响应', { object, method });
    }
    if (resp.error) {
      const code = resp.error.code;
      const msg = resp.error.message || 'JSON-RPC Error';
      if (code === -32002 && !suppressAuthPrompt) {
        this._notifyAuthRequired('access_denied');
      }
      throw new UbusError(msg, { rpcCode: code, object, method });
    }
    if (!Array.isArray(resp.result)) {
      throw new UbusError('无效的 ubus result 格式', { object, method });
    }
    const [status, data] = resp.result;
    if (status === 0) {
      // RPC transport success can still contain a refusal from the device.
      // The firmware uses ok=0 until a lock job reaches its final state.
      if (object === 'mu300dash' && method === 'lock_job' && ['queued', 'running'].includes(data?.state)) return data;
      if (['mu300dash', 'mu300vpn', 'melonair'].includes(object) && data?.ok === 0) {
        const message = data.error || data.detail || `${object}.${method} 操作失败`;
        const detail = method === 'sms_job' && data.detail && data.detail !== message ? '：' + data.detail : '';
        const error = new UbusError(message + detail, { object, method });
        error.deviceRejected = true;
        throw error;
      }
      if (object === 'melonair' && method === 'portal_status' &&
          (data?.enabled == null || !Array.isArray(data.pending) || !Array.isArray(data.approved))) {
        throw new UbusError('未读取到完整的访客审批状态', { object, method });
      }
      if (object === 'melonair' && method === 'mihomo_api' && data?.status != null && (data.status < 200 || data.status >= 300)) {
        throw new UbusError(`Mihomo HTTP ${data.status}`, { object, method });
      }
      return data ?? {};
    }
    if (status === 6 && !suppressAuthPrompt && !(object === 'session' && method === 'login')) {
      this._notifyAuthRequired('permission_denied');
    }
    const statusLabel = UBUS_STATUS_TEXT[status] || `Status ${status}`;
    throw new UbusError(`${object}.${method}: ${statusLabel}`, {
      ubusStatus: status,
      object,
      method
    });
  }

  async login(username = 'root', password = '') {
    const id = this._rpcId++;
    const payload = {
      jsonrpc: '2.0',
      id,
      method: 'call',
      params: [NULL_SESSION, 'session', 'login', { username, password, timeout: 86400 }]
    };
    const resp = await this._post(payload, 10000);
    const data = this._unwrapResult(resp, 'session', 'login', { suppressAuthPrompt: true });
    if (!data || !data.ubus_rpc_session) {
      throw new UbusError('登录失败：未返回有效会话令牌', { object: 'session', method: 'login' });
    }
    this.setSessionId(data.ubus_rpc_session, username);
    this.startKeepalive();
    return data;
  }

  async changeRootPassword(current, password, signal) {
    const { ubus_rpc_session: temporary } = await this.call('session', 'login',
      { username: 'root', password: current, timeout: 30 }, { anonymous: true, suppressAuthPrompt: true });
    if (!temporary || temporary === NULL_SESSION) throw new Error('原密码校验失败');
    const invoke = async (object, method, params) => {
      const response = await this._post({ jsonrpc: '2.0', id: this._rpcId++, method: 'call',
        params: [temporary, object, method, params] }, 10000);
      return this._unwrapResult(response, object, method, { suppressAuthPrompt: true });
    };
    try {
      if (signal.aborted) return;
      const saved = await invoke('luci', 'setPassword', { username: 'root', password });
      if (saved.result !== true) throw new Error('设备未确认密码修改');
    } finally {
      // Never install the short-lived verification session as the UI login.
      await invoke('session', 'destroy', {}).catch(() => console.warn('临时验证会话将在 30 秒内过期'));
    }
    await this.logout('password_changed');
  }

  async logout(reason = 'logout') {
    const sid = this._sid;
    if (sid && sid !== NULL_SESSION) {
      try {
        await this.call('session', 'destroy', {}, { suppressAuthPrompt: true, timeoutMs: 4000 });
      } catch {
        // best-effort destroy
      }
    }
    this._notifyAuthRequired(reason);
  }

  async call(object, method, params = {}, options = {}) {
    const sid = options.anonymous ? NULL_SESSION : (this._sid || NULL_SESSION);
    if (!options.anonymous && sid === NULL_SESSION) {
      if (!options.suppressAuthPrompt) this._notifyAuthRequired('unauthenticated');
      throw new UbusError('未登录，请先输入管理员密码', { rpcCode: -32002, object, method });
    }
    const id = this._rpcId++;
    const payload = {
      jsonrpc: '2.0',
      id,
      method: 'call',
      params: [sid, object, method, params || {}]
    };
    const resp = await this._post(payload, options.timeoutMs || 15000);
    return this._unwrapResult(resp, object, method, options);
  }

  /**
   * Batch multiple ubus calls in a single HTTP POST.
   * @param {Array<[string, string, object?]>} calls
   * @returns {Promise<Array<{ok: boolean, data?: any, error?: Error}>>}
   */
  async batch(calls, options = {}) {
    if (!Array.isArray(calls) || calls.length === 0) return [];
    const sid = options.anonymous ? NULL_SESSION : (this._sid || NULL_SESSION);
    if (!options.anonymous && sid === NULL_SESSION) {
      if (!options.suppressAuthPrompt) this._notifyAuthRequired('unauthenticated');
      const err = new UbusError('未登录', { rpcCode: -32002 });
      return calls.map(() => ({ ok: false, error: err }));
    }

    const reqs = calls.map(([object, method, params]) => ({
      jsonrpc: '2.0',
      id: this._rpcId++,
      method: 'call',
      params: [sid, object, method, params || {}]
    }));

    const raw = await this._post(reqs, options.timeoutMs || 15000);
    const list = Array.isArray(raw) ? raw : [raw];
    const byId = new Map(list.map(item => [item && item.id, item]));

    let authTripped = false;
    return reqs.map((req, idx) => {
      const [object, method] = calls[idx];
      const resp = byId.get(req.id);
      try {
        const data = this._unwrapResult(resp, object, method, { suppressAuthPrompt: true });
        return { ok: true, data };
      } catch (error) {
        if (!authTripped && !options.suppressAuthPrompt && (error.rpcCode === -32002 || error.ubusStatus === 6)) {
          authTripped = true;
          this._notifyAuthRequired('access_denied');
        }
        return { ok: false, error };
      }
    });
  }

  /**
   * Periodic polling helper that pauses when tab is hidden or session is missing.
   */
  poll(fn, intervalMs = 3000, { immediate = true, onError = null } = {}) {
    let stopped = false;
    let running = false;
    let timer = null;

    const run = async () => {
      if (stopped || running) return;
      if (typeof document !== 'undefined' && document.hidden) return;
      if (!this.isAuthenticated()) return;
      running = true;
      try {
        await fn();
      } catch (err) {
        if (onError) onError(err);
      } finally {
        running = false;
      }
    };

    const schedule = () => {
      if (stopped) return;
      timer = setInterval(run, intervalMs);
    };

    if (immediate) run();
    schedule();

    const onVis = () => {
      if (!document.hidden && !stopped) run();
    };
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', onVis);
    }

    return {
      trigger: run,
      stop() {
        stopped = true;
        if (timer) clearInterval(timer);
        if (typeof document !== 'undefined') {
          document.removeEventListener('visibilitychange', onVis);
        }
      }
    };
  }
}

export const ubus = new UbusClient('/ubus');
if (typeof window !== 'undefined') {
  window.MelonUbus = ubus;
}
export default ubus;
