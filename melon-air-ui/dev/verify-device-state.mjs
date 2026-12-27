// Run with node --test. These fixtures never connect to a router.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { forwardingParams, activePreset } from '../www/melon-air/js/forwarding.js';
import { ViewCache, simChanged } from '../www/melon-air/js/view-cache.js';
import { trafficSummary } from '../www/melon-air/js/traffic.js';
import { ubus } from '../www/melon-air/js/ubus.js';
import { readHotspot, radioChanges, applyWireless, wifiAction, allowedChannels } from '../www/melon-air/js/wireless.js';
import { lockMode, lockedBands, bandChanges, requestedBands, submitLocks, submitRequestedBands } from '../www/melon-air/js/cellular-lock.js';

test('device refusals fail single and batched reads even on successful JSON-RPC transport', async t => {
  const original = ubus._sid;
  ubus._sid = 'mock';
  t.after(() => { ubus._sid = original; });
  const reply = ({ id }) => ({ id, result: [0, { ok: 0, error: 'rejected' }] });
  t.mock.method(ubus, '_post', async input => Array.isArray(input) ? input.map(reply) : reply(input));
  await assert.rejects(ubus.call('mu300dash', 'led_set'), /rejected/);
  const [item] = await ubus.batch([['mu300vpn', 'status']]);
  assert.equal(item.ok, false);
  assert.equal(item.error.message, 'rejected');
});

test('UCI empty success and read-only payloads without ok are valid', () => {
  assert.deepEqual(ubus._unwrapResult({ result: [0] }, 'uci', 'commit'), {});
  assert.deepEqual(ubus._unwrapResult({ result: [0, { uptime: 0 }] }, 'mu300dash', 'sysinfo'), { uptime: 0 });
});

test('Mihomo HTTP errors are not reported as successful writes', () => {
  assert.throws(() => ubus._unwrapResult({ result: [0, { ok: 1, status: 403 }] }, 'melonair', 'mihomo_api'), /403/);
});

test('queued and running lock jobs are pending, failed jobs surface the device error', () => {
  const job = state => ubus._unwrapResult({ result: [0, { state, ok: 0, error: 'refused' }] }, 'mu300dash', 'lock_job');
  assert.equal(job('queued').state, 'queued');
  assert.equal(job('running').state, 'running');
  assert.throws(() => job('error'), /refused/);
});

test('an AP without a matching radio cannot inherit radio0', async t => {
  t.mock.method(ubus, 'call', async () => ({ values: {
    radio0: { '.type': 'wifi-device', band: '5g' },
    hotspot: { '.type': 'wifi-iface', device: 'missing', mode: 'ap' }
  } }));
  await assert.rejects(readHotspot(), /无线设备/);
});

test('missing radio and AP settings stay unconfigured, never implicitly select CN or 149', async t => {
  t.mock.method(ubus, 'call', async () => ({ values: {
    radio1: { '.type': 'wifi-device' }, ap: { '.type': 'wifi-iface', mode: 'ap', device: 'radio1' }
  } }));
  const current = await readHotspot();
  for (const field of ['country', 'channel', 'ssid', 'band']) assert.equal(current[field], '');
  assert.throws(() => radioChanges(current, current), /国家码/);
});

test('a radio patch preserves unrelated fields and rejects a mismatched channel', () => {
  const old = { band: '5g', country: 'DE', channel: '40' };
  assert.deepEqual(radioChanges(old, old), {});
  assert.deepEqual(radioChanges(old, { ...old, country: 'CN' }), { country: 'CN' });
  assert.throws(() => radioChanges(old, { ...old, band: '2g' }), /信道/);
  assert.throws(() => radioChanges(old, { ...old, channel: '' }), /信道/);
  assert.deepEqual(radioChanges(old, { ...old, band: '2g', channel: '6' }), { band: '2g', channel: '6', htmode: 'HT20' });
});

test('write only dirty UCI sections and stop immediately on failed set', async t => {
  const calls = [];
  t.mock.method(ubus, 'call', async (_object, method, params) => {
    calls.push([method, params.section]);
    if (method === 'changes') return { changes: {} };
    if (method === 'set') throw new Error('write refused');
  });
  assert.equal(await applyWireless({ radio: {}, ap: {} }), false);
  await assert.rejects(applyWireless({ radio: {}, ap: { ssid: 'Renamed' } }), /write refused/);
  assert.deepEqual(calls, [['changes', undefined], ['set', 'ap'], ['revert', undefined]]);
});

