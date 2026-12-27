import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, copyFileSync, symlinkSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';

const backend = new URL('../backend/', import.meta.url);
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'air-cards-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function write(name, body) {
    const file = join(dir, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, body, { mode: 0o700 });
  }
  const read = name => readFileSync(join(dir, name), 'utf8').trim();
  const env = { PATH: dir + '/bin:' + process.env.PATH, MELONAIR_SYSROOT: dir, MELONAIR_CONF_DIR: dir + '/config',
    MELONAIR_RUN_DIR: dir + '/run', D: dir, MOCK_PID: String(process.pid) };
  const rpc = join(dir, 'rpcd/melonair');
  write('rpcd/melonair', readFileSync(new URL('usr/libexec/rpcd/melonair', backend), 'utf8').replace(/^export PATH=.*$/m, ''));
  copyFileSync(new URL('usr/libexec/melon-air-sim', backend), join(dir, 'melon-air-sim'));
  const run = (args, input = '') => execFileSync('sh', [rpc, ...args], { env, input, timeout: 15000, encoding: 'utf8' });
  const call = (method, params = {}) => JSON.parse(run(['call', method], JSON.stringify(params)));
  write('bin/sleep', 'exit 0');
  write('bin/sync', 'exit 0');
  write('bin/sha256sum', 'exec shasum -a 256');
  write('bin/ubus', String.raw`
    if [ "$2" = network ]; then echo "$3" >> "$D/reloads"; exit 0; fi
    [ "$2" = mu300dash ] || exit 0
    cat "$D/status"
  `);
  write('bin/uci', String.raw`
    case $2 in
      changes) exit 0 ;;
      get) case $3 in
          network.wan.proto) echo mu300cell ;;
          network.wan.apn) cat "$D/apn" ;;
          network.wan.iccid) cat "$D/bind" ;;
        esac ;;
      batch) cat > "$D/changes"
        for opt in apn iccid; do
          sed -n "s/^set network.wan.$opt='\(.*\)'$/\1/p" "$D/changes" > "$D/$opt"
        done
        cp "$D/iccid" "$D/bind" ;;
    esac
  `);
  write('usr/libexec/unisoc-modem/at', 'echo "+CCID: $(cat "$D/live")"');
  write('usr/libexec/unisoc-modem/lock', `
    if [ "$1" = get ]; then
      if [ "$2" = fresh ] && [ -f "$D/unavailable" ]; then
        echo '{"mode":{"work":"","label":"auto"},"nr":{"raw":"","locked":""},"lte":{"raw":"","locked":""}}'
        exit 0
      fi
      printf '{"mode":{"label":"%s","work":"134"},"nr":{"raw":"553,0,272","locked":"%s"},"lte":{"raw":"0,0,0,0,0","locked":"%s"},"caps":{"nr":"1,5,6,8,28,41,78","lte":"1,3,41"}}' \\
        "$(cat "$D/mode")" "$(cat "$D/nr")" "$(cat "$D/lte")"
    else
      echo "$2" >> "$D/changes-log"
      echo "$3" > "$D/etc/unisoc-modem/lock-state.d/$2"
      echo "$3" > "$D/$2"
    fi
  `);
  write('mode', 'auto'); write('nr', '1,5,8,28,41,78'); write('lte','');
  write('changes-log', '');
  write('usr/libexec/unisoc-modem/ttl', 'echo "TTL=$2" > "$D/etc/mu300/ttl.conf"; echo \'{"ok":1}\'');
  write('opt/mu300/bin/mu300-traffic', `[ "$1" != json ] || echo '{"cycle":{"used":200}}'`);
  write('etc/init.d/mu300-traffic', `echo "$1" >> "$D/service"
    RUN="$D/run/mu300/traffic"
    DISK="$D/etc/mu300/traffic/ledger"
    LIVE="$RUN/ledger"
    case $1 in
      start)
        mkdir -p "$RUN"
        echo "$MOCK_PID" > "$RUN/pid"
        # Same preference and checkpoint order as mu300-traffic run.
        [ -s "$LIVE" ] || { [ -s "$DISK" ] && cp "$DISK" "$LIVE"; }
        if [ -s "$LIVE" ]; then cp "$LIVE" "$DISK"; fi ;;
      stop) rm -f "$RUN/pid" ;;
    esac`);
  write('etc/init.d/melon-air-sim', 'echo "$1" >> "$D/init"');
  write('run/mu300/traffic/pid', String(process.pid));
  write('etc/mu300/traffic/ledger', 'ledger-A');
  write('etc/mu300/traffic/conf', 'CAP=9000\nDAILY=55\nWARN=75\nRESET_DAY=9\nCUT=0\nPLAN=Legacy\n');
  write('etc/mu300/ttl.conf', 'TTL=64');
  write('etc/unisoc-modem/lock-state.d/nr', '78');
  write('apn', 'original');
  write('bind', '');
  function insert(slot, stale = false) {
    const iccid = '8900000000000000000' + slot;
    write('live', iccid);
    if (!stale) write('status', JSON.stringify({ cell: { ident: { iccid }, operator: { name: 'Carrier ' + slot }, msisdn: '1380000000' + slot } }));
  }
  function cold(slot, stale = false) {
    rmSync(join(dir, 'run'), { recursive: true, force: true });
    insert(slot, stale);
  }
  function boot(slot) { cold(slot); run(['sim-boot']); }
  function interrupt(slot, after) {
    const original = read('melon-air-sim');
    assert.ok(original.includes(after));
    write('melon-air-sim', original.replace(after, after + '\n    exit 91'));
    try { assert.throws(() => boot(slot), { status:91 }); }
    finally { write('melon-air-sim',original); }
  }
  insert(1);
  return { dir, read, write, call, insert, cold, boot, interrupt, run };
}

