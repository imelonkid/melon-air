import { ubus } from './ubus.js';

let writing = false;

// rpcd applies all deltas of this session. Never commit before taking its snapshot.
export async function applyConfig(config, changes, checkRuntime) {
  const writes = Object.entries(changes).filter(([, values]) => Object.keys(values).length);
  if (!writes.length) return false;
  if (writing) throw new Error('正在应用其他配置，请稍后重试');
  writing = true;
  const sid = ubus.getSessionId();
  const call = (method, params = {}) => {
    if (sid !== ubus.getSessionId()) throw new Error('登录会话已变更');
    return ubus.call('uci', method, params, { suppressAuthPrompt: true, timeoutMs: 6000 });
  };
  try {
    const pending = await call('changes');
    if (Object.keys(pending.changes).length) throw new Error('当前会话有未提交的配置，请先检查并处理');
    let applied = false;
    try {
      for (const [section, values] of writes) await call('set', { config, section, values });
      await call('apply', { rollback: true, timeout: 45 });
      applied = true;
      const { values } = await call('get', { config });
      for (const [section, patch] of writes) {
        for (const [key, expected] of Object.entries(patch)) {
          // UCI removes empty strings and empty lists.
          const actual = values[section]?.[key] ?? (Array.isArray(expected) ? [] : '');
          if (!values[section] || JSON.stringify(actual) !== JSON.stringify(expected)) {
            throw new Error('配置回读不一致：' + key);
          }
        }
      }
      if (checkRuntime) await checkRuntime(values, sid);
      await call('confirm');
      return true;
    } catch (err) {
      try {
        // rpcd restores the session's pending deltas too. Discard our own patch.
        if (applied) await call('rollback');
        await call('revert', { config });
      } catch (cleanup) {
        throw new Error(err.message + '。恢复未确认，请等待 45 秒后核对配置和待提交项：' + cleanup.message);
      }
      throw err;
    }
  } finally {
    writing = false;
  }
}