test('unknown modes, empty locks and missing locks are distinct', () => {
  assert.equal(lockMode({ label: 'auto' }), 'auto');
  assert.equal(lockMode('nr_sa'), 'sa');
  assert.equal(lockMode('other'), '');
  assert.deepEqual(lockedBands({ nr: { locked: '' }, lte: { locked: '' } }), []);
  assert.equal(lockedBands({}), null);
});

test('lock changes use one numeric list per changed family', () => {
  const original = lockedBands({ nr: { locked: '41,78' }, lte: { locked: '1,3' } });
  assert.deepEqual(bandChanges(['n78', 'B3', 'B1'], original), [{ kind: 'nr', val: '78' }]);
  assert.deepEqual(bandChanges(['B1', 'B3'], original), [{ kind: 'nr', val: '' }]);
});

test('nested counters retain zeros and never treat clock sync as the reset day', () => {
  const t = trafficSummary({ cap: { bytes: 512, warn: 90, remaining: 0 },
    cycle: { used: 512 }, today: { rx: 0, tx: 0 }, clock: 1, reset_day: 31 });
  assert.deepEqual(t, { cap: 512, cut: null, warn: 90, remaining: 0, used: 512, today: 0, day: 31 });
  assert.equal(trafficSummary({ clock: 1 }).day, undefined);
  assert.equal(trafficSummary({}).cap, null);
});

test('a provider preset sets a transport format without overwriting filters or target settings', () => {
  const data = { allow: 'fixture', email: 1, sms: 0, template: 'original', webhook_url_hint: 'masked', timeout: 20 };
  const params = forwardingParams(data, { enabled: '1', calls: '0', preset: 'bark', template: '{}' });
  assert.equal(params.webhook_format, 'json');
  assert.equal(params.webhook_body, '{}');
  assert.equal(params.template, 'original');
  assert.equal(params.allow, data.allow);
  assert.equal(params.email, '1');
  assert.equal(params.sms, '0');
  assert.equal(params.timeout, '20');
  assert.equal('webhook_url' in params, false);
  assert.equal('webhook_url_hint' in params, false);
});

test('preserve an existing second target and custom format when editing Telegram', () => {
  const params = forwardingParams({ webhook: 1, telegram: 1, webhook_format: 'form', webhook_body: 'field=1' },
    { enabled: '1', calls: '0', preset: 'telegram', template: 'message' });
  assert.equal(params.webhook, '1');
  assert.equal(params.webhook_format, 'form');
  assert.equal(params.webhook_body, 'field=1');
  assert.equal(params.template, 'message');
});

test('a partial approval status cannot replace the cached queue', () => {
  assert.throws(() => ubus._unwrapResult({ result: [0, { ok: 1, pending: [] }] }, 'melonair', 'portal_status'), /审批状态/);
});

const testRadio = { band: '5g', country: 'CN', channel: '36', htmode: 'HE80' };

test('F50 channels enforce hardware, country and width limits even for AI', () => {
  for (const channel of ['37', '52', '100', '165', '036', '']) {
    assert.throws(() => wifiAction(testRadio, { channel }), /信道/);
  }
  assert.deepEqual(allowedChannels('5g', 'JP', 'HE80'), ['36', '40', '44', '48']);
  assert.ok(allowedChannels('5g', 'CN', 'VHT20').includes('165'));
  assert.ok(!allowedChannels('5g', 'ID', 'VHT20').includes('165'));
  assert.throws(() => radioChanges(testRadio, { ...testRadio, country: 'AM', channel: 'auto' }), /信道/);
  assert.throws(() => radioChanges(testRadio, { country: 'US', band: '2g', channel: '12' }), /信道/);
  assert.deepEqual(radioChanges({ ...testRadio, channels: '36 149' }, { ...testRadio, country: 'JP' }),
    { country: 'JP', channels: '36 40 44 48' });
  assert.throws(() => wifiAction(testRadio, { band: '2g' }), /同时指定/);
  assert.deepEqual(wifiAction(testRadio, { band: '2g', channel: '6' }), { band: '2g', channel: '6', htmode: 'HT20' });
  assert.equal(wifiAction({ ...testRadio, channel: 'auto' }, { band: '2g' }).band, '2g');
});