test('SIM migration, A/B/A cold starts, archive settings and identity guards', t => {
  const { read, write, call, insert, boot } = fixture(t);
  const profiles = () => call('sim_profiles');
  const a = profiles().current.id;
  assert.ok(a);
  assert.equal(profiles().enabled, false);
  insert(2, true);
  assert.equal(call('sim_enable', {id:a}).ok, 0);
  insert(1);
  assert.equal(call('sim_enable', {id:a}).ok, 1);
  assert.equal(read('etc/mu300/traffic/ledger'), 'ledger-A');
  assert.equal(profiles().current.plan, 'Legacy');
  assert.equal(call('sim_save', { id:a, alias:'主卡', plan:'Plan A', phone:'13800000003' }).ok, 1);
  assert.equal(call('sim_delete', { id:a }).ok, 0);
  assert.equal(call('sim_delete', { id:'../etc' }).ok, 0);
  boot(2);
  const { current, history } = profiles();
  assert.notEqual(current.id, a);
  assert.equal(current.phone, '13800000002');
  assert.equal(read('apn'), '');
  assert.equal(read('etc/mu300/ttl.conf'), 'TTL=off');
  assert.equal(history[0].alias, '主卡');
  assert.equal(history[0].phone, '13800000003');
  assert.equal(history[0].cap, 9000);
  assert.equal(history[0].nr, '78');
  assert.equal(history[0].used, 200);
  assert.equal(current.operator, 'Carrier 2');
  assert.equal(read('etc/unisoc-modem/lock-state.d/nr'), '');
  assert.equal(call('sim_save', { ...history[0], nr:'79' }).ok, 0);
  assert.equal(call('sim_save', { ...history[0], day:12, alias:'新备注' }).ok, 1);
  assert.equal(read('apn'), '');
  write('etc/mu300/traffic/ledger', 'ledger-B');
  boot(1);
  assert.equal(profiles().current.alias, '新备注');
  assert.equal(read('etc/mu300/traffic/ledger'), 'ledger-A');
  assert.deepEqual(read('etc/mu300/traffic/conf').match(/^RESET_DAY=.*$/gm), ['RESET_DAY=12']);
  assert.match(read('etc/mu300/traffic/conf'), /DAILY=55/);
  assert.equal(read('apn'), 'original');
  assert.equal(read('etc/mu300/ttl.conf'), 'TTL=64');
  assert.equal(read('etc/unisoc-modem/lock-state.d/nr'),'78');
  boot(2);
  assert.equal(read('etc/mu300/traffic/ledger'), 'ledger-B');
  assert.equal(call('sim_delete', {id:a}).ok, 1);
  assert.deepEqual(profiles().history, []);
  write('live', '');
  assert.equal(call('sim_save', {id:current.id}).ok, 0);
});

