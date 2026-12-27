import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const backend = new URL('../backend/usr/', import.meta.url);

test('Clash add and refresh pass stdin to stock rpcd and negotiate YAML with curl', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'melon-sub-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const rpcd = join(dir, 'libexec/rpcd');
  const config = join(dir, 'share/melon-air/clash');
  mkdirSync(rpcd, { recursive: true });
  mkdirSync(config, { recursive: true });
  copyFileSync(new URL('libexec/rpcd/melonair', backend), join(rpcd, 'melonair'));
  copyFileSync(new URL('share/melon-air/clash/.curlrc', backend), join(config, '.curlrc'));
  const agents = [];
  const server = createServer((req, res) => {
    agents.push(req.headers['user-agent']);
    res.end('proxies: []');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  // Use the firmware's curl config-from-stdin invocation against loopback only.
  writeFileSync(join(rpcd, 'mu300vpn'), `#!/bin/sh
set -eu
[ "$#" = 2 ] && [ "$1" = call ] || exit 1
printf '%s\\n' "$2"
cat
printf 'url = "http://127.0.0.1:${server.address().port}/"\\n' | curl -fsSL --noproxy '*' -m 3 -K -
`, { mode: 0o700 });
  const acl = JSON.parse(readFileSync(new URL('share/rpcd/acl.d/melon-air.json', backend)));
  for (const [method, params] of [
    ['sub_add', { name: '测试', url: 'https://example.invalid/sub?token=fixture', interval: '24', type: 'mihomo' }],
    ['sub_refresh', { id: 'sub' }],
    ['sub_refresh', { id: 'all' }],
  ]) {
    assert.ok(acl['melon-air'].write.ubus.melonair.includes(method));
    assert.ok(!acl.unauthenticated.write.ubus.melonair.includes(method));
    const child = spawn('sh', [join(rpcd, 'melonair'), 'call', method]);
    const input = JSON.stringify(params) + '\n';
    let output = '';
    child.stdout.on('data', chunk => { output += chunk; });
    child.stdin.end(input);
    assert.equal((await once(child, 'close'))[0], 0);
    assert.equal(output, method + '\n' + input + 'proxies: []');
  }
  assert.deepEqual(agents, Array(3).fill('Clash.Meta/1.18.0'));
});