const patch = { radio: { country: 'CN' }, ap: { ssid: 'New' } };

function transaction(t, override = {}) {
  const calls = [];
  let time = 0;
  t.mock.method(Date, 'now', () => time);
  t.mock.method(globalThis, 'setTimeout', (resolve, ms) => { time += ms; resolve(); });
  t.mock.method(ubus, 'call', async (object, method, params) => {
    calls.push(method);
    if (method === 'commit') assert.fail('commit loses the old configuration');
    if (method === 'apply') assert.deepEqual(params, { rollback: true, timeout: 45 });
    if (override[method]) return override[method](params);
    if (method === 'changes') return { changes: {} };
    if (method === 'get') return { values: {
      radio: { '.type': 'wifi-device', ...testRadio },
      ap: { '.type': 'wifi-iface', mode: 'ap', device: 'radio', ssid: 'New' }
    } };
    if (method === 'get_status') return { status: 'ENABLED', ssid: 'New', channel: 36 };
    return {};
  });
  return calls;
}

test('a pre-existing network delta prevents all wireless writes and cleanup', async t => {
  const calls = transaction(t, { changes: () => ({ changes: { network: [['set']] } }) });
  await assert.rejects(applyWireless(patch), /未提交/);
  assert.deepEqual(calls, ['changes']);
});

test('a failed second set reverts the patch without applying it', async t => {
  const calls = transaction(t, { set: ({ section }) => { if (section === 'ap') throw new Error('set failed'); } });
  await assert.rejects(applyWireless(patch), /set failed/);
  assert.deepEqual(calls, ['changes', 'set', 'set', 'revert']);
});

test('rejected apply reverts staging without rolling back a foreign snapshot', async t => {
  const calls = transaction(t, { apply: () => { throw new Error('busy'); } });
  await assert.rejects(applyWireless(patch), /busy/);
  assert.deepEqual(calls.slice(-2), ['apply', 'revert']);
});

test('readback mismatch rolls back and then clears restored deltas', async t => {
  const calls = transaction(t, { get: () => ({ values: { radio: { country: 'US' } } }) });
  await assert.rejects(applyWireless(patch), /回读不一致/);
  assert.deepEqual(calls.slice(-3), ['get', 'rollback', 'revert']);
});

test('old AP or disabled hostapd cannot confirm a changed hotspot', async t => {
  let count = 0;
  const calls = transaction(t, { get_status: () => (++count % 2
    ? { status: 'ENABLED', ssid: 'Old', channel: 36 } : { status: 'DISABLED' }) });
  await assert.rejects(applyWireless(patch), /运行状态/);
  assert.equal(calls.includes('confirm'), false);
  assert.deepEqual(calls.slice(-2), ['rollback', 'revert']);
});

test('AP restart must settle twice before confirmation', async t => {
  let count = 0;
  const calls = transaction(t, { get_status: () => {
    if (++count === 2) throw new Error('restarting');
    return { status: 'ENABLED', ssid: 'New', channel: 36 };
  } });
  assert.equal(await applyWireless(patch), true);
  assert.equal(count, 4);
  assert.equal(calls.at(-1), 'confirm');
});

test('failed confirmation triggers rollback, cleanup failure stays visible', async t => {
  const calls = transaction(t, {
    confirm: () => { throw new Error('unconfirmed'); },
    revert: () => { throw new Error('busy'); }
  });
  await assert.rejects(applyWireless(patch), /unconfirmed.*恢复未确认.*busy/);
  assert.deepEqual(calls.slice(-3), ['confirm', 'rollback', 'revert']);
});

test('disabled radio and cleared MAC list do not require a live AP or an empty UCI list', async t => {
  const calls = transaction(t, { get: () => ({ values: {
    radio: { '.type': 'wifi-device', disabled: '1' },
    ap: { '.type': 'wifi-iface', mode: 'ap', device: 'radio' }
  } }) });
  await applyWireless({ ap: { macfilter: '', maclist: [] } });
  assert.deepEqual(calls.slice(-2), ['get', 'confirm']);
});

test('a session change never cleans up with a different SID', async t => {
  let sid = 'first';
  t.mock.method(ubus, 'getSessionId', () => sid);
  const calls = transaction(t, { set: () => { sid = 'second'; } });
  await assert.rejects(applyWireless(patch), /会话已变更/);
  assert.deepEqual(calls, ['changes', 'set']);
});

