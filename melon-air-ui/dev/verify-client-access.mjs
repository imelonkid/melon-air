// Exercise the shipped shell scripts with isolated LAN fixtures. No router access.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const backend = new URL('../backend/', import.meta.url);
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'melon-client-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const stub = (name, script) => writeFileSync(join(dir, name), '#!/bin/sh\n' + script, { mode: 0o700 });
  stub('ip', `cat <<'NEIGH'
192.0.2.1 dev br-lan lladdr 02:00:00:00:00:01 STALE
192.0.2.2 dev br-lan lladdr 02:00:00:00:00:02 STALE
192.0.2.3 dev br-lan lladdr 02:00:00:00:00:03 REACHABLE
192.0.2.4 dev br-lan lladdr 02:00:00:00:00:04 FAILED
192.0.2.6 dev br-lan lladdr 02:00:00:00:00:06 STALE
NEIGH`);
  stub('bridge', `cat <<'FDB'
02:00:00:00:00:01 dev wlan0 master br-lan
02:00:00:00:00:02 dev usb0 self permanent
02:00:00:00:00:03 dev usb0 master br-lan
02:00:00:00:00:06 dev usb0 master br-lan
FDB`);
  stub('iw', `if [ "$#" = 1 ]; then echo 'Interface wlan0'; else echo 'Station 02:00:00:00:00:01 (on wlan0)'; fi`);
  stub('ubus', 'echo "$ACCESS"');
  stub('jsonfilter', 'cat');
  writeFileSync(join(dir, 'leases'), '1000 02:00:00:00:00:05 192.0.2.5 old *\n');
  return {
    PATH: dir + ':/usr/bin:/bin', MELONAIR_CONF_DIR: join(dir, 'conf'),
    MELONAIR_RUN_DIR: join(dir, 'run'), MELONAIR_LEASES_FILE: join(dir, 'leases')
  };
}

test('Wi-Fi association overrides STALE, leases alone are not online', t => {
  const env = fixture(t);
  const script = readFileSync(new URL('usr/libexec/rpcd/melonair', backend), 'utf8')
    .replace(/^export PATH=.*$/m, ''); // use the fixture binaries
  const out = execFileSync('sh', ['-c', script, 'melonair', 'call', 'clients_list'], { env, input: '{}' });
  const { clients } = JSON.parse(out);
  assert.deepEqual(clients.map(c => [c.ip, c.iface, c.online, c.stale]).sort(), [
    ['192.0.2.1', 'wlan0', 1, 0], ['192.0.2.2', 'br-lan', 0, 1],
    ['192.0.2.3', 'usb0', 1, 0], ['192.0.2.5', 'br-lan', 0, 0], ['192.0.2.6', 'usb0', 0, 1]
  ]);
});

test('peer CGI checks access and resolves the HTTP peer only', t => {
  const env = fixture(t);
  const query = overrides => execFileSync('sh', [new URL('www/cgi-bin/melon-air-peer', backend).pathname], {
    encoding: 'utf8', env: { ...env, HTTP_AUTHORIZATION: 'Bearer ' + '1'.repeat(32), ACCESS: 'true',
      REMOTE_ADDR: '192.0.2.1', HTTP_X_FORWARDED_FOR: '192.0.2.3', ...overrides }
  });
  assert.match(query({ HTTP_AUTHORIZATION: '' }), /403 Forbidden/);
  assert.match(query({ HTTP_AUTHORIZATION: '1'.repeat(32) }), /403 Forbidden/);
  assert.match(query({ ACCESS: 'false' }), /403 Forbidden/);
  assert.match(query({}), /"mac":"02:00:00:00:00:01"/);
  for (const REMOTE_ADDR of ['192.0.2.4', '192.0.2.5']) assert.match(query({ REMOTE_ADDR }), /"mac":""/);
});