test('a missing SIM leaves the old ledger untouched and the counter stopped', t => {
  const { read, write, call, boot } = fixture(t);
  const { current } = call('sim_profiles');
  assert.equal(call('sim_enable', { id: current.id }).ok, 1);
  write('bin/sleep', 'exit 0');
  write('usr/libexec/unisoc-modem/at', 'exit 1');
  assert.throws(() => boot(1), { status: 1 });
  const result = call('sim_profiles');
  assert.equal(result.pending, true);
  assert.equal(result.current, null);
  assert.match(result.warning, /未识别到 SIM 卡/);
  assert.equal(read('etc/mu300/traffic/ledger'), 'ledger-A');
  assert.doesNotMatch(read('service'), /^start$/m);
});

test('channel scan reports neighbours, strongest RSSI and live channel, without guessing on failure', t => {
  const { write, call } = fixture(t);
  write('bin/iwinfo', `if [ "$2" = info ]; then echo 'Channel: 36'; exit 0; fi
    echo 'Mode: Master  Channel: 36'
    echo 'Signal: -65 dBm'
    echo 'Mode: Master  Channel: 36'
    echo 'Signal: -51 dBm'`);
  const scan = call('wifi_channel_scan', { iface: 'wlan0' });
  assert.equal(scan.current_channel, 36);
  assert.deepEqual(scan.channels[0], { channel:36, dfs:0, neighbors:2, max_rssi:-51 });
  assert.equal(scan.channels[1].max_rssi, null);
  write('bin/iwinfo', 'exit 1');
  assert.equal(call('wifi_channel_scan', { iface: 'wlan0' }).ok, 0);
});

test('guest portal has no card actions or administrator password grant', () => {
  const acl = JSON.parse(readFileSync(new URL('usr/share/rpcd/acl.d/melon-air.json', backend)));
  assert.doesNotMatch(JSON.stringify(acl.unauthenticated), /sim_|setPassword/);
  assert.ok(acl['melon-air'].read.ubus.melonair.includes('sim_profiles'));
  assert.ok(acl['melon-air'].write.ubus.melonair.includes('sim_enable'));
});

function enrolled(t) {
  const f = fixture(t);
  f.a = f.call('sim_profiles').current.id;
  assert.equal(f.call('sim_enable', {id:f.a}).ok, 1);
  return f;
}

for (const point of [
  'mkdir -p "$ARCHIVE/.new" && write_line "$ARCHIVE/.new/.card" "$ID" &&\n            mv "$ARCHIVE/.new" "$next" || return 1',
  'if [ -n "$old" ]; then mv "$STORE" "$ARCHIVE/$old" || return 1; fi',
  '[ ! -e "$STORE" ] && mv "$next" "$STORE" || return 1'
]) test('A can return after interruption at ' + point.split('\n')[0], t => {
  const { read, boot, interrupt, call, a } = enrolled(t);
  interrupt(2, point);
  boot(1);
  assert.equal(call('sim_profiles').current.id,a);
  assert.equal(read('etc/mu300/traffic/ledger'),'ledger-A');
  boot(2);
  assert.equal(call('sim_profiles').history[0].id,a);
});

test('unowned early writes cannot be flushed into the next disk ledger', t => {
  const {read, write, boot, cold, run, call} = enrolled(t);
  boot(2);
  const b = call('sim_profiles').current.id;
  write('etc/mu300/traffic/ledger','ledger-B');
  boot(1);
  cold(2);
  write('run/mu300/traffic/ledger','ledger-A');
  const before = read('service');
  assert.throws(() => run(['sim-boot']),{status:1});
  assert.equal(read('service'),before);
  assert.equal(read('etc/mu300/traffic.cards/'+b+'/ledger'),'ledger-B');
  assert.match(call('sim_profiles').warning,/内存账本/);
  boot(2);
  assert.equal(read('run/mu300/traffic/ledger'),'ledger-B');
});