test('concurrent APN and hotspot saves cannot share UCI staging', async t => {
  const { applyConfig } = await import('../www/melon-air/js/uci-write.js');
  transaction(t);
  const inFlight = applyWireless(patch);
  await assert.rejects(applyConfig('network', { wan: { apn: 'demo' } }), /正在应用/);
  await inFlight;
});

test('AI only updates supplied families, deduplicates bands and requires lock state', () => {
  const locks = { nr: { locked: '78,41' }, lte: { locked: '1,3' } };
  assert.deepEqual(requestedBands(['N78', 'n78'], locks), [{ kind: 'nr', val: '78' }]);
  assert.deepEqual(requestedBands(['b3', 'B1'], locks), []);
  assert.throws(() => requestedBands(['n78'], {}), /锁频状态/);
});

test('a rejected job stops the second family, even after queued or running', async t => {
  const states = ['queued', 'running', 'error'];
  const calls = [];
  t.mock.method(globalThis, 'setTimeout', resolve => resolve());
  t.mock.method(ubus, 'call', async (_, method, params) => {
    calls.push(method);
    if (method === 'sim_profiles') return { pending: false };
    if (method === 'lock_set') return { job: 'lockTest01' };
    assert.equal(params.id, 'lockTest01');
    return { state: states.shift(), error: 'rejected' };
  });
  await assert.rejects(submitLocks([{ kind: 'nr', val: '78' }, { kind: 'lte', val: '1' }]), /rejected/);
  assert.deepEqual(calls, ['sim_profiles', 'lock_set', 'lock_job', 'lock_job', 'lock_job']);
});

test('a dormant Webhook template cannot enable it on email or SMS-only saves', () => {
  const presets = [{ id: 'bark', tpl: 'saved body' }, { id: 'telegram', tpl: 'message' }];
  for (const target of ['email', 'sms']) {
    const config = { [target]: 1, telegram: 0, webhook: 0, webhook_body: 'saved body', webhook_format: 'text',
      telegram_chat: 'fixture', template: 'message', webhook_url_hint: 'hidden' };
    const preset = activePreset(config, presets);
    assert.equal(preset, '');
    const result = forwardingParams(config, { enabled: '1', calls: '1', preset, template: 'ignored' });
    assert.equal(result[target], '1');
    assert.equal(result.webhook, '0');
    assert.equal(result.telegram, '0');
    assert.equal(result.webhook_body, 'saved body');
    assert.equal(result.webhook_format, 'text');
    assert.equal(result.template, 'message');
    assert.equal('webhook_url_hint' in result, false);
  }
});

test('SMS terminal errors retain firmware details', () => {
  assert.throws(() => ubus._unwrapResult({ result: [0, { ok: 0, done: 1, error: 'failed', detail: 'modem busy' }] },
    'mu300dash', 'sms_job'), /failed.*modem busy/);
});

test('auto channel ignores the previous band until the new band is stable', async t => {
  const channels = [36, 36, 6, 6];
  const calls = transaction(t, {
    get: () => ({ values: {
      radio: { '.type': 'wifi-device', band: '2g', channel: 'auto', htmode: 'HT20', country: 'CN' },
      ap: { '.type': 'wifi-iface', mode: 'ap', device: 'radio', ssid: 'Same' }
    } }),
    get_status: () => ({ status: 'ENABLED', ssid: 'Same', channel: channels.shift() })
  });
  await applyWireless({ radio: { band: '2g', htmode: 'HT20' } });
  assert.deepEqual(calls.slice(-5), ['get_status', 'get_status', 'get_status', 'get_status', 'confirm']);
  assert.equal(channels.length, 0);
});

test('AI lock failure retains the modem error when the status refresh also fails', async t => {
  const calls = [];
  t.mock.method(ubus, 'call', async (_, method, params) => {
    calls.push(method);
    if (method === 'sim_profiles') return { pending: false };
    if (method === 'lock_get' && params.fresh === '0') return { caps: { nr: '41,78', lte: '1,3' }, nr: { locked: '' }, lte: { locked: '3' } };
    if (method === 'lock_set') return { job: 'lockTest01' };
    if (method === 'lock_job') throw new Error('modem refused');
    throw new Error('refresh timeout');
  });
  await assert.rejects(submitRequestedBands(['n78']), /modem refused.*refresh timeout/);
  assert.deepEqual(calls, ['lock_get', 'sim_profiles', 'lock_set', 'lock_job', 'lock_get']);
});

