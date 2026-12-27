import { ubus } from './ubus.js';

// mu300dash accepts one family per request. An empty list explicitly unlocks it.
export function lockMode(value) {
  const mode = String(value?.label ?? value ?? '').toLowerCase();
  if (['5g_sa', 'nr_sa', 'sa', 'nr'].includes(mode)) return 'sa';
  if (['5g_nsa', 'nr_nsa', 'nsa'].includes(mode)) return 'nsa';
  if (['4g', 'lte', 'lte_only', '4g_only'].includes(mode)) return '4g';
  if (mode === 'auto152') return mode;
  return ['auto', 'all'].includes(mode) ? 'auto' : '';
}

export function lockedBands(data) {
  if (data.nr?.locked != null && data.lte?.locked != null) {
    const bands = (value, prefix) => value.split(',').filter(Boolean).map(n => prefix + n);
    return [...bands(data.nr.locked, 'n'), ...bands(data.lte.locked, 'B')];
  }
  const list = data.bands ?? (data.nr_bands && data.lte_bands && [...data.nr_bands, ...data.lte_bands]);
  return Array.isArray(list) ? list.map(b => String(b).replace(/^b/i, 'B').replace(/^n/i, 'n')) : null;
}

export function bandChanges(selected, original) {
  const result = [];
  for (const [kind, prefix] of [['nr', 'n'], ['lte', 'B']]) {
    const numbers = list => list.filter(b => b.startsWith(prefix)).map(b => b.slice(1)).sort().join(',');
    const val = numbers(selected);
    if (val !== numbers(original)) result.push({ kind, val });
  }
  return result;
}

// AI replaces only the families explicitly listed, just like editing one row.
export function requestedBands(bands, data) {
  const original = lockedBands(data);
  if (!original) throw new Error('未能读取完整的锁频状态');
  const requested = new Set(bands.map(b => b.replace(/^b/i, 'B').replace(/^n/i, 'n')));
  const families = new Set([...requested].map(b => b[0]));
  return bandChanges([...requested, ...original.filter(b => !families.has(b[0]))], original);
}

let submitting = false;

export async function checkSimReady(expectedId) {
  const status = await ubus.call('melonair', 'sim_profiles', {});
  if (status.pending || (status.enabled && (!status.current?.id ||
      (expectedId && status.current.id !== expectedId)))) {
    throw new Error('SIM 卡已变化或计量未就绪，请刷新后重试');
  }
  return status;
}

export async function submitLocks(changes, signal, expectedId) {
  if (submitting) throw new Error('已有锁频任务正在执行');
  submitting = true;
  const sid = ubus.getSessionId();
  const ensureActive = () => {
    if (signal?.aborted || sid !== ubus.getSessionId()) throw new Error('锁频操作已中止，请刷新状态');
  };
  try {
    await checkSimReady(expectedId);
    for (const change of changes) {
      ensureActive();
      const res = await ubus.call('mu300dash', 'lock_set', change);
      const id = res.job || res.id;
      if (!id) {
        if (change.kind === 'reset') return false;
        throw new Error('设备未返回锁频任务编号，请刷新状态');
      }
      for (let i = 0; ; i++) {
        ensureActive();
        const job = await ubus.call('mu300dash', 'lock_job', { id });
        ensureActive();
        if (job.state === 'error') throw new Error(job.error || '基带拒绝变更');
        if (job.state === 'done' || job.done) break;
        if (i === 29) throw new Error('任务仍在执行，请稍后刷新锁频状态');
        await new Promise(resolve => setTimeout(resolve, 1500));
      }
    }
    return true;
  } finally {
    submitting = false;
  }
}

export async function submitRequestedBands(bands) {
  const sid = ubus.getSessionId();
  const current = await ubus.call('mu300dash', 'lock_get', { fresh: '0' });
  if (sid !== ubus.getSessionId()) throw new Error('登录会话已变更');
  const available = supportedBands(current);
  if (bands.some(b => !available.includes(b.replace(/^b/i, 'B').replace(/^n/i, 'n')))) throw new Error('基带未确认支持所选频段');
  const changes = requestedBands(bands, current);
  if (!changes.length) return false;
  try {
    return await submitLocks(changes);
  } catch (err) {
    if (sid !== ubus.getSessionId()) throw err;
    let actual;
    try {
      actual = lockedBands(await ubus.call('mu300dash', 'lock_get', { fresh: '1' }));
    } catch (readError) {
      throw new Error(err.message + '。回读频段失败：' + readError.message, { cause: err });
    }
    throw new Error(err.message + '，当前频段：' + (actual ? actual.join(', ') || '自动' : '未知'), { cause: err });
  }
}

export function supportedBands(data) {
  return ['nr', 'lte'].flatMap(kind => {
    const prefix = kind === 'nr' ? 'n' : 'B';
    const raw = data.caps?.[kind] ?? data['supported_' + kind] ?? '';
    return String(raw).split(',').map(x => x.trim().replace(/^[nb]/i, ''))
      .filter(x => /^[1-9]\d{0,2}$/.test(x)).filter(x => kind !== 'nr' || x !== '6').map(x => prefix + x);
  });
}