test('service restart checks the counter and keeps live usage from the same card', t => {
  const {read,write,run,call} = enrolled(t);
  write('run/mu300/traffic/ledger','newer-A');
  run(['sim-stop']);
  assert.equal(call('sim_profiles').pending,true);
  run(['sim-boot']);
  assert.equal(call('sim_profiles').pending,false);
  assert.equal(read('etc/mu300/traffic/ledger'),'newer-A');
  write('run/mu300/traffic/pid','');
  assert.equal(call('sim_profiles').pending,true);
  run(['sim-boot']);
  assert.equal(read('service').match(/^start$/gm).length,2);
});

test('unmanage and re-enroll must not overwrite an existing archive', t => {
  const {call,run,boot,insert,read,write,a} = enrolled(t);
  boot(2);
  const b = call('sim_profiles').current.id;
  write('etc/mu300/traffic/ledger','ledger-B');
  run(['sim-unmanage']);
  insert(1);
  assert.equal(call('sim_enable',{id:a}).ok,0);
  assert.equal(read('etc/mu300/traffic/.card'),b);
  assert.equal(read('etc/mu300/traffic.cards/'+a+'/ledger'),'ledger-A');
  insert(2);
  assert.equal(call('sim_enable',{id:b}).ok,1);
  boot(1);
  assert.equal(read('etc/mu300/traffic/ledger'),'ledger-A');
});

test('blank modem read fails visibly, manual repair survives a retry and a swap', t => {
  const {read,write,dir,call,boot} = enrolled(t);
  write('unavailable','');
  boot(2);
  const b = call('sim_profiles');
  assert.match(b.warning,/未完全恢复/);
  assert.equal(read('etc/unisoc-modem/lock-state.d/nr'),'78');
  assert.equal(call('sim_apn',{id:b.current.id,apn:'repaired'}).ok,1);
  write('etc/mu300/ttl.conf','TTL=66');
  rmSync(join(dir,'unavailable'));
  boot(2);
  assert.equal(call('sim_profiles').warning,'');
  assert.equal(read('apn'),'repaired');
  assert.equal(read('etc/mu300/ttl.conf'),'TTL=66');
  assert.equal(read('etc/unisoc-modem/lock-state.d/nr'),'');
  boot(1); boot(2);
  assert.equal(read('apn'),'repaired');
  assert.equal(read('etc/mu300/ttl.conf'),'TTL=66');
});

test('the F50 full NR mask, unordered LTE and the same APN on different cards', t => {
  const {read,write,boot,call} = enrolled(t);
  boot(2);
  assert.doesNotMatch(read('changes-log'),/^nr$/m);
  const a=call('sim_profiles').history[0];
  assert.equal(call('sim_save',{...a,nr:'6'}).ok,0);
  assert.equal(call('sim_save',{...a,nr:'',lte:'1,3,41'}).ok,1);
  write('lte','41,1,3');
  write('apn','original');
  write('reloads','');
  boot(1);
  assert.equal(read('reloads'),'reload');
  assert.doesNotMatch(read('changes-log'),/^(nr|lte)$/m);
});

test('stale status cannot enrich the previous card, stale locks recover',t=>{
  const {read,write,dir,call,cold,run,a} = enrolled(t);
  cold(2,true);
  const stale=JSON.parse(read('status'));
  stale.cell.operator.name='New operator';
  write('status',JSON.stringify(stale));
  run(['sim-boot']);
  assert.equal(call('sim_profiles').history[0].operator,'Carrier 1');
  symlinkSync('99999999',join(dir,'run/card-write'));
  assert.equal(call('sim_delete',{id:a}).ok,1);
  assert.equal(existsSync(join(dir,'run/card-write')),false);
});