test('forwarding omits an unsupported missed-call option but honors explicit zero', () => {
  const cfg = { enabled: 1, telegram: 0, webhook: 0, email: 1, sms: 0 };
  const edits = { enabled: '1', calls: '1', preset: '' };
  assert.equal('calls' in forwardingParams(cfg, edits), false);
  for (const name of ['calls', 'missed_call', 'call_notify']) {
    assert.equal(forwardingParams({ ...cfg, [name]: 0 }, edits).calls, '1');
  }
});
import { generatePassword } from '../www/melon-air/js/password.js';
import { smsBody, smsRecord } from '../www/melon-air/js/sms-record.js';
import { supportedBands } from '../www/melon-air/js/cellular-lock.js';
import { channelAdvice } from '../www/melon-air/js/wireless.js';

test('both password generators always include punctuation, letters of both cases and digits', () => {
  for (const n of [12,16]) for (let i = 0; i < 100; i++) {
    const password = generatePassword(n);
    assert.equal(password.length, n);
    for (const group of [/[A-Z]/, /[a-z]/, /\d/, /[!@#$%&*+?=_-]/]) assert.match(password, group);
    assert.doesNotMatch(password, /[0O1lI]/);
  }
});

test('native message envelope never leaks into preview or erases body delimiters', () => {
  const header = 'id: 000001\ndirection: received\nfrom: 10010\nstatus: unread\ntime: yesterday\nsim index: not on the SIM\npooled: UTC\n---\n';
  const text = '测试\n\n第一行\n---\n第二行';
  assert.equal(smsBody(header + text), text);
  assert.equal(smsBody(header.replaceAll('\n','\r\n') + text), text);
  assert.equal(smsBody(text), text);
  assert.equal(smsBody(header.trim()), '');
  const msg = smsRecord({ dir: 'mo', preview:'已发', text:'id: 123\n---\nhello' });
  assert.equal(msg.dir, 'out');
  assert.equal(msg.text, 'id: 123\n---\nhello');
  assert.equal(smsRecord({ dir:'mt', preview:header + text }).preview, text);
});

test('5 GHz advice compares the whole 80 MHz block, requires observations and excludes unavailable channels', () => {
  const allowed = allowedChannels('5g','CN','VHT80');
  const scan = { band:'5g', channels: allowed.map(channel => ({ channel:+channel, neighbors:0 })) };
  assert.equal(channelAdvice(scan,allowed,'VHT80'),null);
  scan.channels[0].neighbors = 8;
  scan.channels[4].neighbors = 1;
  assert.equal(channelAdvice(scan,allowed,'VHT80').channel,153);
  assert.equal(channelAdvice(scan,allowedChannels('5g','JP','VHT80'),'VHT80').channel,40);
  assert.equal(channelAdvice(scan,allowed,'VHT20').channel,40);
});

test('band availability comes from modem capabilities only', () => {
  assert.deepEqual(supportedBands({caps:{nr:'1,41,78',lte:'1,3,41'}}), ['n1','n41','n78','B1','B3','B41']);
  assert.deepEqual(supportedBands({}), []);
  assert.deepEqual(supportedBands({supported_nr:['n41','n78'],supported_lte:['b1']}),['n41','n78','B1']);
});

test('shared AI and desktop lock writer blocks pending SIM and mismatched card', async t => {
  const calls=[];
  let status={enabled:true,pending:true};
  t.mock.method(ubus,'call',async (_, method) => {
    calls.push(method);
    if (method==='sim_profiles') return status;
    throw Error('unexpected lock write');
  });
  await assert.rejects(submitLocks([{ kind:'reset',val:'auto' }]),/未就绪/);
  status={enabled:true,pending:false,current:{id:'B'}};
  await assert.rejects(submitLocks([{kind:'mode',val:'sa'}],undefined,'A'),/卡已变化/);
  assert.deepEqual(calls,['sim_profiles','sim_profiles']);
});
test('skip n6 without vendor mask and normalize missing or numeric SMS peers',()=>{
  assert.deepEqual(supportedBands({caps:{nr:'6,78'}}),['n78']);
  assert.equal(smsRecord({peer:''}).peer,'未知号码');
  assert.equal(smsRecord({peer:10010}).peer,'10010');
});
test('40 MHz advice includes secondary channel interference',()=>{
  const allowed=['1','2','3','4','5','6','7','8','9','10','11'];
  const scan={band:'2g',channels:allowed.map(channel=>({channel:+channel,neighbors:channel==='1'?1:0}))};
  assert.equal(channelAdvice(scan,allowed,'HT40+').channel,6);
  assert.equal(channelAdvice(scan,allowed,'HT40-').channel,11);
});

test('only the latest read of a view can publish, including after a write or leaving the page', () => {
  const cache = new ViewCache();
  const page = new AbortController();
  const previous = cache.beginRead('portal', page.signal);
  const devices = cache.beginRead('devices', page.signal);
  const latest = cache.beginRead('portal', page.signal);
  assert.equal(previous(), false);
  assert.equal(latest(), true);
  cache.cancelRead('portal');
  assert.equal(latest(), false);
  assert.equal(devices(), true);
  page.abort();
  assert.equal(devices(), false);
  assert.deepEqual(Object.keys(cache), []);
});

test('SIM reset discards the masked view, usage and OTP but keeps device settings', () => {
  const cache = new ViewCache();
  Object.assign(cache, { profiles: {}, usage: {}, smsSummary: {}, ledTimeout: 0, hotspot: { ssid: 'demo' } });
  cache.clearSim();
  assert.deepEqual({ ...cache }, { simPending: true, ledTimeout: 0, hotspot: { ssid: 'demo' } });
  assert.deepEqual(Object.keys(new ViewCache()), []);
});

test('recognize a cold swap, reboot or removal without treating a phone edit as a SIM change', () => {
  const a = { info: { uptime: 45, sim: { present: 1 } }, cell: { ident: { iccid: 'A' } } };
  assert.equal(simChanged(null, a), false);
  assert.equal(simChanged(a, { ...a, cell: { ...a.cell, msisdn: '123' } }), false);
  assert.equal(simChanged(a, { ...a, info: { uptime: 0 } }), true);
  assert.equal(simChanged(a, { ...a, cell: { ident: { iccid: 'B' } } }), true);
  assert.equal(simChanged(a, { ...a, info: { sim: { present: 0 } } }), true);
  assert.equal(simChanged({ info: { sim: { iccid: 'A' } } }, { info: { sim: { iccid: 'B' } } }), true);
});

test('mutations cancel older reads and hold new readers until all writes settle, including failures', async () => {
  const cache = new ViewCache();
  const signal = new AbortController().signal;
  const old = cache.beginRead('devices', signal);
  const other = cache.beginRead('portal', signal);
  const finish = cache.beginWrite('devices');
  assert.equal(old(), false);
  assert.equal(other(), true);
  const failed = cache.write('devices', () => { throw new Error('offline'); });
  let released = false;
  const reader = cache.readAfterWrites('devices', signal).then(current => { released = current(); });
  const leaving = new AbortController();
  const stale = cache.readAfterWrites('devices', leaving.signal);
  leaving.abort();
  await assert.rejects(failed, /offline/);
  assert.equal(released, false);
  finish();
  await reader;
  assert.equal((await stale)(), false);
  assert.equal(released, true);
  assert.equal(cache.pendingWrite('devices'), undefined);
  assert.equal(old(), false);
  assert.equal(cache.beginRead('devices', signal)(), true);
});

test('detect a reboot despite higher uptime, SIM transition without ICCID and stale identity generations', () => {
  const cache = new ViewCache();
  const epoch = cache.epoch;
  assert.equal(cache.observe({boot_id:'one', current:{id:'A'}}), null);
  assert.equal(cache.observe({boot_id:'one', card_id:'A'}), null);
  assert.equal(cache.observe({boot_id:'one', card_id:'B'}), 'swap');
  cache.clearSim();
  assert.notEqual(cache.epoch, epoch);
  assert.equal(cache.observe({boot_id:'two', card_id:'B'}, {uptime:2}, {uptime:60}), 'boot');
  assert.equal(cache.observe({}, {uptime:60}, {uptime:1}), 'boot');
  assert.equal(cache.observe({}, {sim:{present:0}}, {sim:{present:1}}), 'swap');
});