test('purged metadata can be recreated without losing the native historical ledger',t=>{
  const {read,call,boot,run,dir,a}=enrolled(t);
  boot(2);
  const b=call('sim_profiles').current.id;
  run(['sim-unmanage']);
  rmSync(join(dir,'config'),{recursive:true});
  assert.equal(call('sim_enable',{id:b}).ok,1);
  const archived=call('sim_profiles').history[0];
  assert.equal(archived.id,a);
  assert.equal(call('sim_save',{...archived,mode:'auto',alias:'恢复档案',day:'12'}).ok,1);
  assert.equal(read('etc/mu300/traffic.cards/'+a+'/ledger'),'ledger-A');
  boot(1);
  assert.equal(call('sim_profiles').current.alias,'恢复档案');
  assert.match(read('etc/mu300/traffic/conf'),/RESET_DAY=12/);
});

test('retry stale radio readback after SFUN without issuing another write', t=>{
  const {read,write,boot,call}=enrolled(t);
  boot(2);
  const path='usr/libexec/unisoc-modem/lock';
  write(path, `
    if [ "$1" = apply ] && [ "$2" = nr ]; then echo yes > "$D/stale"; fi
    if [ "$1" = get ] && [ -f "$D/stale" ]; then
      rm "$D/stale"
      echo '{"mode":{"work":"134","label":"auto"},"nr":{"raw":"553,0,272","locked":""},"lte":{"raw":"0","locked":""}}'
      exit 0
    fi
  `+read(path));
  boot(1);
  assert.equal(call('sim_profiles').warning,'');
  assert.equal(read('changes-log').match(/^nr$/gm).length,1);
});

test('brief status carries boot and ready profile IDs only and missing capability cache blocks archived locks', t=>{
  const {call,run,write,boot}=enrolled(t);
  const brief=()=>call('sim_profiles',{brief:'1'});
  write('proc/sys/kernel/random/boot_id','boot-A');
  const profile=call('sim_profiles');
  assert.equal(profile.boot_id,'boot-A');
  assert.deepEqual(brief(),{ok:1,enabled:true,pending:false,boot_id:'boot-A',card_id:profile.current.id});
  boot(2);
  const archived=call('sim_profiles').history[0];
  write('usr/libexec/unisoc-modem/lock',`echo '{"error":"Lock cache unavailable"}'`);
  assert.match(call('sim_save',archived).error,/暂无频段能力缓存/);
  run(['sim-stop']);
  assert.deepEqual(brief(),{ok:1,enabled:true,pending:true,boot_id:'boot-A',card_id:''});
});

test('a radio other than radio0 and a live 2.4 GHz fallback are honored',t=>{
  const {write,call}=fixture(t);
  write('bin/uci', 'case "$3" in wireless.radio1.band) echo 2g;; esac');
  write('bin/iwinfo', 'if [ "$2" = scan ]; then echo "Channel: 6"; fi');
  assert.equal(call('wifi_channel_scan',{radio:'radio1'}).band,'2g');
  write('bin/iwinfo', 'echo "Channel: 6"');
  assert.equal(call('wifi_channel_scan',{radio:'radio2'}).band,'2g');
  assert.equal(call('wifi_channel_scan',{radio:'invalid.radio'}).ok,0);
});

test('F50 S96-only autostart is recognized and restored without creating a K10 hook', t => {
  const {dir, call, read, write, run} = fixture(t);
  const name = 'etc/init.d/mu300-traffic';
  write(name, `case "$1" in
    enabled) exit 1 ;;
    disable) rm "$D/etc/rc.d/S96mu300-traffic"; exit $? ;;
    enable) exit 1 ;;
  esac
` + read(name));
  const id = call('sim_profiles').current.id;
  assert.equal(call('sim_enable', { id }).ok, 0);
  const start = join(dir,'etc/rc.d/S96mu300-traffic');
  mkdirSync(dirname(start),{recursive:true});
  symlinkSync('../init.d/mu300-traffic',start);
  assert.equal(call('sim_enable', { id }).ok, 1);
  assert.equal(existsSync(start),false);
  run(['sim-unmanage']);
  assert.equal(existsSync(start),true);
  assert.equal(existsSync(join(dir,'etc/rc.d/K10mu300-traffic')),false);
});
