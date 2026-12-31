#!/usr/bin/env node
/**
 * Melon-Air Zero-Dependency Mock OpenWrt /ubus Server (Node v20+)
 *
 * Serves static UI files from ../www/melon-air/ at http://127.0.0.1:<port>/
 * and implements a stateful JSON-RPC 2.0 /ubus endpoint matching backend/CONTRACT.md.
 *
 * Usage:
 *   node dev/mock-ubus-server.mjs [--port 8787]
 *   PORT=8787 node dev/mock-ubus-server.mjs
 * Local test login is root / admin. Changes last for this process only.
 */

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const STATIC_ROOT = path.resolve(__dirname, '..', 'www', 'melon-air');

function parsePort() {
  const args = process.argv.slice(2);
  const idx = args.indexOf('--port');
  if (idx !== -1 && args[idx + 1]) {
    const p = Number(args[idx + 1]);
    if (Number.isInteger(p) && p >= 0 && p <= 65535) return p;
  }
  if (process.env.PORT) {
    const p = Number(process.env.PORT);
    if (Number.isInteger(p) && p >= 0 && p <= 65535) return p;
  }
  return 8787;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
};

const ZERO_SESSION = '00000000000000000000000000000000';

// ---------------------------------------------------------------------------
// Stateful Mock OpenWrt Device State
// ---------------------------------------------------------------------------

function createInitialState() {
  const bootTime = Math.floor(Date.now() / 1000) - 18420;
  return {
    bootTime,
    sessions: new Map(), // token -> { username, created, timeout }
    counters: {
      mobileRx: 1482910420,
      mobileTx: 312948120,
      wlanRx: 982312000,
      wlanTx: 215400100,
      usbRx: 412000100,
      usbTx: 98100200,
      brlanRx: 1394312100,
      brlanTx: 313500300,
      wgRx: 84210000,
      wgTx: 32150000,
      tick: 0,
    },
    modem: {
      radioOn: 1,
      dataPaused: 0,
      roamingAllowed: 1,
      mode: '5g_sa',
      bands5g: ['n78', 'n41', 'n1', 'n28'],
      bands4g: ['b1', 'b3', 'b8', 'b41'],
      lockedBands5g: ['n78', 'n41'],
      lockedBands4g: ['b1', 'b3'],
      pciLock: '',
      earfcnLock: '',
      apn: 'ctnet',
      ttlEnabled: 1,
      ttlValue: 64,
      tcpCc: 'bbr',
      simSlot: 0,
      volte: 1,
      vonr: 1,
      operator: '中国电信 5G',
      ip4: '10.142.88.21',
      ip6: '240e:3b2:41a0:8821::1',
      dns: '114.114.114.114, 223.5.5.5',
    },
    traffic: {
      level: 'ok',
      today: 1845493760,        // ~1.72 GB
      used: 46170898432,        // ~43.0 GB
      cap: 107374182400,        // 100 GB
      warn: 80,
      day: 1,
      clock: 1,
    },
    hardware: {
      cpuProfile: 'balanced',
      led: {
        network: 1,
        wifi: 1,
        battery: 1,
        boot: 1,
        timeout: 0,
        thermal: 1,
        network_brightness: 80,
        wifi_brightness: 80,
      },
      usb: {
        role: 'device', net_mode: 'ncm', net_current: 'ncm',
        net_available: 1, net_scope: 'permanent', net_auto: 1,
      },
      power: {
        present: 1,
        capacity: 100,
        status: 'Charging',
        volt: 4210,
        ua: 420000,
        w: 2.3,
        usb: 'PD',
        in_volt: 5000,
        in_ua: 980000,
        in_w: 4.9,
        conf: { PROFILE: 'balanced', CHARGE_TO: '80', SAVER_BELOW: '20' },
      },
      osSlot: 'openwrt',
    },
    uci: {
      wireless: {
        radio0: {
          '.type': 'wifi-device',
          type: 'mac80211',
          band: '5g',
          channel: '36',
          country: 'CN',
          htmode: 'HE80',
          disabled: '0',
        },
        default_radio0: {
          '.type': 'wifi-iface',
          device: 'radio0',
          network: 'lan',
          mode: 'ap',
          ssid: 'Melon-Air-5G',
          encryption: 'psk2',
          key: 'melon2026',
          hidden: '0',
          macfilter: 'deny',
          maclist: ['de:ad:be:ef:00:01'],
        },
      },
      network: {
        wan: {
          '.type': 'interface',
          proto: 'mu300cell',
          apn: 'ctnet',
        },
        wg0: {
          '.type': 'interface',
          proto: 'wireguard',
          addresses: ['10.66.0.50/24'],
          listen_port: '51820',
          endpoint: 'wg.example.com:51820',
          status: 'connected',
          latest_handshake: 18,
          rx_bytes: 84210000,
          tx_bytes: 32150000,
        },
      },
    },
    clients: [
      {
        name: 'MacBook-Pro-M4',
        iface: 'wlan0',
        ip: '192.168.77.10',
        mac: 'a4:83:e7:21:9c:01',
        rx_bps: 4820000,
        tx_bps: 640000,
        limit_mbps: 0,
        bypass: 0,
        signal: -44,
        online: 1,
      },
      {
        name: 'iPhone-16-Pro',
        iface: 'wlan0',
        ip: '192.168.77.11',
        mac: 'f0:18:98:4b:12:aa',
        rx_bps: 1240000,
        tx_bps: 185000,
        limit_mbps: 50,
        bypass: 0,
        signal: -51,
        online: 1,
      },
      {
        name: 'iPad-Air-M2',
        iface: 'wlan0',
        ip: '192.168.77.12',
        mac: '3c:22:fb:88:41:20',
        rx_bps: 320000,
        tx_bps: 48000,
        limit_mbps: 20,
        bypass: 1,
        signal: -58,
        online: 1,
      },
      {
        name: 'USB-Workstation',
        iface: 'usb0',
        ip: '192.168.77.20',
        mac: '02:50:f2:00:01:02',
        rx_bps: 8150000,
        tx_bps: 1120000,
        limit_mbps: 0,
        bypass: 0,
        signal: 0,
        online: 1,
      },
      ...['Idle-Neighbor', 'Old-Lease'].map((name, i) => ({
        name, iface: 'br-lan', ip: '192.168.77.' + (30 + i), mac: '02:50:f2:00:02:0' + i,
        rx_bps: 0, tx_bps: 0, limit_mbps: 0, bypass: 0, signal: null, online: 0, stale: 1 - i
      })),
    ],
    sms: {
      nextId: 6,
      messages: [
        {
          id: '5',
          status: 'unread',
          dir: 'in',
          peer: '1069000188',
          time: '2026-12-27 10:28:15',
          text: '【GitHub】您的安全验证码为 849201，5分钟内有效，请勿泄露给他人。',
        },
        {
          id: '4',
          status: 'unread',
          dir: 'in',
          peer: '10001',
          time: '2026-12-27 09:40:02',
          text: '【中国电信】截至12月27日09时，您本月已使用国内通用流量 43.00GB，剩余 57.00GB，当前套餐余额 128.50 元。回复 CXYE 查余额，回复 CXLL 查流量。',
        },
        {
          id: '3',
          status: 'read',
          dir: 'in',
          peer: '95555',
          time: '2026-12-26 20:15:44',
          text: '【招商银行】您尾号 8812 的信用卡于12月26日消费人民币 68.00 元，当前可用额度 48,200.00 元。',
        },
        {
          id: '2',
          status: 'read',
          dir: 'out',
          peer: '10001',
          time: '2026-12-26 18:01:10',
          text: 'CXLL',
        },
        {
          id: '1',
          status: 'read',
          dir: 'in',
          peer: '1069123400',
          time: '2026-12-25 14:12:09',
          text: '【Cloudflare】Login verification code: 391047. Do not share this code.',
        },
      ],
      forward: {
        enabled: 1,
        webhook: 1, telegram: 0, email: 0, sms: 0,
        webhook_body: '{"title":"Melon Air · {sender}","body":"{text}","group":"MelonAir"}',
        webhook_set: 1,
        webhook_hint: 'https://api.day.app/AbC...9xZ2',
        webhook_url: 'https://api.day.app/AbCdEfGhIjKlMnOpQrSt9xZ2',
        template: '[Melon-Air] {{peer}}: {{text}}',
        missed_call: 1,
        telegram_chat_id: '',
        logs: [
          { time: '2026-12-27 10:28:16', channel: 'bark', peer: '1069000188', status: 'ok', detail: 'HTTP 200 (118ms)' },
          { time: '2026-12-27 09:40:03', channel: 'bark', peer: '10001', status: 'ok', detail: 'HTTP 200 (142ms)' },
          { time: '2026-12-26 20:15:46', channel: 'bark', peer: '95555', status: 'ok', detail: 'HTTP 200 (95ms)' },
        ],
      },
      lastJob: { none: 1 },
    },
    vpn: {
      running: true,
      engine: 'mihomo',
      activeProfile: 'sub-melon-hk',
      killswitch: true,
      exit_ip: '203.104.22.88',
      since: bootTime + 45,
      settings: {
        KILL_SWITCH: '1',
        TAILSCALE: '0',
        IPV6: '1',
        REMOTE_DNS: 'https://1.1.1.1/dns-query',
        BOOTSTRAP_DNS: '223.5.5.5',
        LAN_CIDRS: '192.168.77.0/24',
      },
      subscriptions: [
        {
          id: 'sub-melon-hk',
          name: 'Melon Cloud IEPL',
          host: 'sub.example.com',
          type: 'mihomo',
          interval: 24,
          active: true,
          nodes: 8,
          used_bytes: 88 * 1024 ** 3,
          total_bytes: 200 * 1024 ** 3,
          expire: '2027-06-30',
          updated: '2026-12-27 08:00:00',
        },
        {
          id: 'sub-backup-jp',
          name: 'Sakura BGP Backup',
          host: 'backup.example.com',
          type: 'mihomo',
          interval: 12,
          active: false,
          nodes: 4,
          used_bytes: 12 * 1024 ** 3,
          total_bytes: 100 * 1024 ** 3,
          expire: '2027-03-15',
          updated: '2026-12-26 22:10:00',
        },
      ],
      logs: [
        'time="2026-12-27T10:25:01+08:00" level=info msg="[TUN] listening on utun0 (198.18.0.1/16)"',
        'time="2026-12-27T10:26:12+08:00" level=info msg="[TCP] 192.168.77.10:52104 --> api.github.com:443 match DomainSuffix(github.com) using PROXY[HK 香港 IEPL 01]"',
        'time="2026-12-27T10:27:45+08:00" level=info msg="[TCP] 192.168.77.11:61202 --> api.openai.com:443 match RuleSet(ai) using AI & Dev[JP 东京 BGP 02]"',
        'time="2026-12-27T10:28:30+08:00" level=info msg="[UDP] 192.168.77.12:49811 --> 114.114.114.114:53 match BypassSet using DIRECT"',
      ],
      job: { kind: null, state: null, started: null, log: '', result: null },
    },
    mihomo: {
      proxies: {
        PROXY: {
          name: 'PROXY',
          type: 'Selector',
          now: 'HK 香港 IEPL 01',
          all: [
            'HK 香港 IEPL 01',
            'HK 香港 BGP 02',
            'JP 东京 BGP 02',
            'SG 新加坡 GIA 01',
            'TW 台北 Hinet 01',
            'US 洛杉矶 CN2 01',
            'GB 伦敦 01',
            'KR 首尔 01',
            'DE 法兰克福 01',
          ],
          history: [],
        },
        'AI & Dev': {
          name: 'AI & Dev',
          type: 'Selector',
          now: 'JP 东京 BGP 02',
          all: [
            'JP 东京 BGP 02',
            'SG 新加坡 GIA 01',
            'US 洛杉矶 CN2 01',
            'GB 伦敦 01',
          ],
          history: [],
        },
        Streaming: {
          name: 'Streaming',
          type: 'Selector',
          now: 'TW 台北 Hinet 01',
          all: [
            'TW 台北 Hinet 01',
            'HK 香港 IEPL 01',
            'JP 东京 BGP 02',
            'SG 新加坡 GIA 01',
          ],
          history: [],
        },
        'HK 香港 IEPL 01': { name: 'HK 香港 IEPL 01', type: 'Shadowsocks', udp: true, history: [{ time: '2026-12-27T10:25:00Z', delay: 28 }] },
        'HK 香港 BGP 02': { name: 'HK 香港 BGP 02', type: 'Trojan', udp: true, history: [{ time: '2026-12-27T10:25:00Z', delay: 36 }] },
        'JP 东京 BGP 02': { name: 'JP 东京 BGP 02', type: 'VLESS', udp: true, history: [{ time: '2026-12-27T10:25:00Z', delay: 54 }] },
        'SG 新加坡 GIA 01': { name: 'SG 新加坡 GIA 01', type: 'Trojan', udp: true, history: [{ time: '2026-12-27T10:25:00Z', delay: 62 }] },
        'TW 台北 Hinet 01': { name: 'TW 台北 Hinet 01', type: 'VMess', udp: true, history: [{ time: '2026-12-27T10:25:00Z', delay: 45 }] },
        'US 洛杉矶 CN2 01': { name: 'US 洛杉矶 CN2 01', type: 'VLESS', udp: true, history: [{ time: '2026-12-27T10:25:00Z', delay: 148 }] },
        'GB 伦敦 01': { name: 'GB 伦敦 01', type: 'Shadowsocks', udp: true, history: [{ time: '2026-12-27T10:25:00Z', delay: 196 }] },
        'KR 首尔 01': { name: 'KR 首尔 01', type: 'Hysteria2', udp: true, history: [{ time: '2026-12-27T10:25:00Z', delay: 49 }] },
        'DE 法兰克福 01': { name: 'DE 法兰克福 01', type: 'Hysteria2', udp: true, history: [{ time: '2026-12-27T10:25:00Z', delay: 0 }] },
        DIRECT: { name: 'DIRECT', type: 'Direct', history: [] },
        REJECT: { name: 'REJECT', type: 'Reject', history: [] },
      },
      configs: {
        mode: 'rule',
        'mixed-port': 7890,
        'allow-lan': true,
        ipv6: true,
        'log-level': 'info',
      },
      rules: [
        { type: 'DOMAIN-SUFFIX', payload: 'github.com', proxy: 'PROXY' },
        { type: 'DOMAIN-SUFFIX', payload: 'githubusercontent.com', proxy: 'PROXY' },
        { type: 'DOMAIN-SUFFIX', payload: 'openai.com', proxy: 'AI & Dev' },
        { type: 'DOMAIN-SUFFIX', payload: 'anthropic.com', proxy: 'AI & Dev' },
        { type: 'DOMAIN-SUFFIX', payload: 'googleapis.com', proxy: 'AI & Dev' },
        { type: 'DOMAIN-SUFFIX', payload: 'netflix.com', proxy: 'Streaming' },
        { type: 'DOMAIN-SUFFIX', payload: 'youtube.com', proxy: 'Streaming' },
        { type: 'DOMAIN-SUFFIX', payload: 'googlevideo.com', proxy: 'Streaming' },
        { type: 'DOMAIN-KEYWORD', payload: 'google', proxy: 'PROXY' },
        { type: 'DOMAIN-SUFFIX', payload: 'doubleclick.net', proxy: 'REJECT' },
        { type: 'DOMAIN-SUFFIX', payload: 'adservice.google.com', proxy: 'REJECT' },
        { type: 'DOMAIN-SUFFIX', payload: 'weixin.qq.com', proxy: 'DIRECT' },
        { type: 'DOMAIN-SUFFIX', payload: 'baidu.com', proxy: 'DIRECT' },
        { type: 'DOMAIN-SUFFIX', payload: 'cn', proxy: 'DIRECT' },
        { type: 'IP-CIDR', payload: '192.168.0.0/16', proxy: 'DIRECT' },
        { type: 'GEOIP', payload: 'CN', proxy: 'DIRECT' },
        { type: 'MATCH', payload: '', proxy: 'PROXY' },
      ],
      connections: [
        {
          id: 'conn-1001',
          metadata: {
            network: 'tcp',
            type: 'TUN',
            sourceIP: '192.168.77.10',
            destinationIP: '140.82.121.6',
            sourcePort: '52104',
            destinationPort: '443',
            host: 'api.github.com',
            dnsMode: 'normal',
            processPath: '',
          },
          upload: 184200,
          download: 2480100,
          start: '2026-12-27T10:26:12+08:00',
          chains: ['HK 香港 IEPL 01', 'PROXY'],
          rule: 'DOMAIN-SUFFIX',
          rulePayload: 'github.com',
        },
        {
          id: 'conn-1002',
          metadata: {
            network: 'tcp',
            type: 'TUN',
            sourceIP: '192.168.77.11',
            destinationIP: '104.18.7.192',
            sourcePort: '61202',
            destinationPort: '443',
            host: 'api.openai.com',
            dnsMode: 'normal',
            processPath: '',
          },
          upload: 92400,
          download: 1120400,
          start: '2026-12-27T10:27:45+08:00',
          chains: ['JP 东京 BGP 02', 'AI & Dev'],
          rule: 'DOMAIN-SUFFIX',
          rulePayload: 'openai.com',
        },
        {
          id: 'conn-1003',
          metadata: {
            network: 'tcp',
            type: 'TUN',
            sourceIP: '192.168.77.10',
            destinationIP: '142.250.198.78',
            sourcePort: '53890',
            destinationPort: '443',
            host: 'www.youtube.com',
            dnsMode: 'normal',
            processPath: '',
          },
          upload: 412000,
          download: 18420000,
          start: '2026-12-27T10:24:09+08:00',
          chains: ['TW 台北 Hinet 01', 'Streaming'],
          rule: 'DOMAIN-SUFFIX',
          rulePayload: 'youtube.com',
        },
        {
          id: 'conn-1004',
          metadata: {
            network: 'tcp',
            type: 'TUN',
            sourceIP: '192.168.77.12',
            destinationIP: '101.227.131.20',
            sourcePort: '49811',
            destinationPort: '443',
            host: 'szshort.weixin.qq.com',
            dnsMode: 'normal',
            processPath: '',
          },
          upload: 42100,
          download: 318000,
          start: '2026-12-27T10:28:30+08:00',
          chains: ['DIRECT'],
          rule: 'DOMAIN-SUFFIX',
          rulePayload: 'weixin.qq.com',
        },
      ],
    },
    ai: {
      enabled: 1,
      base_url: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      api_key: 'sk-mock-melonair-9a2f',
    },
    speedtest: {
      running: 0,
      phase: 'idle',
      live_mbps: 0,
      samples: [],
      mode: 'direct',
      rf_tag: '5G SA · n41 · -85 dBm',
      proxy_node: '🇯🇵 日本 02',
      started_at: 0,
      history: [
        {
          ts: nowSec() - 3600,
          mode: 'both',
          rf_tag: '5G SA · n41 · -85 dBm',
          proxy_node: '🇯🇵 日本 02',
          direct: { ping_ms: 21.4, jitter_ms: 2.8, dl_mbps: 368.5, ul_mbps: 62.4, server: '国内 5G 直连源' },
          proxy: { ping_ms: 48.3, jitter_ms: 5.1, dl_mbps: 146.2, ul_mbps: 34.8, server: 'speed.cloudflare.com' },
        },
      ],
    },
    events: [
      { ts: nowSec() - 300, type: 'system', msg: 'Melon-Air v2.1 initialized (5G SA n78)' },
      { ts: nowSec() - 120, type: 'clash', msg: 'Mihomo core online on utun0' },
    ],
    portal: {
      enabled: 1,
      portal_url: 'http://192.168.77.1/melon-air/portal.html',
      exempted_ifaces: ['usb0'],
      exempted_macs: ['a4:83:e7:21:9c:01'],
      pending: [
        {
          mac: 'cc:22:33:44:55:66',
          ip: '192.168.77.66',
          name: '小明的 iPhone',
          note: '借连一下 Wi-Fi',
          ts: nowSec() - 95,
        },
      ],
      approved: [
        {
          mac: 'f0:18:98:4b:12:aa',
          ip: '192.168.77.11',
          name: 'iPhone-16-Pro',
          limit_mbps: 50,
          bypass: 0,
          expires_at: 0,
          approved_at: nowSec() - 7200,
        },
      ],
      rejected: [],
      lastGuestMac: 'ee:11:22:33:44:88',
      lastGuestIp: '192.168.77.88',
    },
    atHistory: [
      { ts: 1735260000, cmd: 'AT+CSQ', reply: '+CSQ: 28,99\nOK' },
      { ts: 1735260050, cmd: 'AT+COPS?', reply: '+COPS: 0,0,"CHN-CT",12\nOK' },
    ],
  };
}

const state = createInitialState();

function maskKey(key) {
  if (!key) return '';
  if (key.length <= 8) return '***';
  return `${key.slice(0, 3)}...${key.slice(-4)}`;
}

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function tickCounters() {
  state.counters.tick += 1;
  const t = state.counters.tick;
  const wave = Math.sin(t * 0.6) * 0.5 + 0.5;
  const dlDelta = Math.round(1200000 + wave * 6800000);
  const ulDelta = Math.round(220000 + wave * 1200000);
  state.counters.mobileRx += dlDelta;
  state.counters.mobileTx += ulDelta;
  state.counters.wlanRx += Math.round(dlDelta * 0.72);
  state.counters.wlanTx += Math.round(ulDelta * 0.72);
  state.counters.usbRx += Math.round(dlDelta * 0.28);
  state.counters.usbTx += Math.round(ulDelta * 0.28);
  state.counters.brlanRx += dlDelta;
  state.counters.brlanTx += ulDelta;
  state.counters.wgRx += Math.round(dlDelta * 0.15);
  state.counters.wgTx += Math.round(ulDelta * 0.15);
  for (const c of state.clients) {
    if (!c.online) continue;
    const jitter = 0.85 + ((t * 17 + c.ip.length * 7) % 30) / 100;
    c.rx_bps = Math.max(12000, Math.round(c.rx_bps * 0.7 + 1500000 * jitter * 0.3));
    c.tx_bps = Math.max(4000, Math.round(c.tx_bps * 0.7 + 260000 * jitter * 0.3));
  }
}

function buildSysinfo() {
  tickCounters();
  const ts = nowSec();
  const uptime = ts - state.bootTime;
  const r0 = state.uci.wireless.radio0;
  const ap = state.uci.wireless.default_radio0;
  const wifiClients = state.clients
    .filter((c) => c.online && c.iface.startsWith('wlan'))
    .map((c) => ({
      mac: c.mac,
      host: c.name,
      ip: c.ip,
      signal: c.signal,
      tx: '866.7 MBit/s',
      rx: '866.7 MBit/s',
      conn: String(1200 + state.counters.tick * 5),
    }));

  return {
    ts,
    uptime,
    host: 'Melon-Air',
    model: 'ZTE F50',
    fw: 'v2026.10.27',
    kernel: '5.15.167',
    cpu: {
      n: 8,
      total: 100000 + state.counters.tick * 800,
      idle: 82000 + state.counters.tick * 660,
      freqs: [1800000, 1800000, 1800000, 1800000, 2000000, 2000000, 2000000, 2000000],
      usage_pct: 18 + (state.counters.tick % 9),
    },
    mem: { total_kb: 4096000, avail_kb: 2480000 },
    storage: { total_kb: 16000000, used_kb: 3120000, avail_kb: 12880000 },
    temps: { soc: 41.8, cpu: 42.4, modem: 40.6, board: 37.5, hottest: 42.4 },
    power: {
      present: state.hardware.power.present,
      capacity: state.hardware.power.capacity,
      status: state.hardware.power.status,
      volt: state.hardware.power.volt,
      ua: state.hardware.power.ua,
      w: state.hardware.power.w,
      usb: state.hardware.power.usb,
      in_volt: state.hardware.power.in_volt,
      in_ua: state.hardware.power.in_ua,
      in_w: state.hardware.power.in_w,
    },
    net: {
      mobile: { rx: state.counters.mobileRx, tx: state.counters.mobileTx, up: state.modem.radioOn && !state.modem.dataPaused ? 1 : 0 },
      sipa_eth0: { rx: state.counters.mobileRx, tx: state.counters.mobileTx, up: state.modem.radioOn && !state.modem.dataPaused ? 1 : 0 },
      brlan: { rx: state.counters.brlanRx, tx: state.counters.brlanTx, up: 1 },
      wlan0: { rx: state.counters.wlanRx, tx: state.counters.wlanTx, up: r0.disabled === '0' ? 1 : 0 },
      usb0: { rx: state.counters.usbRx, tx: state.counters.usbTx, up: 1 },
    },
    usblink: { role: 'device', speed: 'super-speed', mbps: 5000, max: 'super-speed-plus', max_mbps: 10000 },
    data_device: 'sipa_eth0',
    sim: { slot: state.modem.simSlot, present: 1, iccid: '89861124001234567890', operator: state.modem.operator },
    traffic: {
      level: state.traffic.level,
      today: state.traffic.today,
      used: state.traffic.used,
      cap: state.traffic.cap,
      warn: state.traffic.warn,
      day: state.traffic.day,
      clock: state.traffic.clock,
      remaining: Math.max(0, state.traffic.cap - state.traffic.used),
      yearly: null,
    },
    wan: {
      up: state.modem.radioOn && !state.modem.dataPaused ? 1 : 0,
      uptime: Math.max(0, uptime - 30),
      proto: 'mu300cell',
      apn: state.modem.apn,
      ip4: state.modem.ip4,
      ip6: state.modem.ip6,
      dns: state.modem.dns,
      roaming: { allowed: state.modem.roamingAllowed, held: 0 },
    },
    wifi: {
      up: r0.disabled === '0' ? 1 : 0,
      ssid: ap.ssid,
      channel: r0.channel,
      band: r0.band,
      width: r0.htmode,
      country: r0.country,
      enc: ap.encryption,
      hidden: Number(ap.hidden || 0),
      hostapd: r0.disabled === '0' ? 1 : 0,
      clients: wifiClients,
      clients_n: wifiClients.length,
    },
    lan: {
      leases: state.clients.length,
      ip: '192.168.77.1',
      list: state.clients.map((c) => ({ host: c.name, ip: c.ip, mac: c.mac, left: 42800 })),
    },
    modem: {
      alive: 1,
      atd: 1,
      data_paused: state.modem.dataPaused,
      sim_state: 'ready',
    },
    capabilities: { vpn: 1, dualboot: 1, bootlock: 0 },
    update: '',
    conns: 142,
    vpn: {
      enabled: state.vpn.running ? 1 : 0,
      engine: state.vpn.engine,
      up: state.vpn.running ? 1 : 0,
      orphaned: 0,
    },
  };
}

function buildSig() {
  const ts = nowSec();
  return {
    ts,
    cfun: state.modem.radioOn ? 1 : 0,
    reg: { stat: 1, tac: '4A21', ci: '018C4A02', act: state.modem.mode.startsWith('5g') ? 12 : 7 },
    reg5g: { stat: 1, tac: '4A21', ci: '018C4A02', act: 12 },
    sig_src: state.modem.mode.startsWith('5g') ? 'nr' : 'lte',
    sig: {
      rsrp: -82,
      rsrq: -9,
      sinr: 19,
      pci: 312,
      band: state.modem.mode.startsWith('5g') ? 'n78' : 'B3',
      earfcn: state.modem.mode.startsWith('5g') ? 627264 : 1850,
      bw: '100MHz',
    },
    nr: { rsrp: -82, rsrq: -9, sinr: 19, pci: 312, band: 'n78', arfcn: 627264 },
    lte: { rsrp: -89, rsrq: -10, sinr: 14, pci: 108, band: 'B3', earfcn: 1850 },
  };
}

function buildCell() {
  const sig = buildSig();
  return {
    ...sig,
    operator: state.modem.operator,
    qos: { dl_mbps: 500, ul_mbps: 100 },
    neigh: [
      { rat: 'NR', serving: 1, pci: 312, arfcn: 627264, earfcn: 627264, band: 'n78', rsrp: -82, rsrq: -9, sinr: 19 },
      { rat: 'NR', serving: 0, pci: 418, arfcn: 504990, earfcn: 504990, band: 'n41', rsrp: -91, rsrq: -11, sinr: 13 },
      { rat: 'NR', serving: 0, pci: 205, arfcn: 428000, earfcn: 428000, band: 'n1', rsrp: -96, rsrq: -12, sinr: 9 },
      { rat: 'LTE', serving: 0, pci: 108, arfcn: 1850, earfcn: 1850, band: 'B3', rsrp: -89, rsrq: -10, sinr: 14 },
      { rat: 'LTE', serving: 0, pci: 74, arfcn: 100, earfcn: 100, band: 'B1', rsrp: -101, rsrq: -13, sinr: 6 },
    ],
    ident: {
      mfg: 'ZTE',
      model: 'F50',
      fw: 'v2026.10.27',
      imei: '864291060123456',
      imei1: '864291060123456',
      imei2: '',
      imsi: '460110987654321',
      iccid: '89861124001234567890',
    },
    msisdn: '+8618900005050',
    msisdn_src: 'sim',
    lte_ta: 4,
  };
}

// ---------------------------------------------------------------------------
// Ubus Method Dispatch
// ---------------------------------------------------------------------------

let mockPassword = 'admin';
function handleSession(method, params, sessionToken) {
  if (method === 'login') {
    const username = String(params?.username ?? '');
    const password = String(params?.password ?? '');
    const timeout = Number(params?.timeout || 3600);
    if (username !== 'root' || password !== mockPassword) {
      return { ubusCode: 6 };
    }
    const token = crypto.randomBytes(16).toString('hex');
    state.sessions.set(token, { username, created: nowSec(), timeout });
    return {
      ubusCode: 0,
      payload: {
        ubus_rpc_session: token,
        timeout,
        expires: timeout - 1,
        acls: {
          'access-group': { 'melon-air': ['read', 'write'] },
          ubus: { '*': ['*'] },
        },
        data: { username },
      },
    };
  }
  const sess = state.sessions.get(sessionToken);
  if (!sess) return { rpcError: { code: -32002, message: 'Access denied' } };

  if (method === 'list') {
    const elapsed = nowSec() - sess.created;
    return {
      ubusCode: 0,
      payload: {
        ubus_rpc_session: sessionToken,
        timeout: sess.timeout,
        expires: Math.max(1, sess.timeout - elapsed),
        acls: { ubus: { '*': ['*'] } },
        data: { username: sess.username },
      },
    };
  }
  if (method === 'access') {
    return { ubusCode: 0, payload: { access: true } };
  }
  if (method === 'destroy') {
    state.sessions.delete(sessionToken);
    return { ubusCode: 0, payload: {} };
  }
  return { ubusCode: 4 };
}

function handleMu300dash(method, params = {}) {
  switch (method) {
    case 'sysinfo':
      return { ubusCode: 0, payload: buildSysinfo() };
    case 'status':
      return {
        ubusCode: 0,
        payload: {
          info: buildSysinfo(),
          cell: buildCell(),
          sig: buildSig(),
          cell_age: 2,
          sig_age: 1,
          refreshing: 0,
        },
      };
    case 'signal':
      return { ubusCode: 0, payload: buildSig() };
    case 'act': {
      const op = String(params.op || '');
      const arg = String(params.arg || '');
      if (op === 'radio') state.modem.radioOn = arg === 'off' ? 0 : 1;
      if (op === 'data') state.modem.dataPaused = arg === 'down' || arg === 'off' ? 1 : 0;
      if (op === 'roaming') state.modem.roamingAllowed = arg === 'off' ? 0 : 1;
      if (op === 'wifi') state.uci.wireless.radio0.disabled = arg === 'off' || arg === 'down' ? '1' : '0';
      if (op === 'wifi-country' && arg) state.uci.wireless.radio0.country = arg;
      if (op === 'vpn') state.vpn.running = arg === 'on' || arg === 'start';
      if (op === 'os') state.hardware.osSlot = arg || 'android';
      return { ubusCode: 0, payload: { ok: 1, started: 1, op, arg } };
    }
    case 'at': {
      const cmd = String(params.cmd || 'AT');
      const reply = cmd.toUpperCase() === 'AT+CSQ' ? '+CSQ: 29,99\nOK' : `${cmd}\nOK`;
      state.atHistory.push({ ts: nowSec(), cmd, reply });
      return { ubusCode: 0, payload: { ok: 1, reply } };
    }
    case 'at_job':
      return { ubusCode: 0, payload: { ok: 1, running: 0, done: 1 } };
    case 'at_history':
      return { ubusCode: 0, payload: { ok: 1, history: state.atHistory } };
    case 'ops_log':
      return { ubusCode: 0, payload: { ok: 1, now: '2026-12-27 10:30:00 boot ok', prev: '' } };
    case 'lock_get':
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          mode: { label: state.modem.mode.replace('5g_', '') },
          nr: { locked: state.modem.lockedBands5g.map(b => b.slice(1)).join(',') },
          lte: { locked: state.modem.lockedBands4g.map(b => b.slice(1)).join(',') },
          supported_nr: state.modem.bands5g,
          supported_lte: state.modem.bands4g,
          pci: state.modem.pciLock,
          earfcn: state.modem.earfcnLock,
        },
      };
    case 'lock_set': {
      const kind = String(params.kind || '');
      const val = params.val ?? '';
      if (kind === 'mode' && ['auto', 'auto152', 'sa', 'nsa', '4g'].includes(val)) {
        state.modem.mode = ['sa', 'nsa'].includes(val) ? '5g_' + val : val;
      } else if (['nr', 'lte'].includes(kind) && (!val || /^\d+(,\d+)*$/.test(val))) {
        const key = kind === 'nr' ? 'lockedBands5g' : 'lockedBands4g';
        state.modem[key] = val ? val.split(',').map(n => (kind === 'nr' ? 'n' : 'b') + n) : [];
      } else if (kind === 'cell' && /^(nr|lte):\d+,\d+$/.test(val)) {
        state.modem.pciLock = String(val);
      } else if (kind === 'reset' && val === 'auto') {
        state.modem.mode = 'auto';
        state.modem.lockedBands5g = [];
        state.modem.lockedBands4g = [];
        state.modem.pciLock = '';
        state.modem.earfcnLock = '';
        return { ubusCode: 0, payload: { ok: 1, started: 1 } };
      } else {
        return { ubusCode: 0, payload: { ok: 0, error: 'Invalid lock parameters' } };
      }
      return { ubusCode: 0, payload: { ok: 1, started: 1, job: 'mockLock01' } };
    }
    case 'lock_job':
      return { ubusCode: 0, payload: { ok: 1, state: 'done' } };
    case 'sim_get':
      return { ubusCode: 0, payload: { ok: 1, slot: state.modem.simSlot, present: 1, default: '1' } };
    case 'sim_set':
      if (params.value === '1' || params.value === '2') state.modem.simSlot = Number(params.value) - 1;
      return { ubusCode: 0, payload: { ok: 1, started: 1 } };
    case 'simcard_get':
      return { ubusCode: 0, payload: { ok: 1, radio: state.modem.radioOn, volte: state.modem.volte, vonr: state.modem.vonr } };
    case 'simcard_set':
      if (params.kind === 'volte') state.modem.volte = params.state === 'on' ? 1 : 0;
      if (params.kind === 'vonr') state.modem.vonr = params.state === 'on' ? 1 : 0;
      return { ubusCode: 0, payload: { ok: 1 } };
    case 'power_get':
      return { ubusCode: 0, payload: { ok: 1, ...state.hardware.power } };
    case 'power_set':
      if (params.key && params.value !== undefined) state.hardware.power.conf[params.key] = String(params.value);
      return { ubusCode: 0, payload: { ok: 1 } };
    case 'cpu_get':
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          profile: state.hardware.cpuProfile,
          governor: state.hardware.cpuProfile === 'performance' ? 'performance' : state.hardware.cpuProfile === 'saving' ? 'powersave' : 'schedutil',
          profiles: ['saving', 'balanced', 'performance'],
        },
      };
    case 'cpu_set':
      if (params.profile) state.hardware.cpuProfile = String(params.profile);
      return { ubusCode: 0, payload: { ok: 1, profile: state.hardware.cpuProfile } };
    case 'cpu_tune':
      return { ubusCode: 0, payload: { ok: 1 } };
    case 'ttl_get':
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          enabled: state.modem.ttlEnabled,
          value: state.modem.ttlValue,
          backend: 'nftables',
          offload: 0,
          iface: ['sipa_eth0'],
        },
      };
    case 'ttl_set': {
      const val = String(params.value ?? 'off');
      if (val === 'off' || val === '0') {
        state.modem.ttlEnabled = 0;
      } else {
        state.modem.ttlEnabled = 1;
        state.modem.ttlValue = Number(val) || 64;
      }
      return { ubusCode: 0, payload: { ok: 1, enabled: state.modem.ttlEnabled, value: state.modem.ttlValue } };
    }
    case 'tcp_get':
      return {
        ubusCode: 0,
        payload: { ok: 1, supported: 1, saved: state.modem.tcpCc, current: state.modem.tcpCc, qdisc: 'fq', offered: ['cubic', 'bbr'] },
      };
    case 'tcp_set':
      if (params.value) state.modem.tcpCc = String(params.value);
      return { ubusCode: 0, payload: { ok: 1, current: state.modem.tcpCc } };
    case 'led_get':
      return { ubusCode: 0, payload: { ok: 1, ...state.hardware.led } };
    case 'led_set':
      if (params.key) state.hardware.led[params.key] = params.value === 'off' || params.value === 0 || params.value === '0' ? 0 : (Number(params.value) || 1);
      return { ubusCode: 0, payload: { ok: 1, ...state.hardware.led } };
    case 'traffic_get':
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          cap: { bytes: state.traffic.cap, warn: state.traffic.warn, cut: state.traffic.cut || 0, remaining: Math.max(0, state.traffic.cap - state.traffic.used) },
          cycle: { used: state.traffic.used },
          reset_day: state.traffic.day,
          today: { rx: state.traffic.today, tx: 0 },
        },
      };
    case 'traffic_set': {
      const op = String(params.op || '');
      const val = Number(params.value);
      if (op === 'cut') {
        state.traffic.cut = params.value === 'on' ? 1 : 0;
      } else if (op === 'cap' && Number.isFinite(val)) {
        state.traffic.cap = val;
      } else if (op === 'warn' && Number.isFinite(val)) {
        state.traffic.warn = val;
      } else if (op === 'reset_day' && Number.isFinite(val)) {
        state.traffic.day = val;
      } else if (op === 'used' && Number.isFinite(val)) {
        state.traffic.used = val <= 10000 ? Math.round(val * 1024 ** 3) : val;
      } else if (op === 'clear' && params.value === 'yes') {
        state.traffic.used = 0;
        state.traffic.today = 0;
      }
      return { ubusCode: 0, payload: { ok: 1, ...state.traffic } };
    }
    case 'usb_get':
      return { ubusCode: 0, payload: { ok: 1, ...state.hardware.usb } };
    case 'usb_set':
      if (params.kind !== 'net' || !['once', 'permanent'].includes(params.scope)) {
        return { ubusCode: 0, payload: { ok: 0, error: 'Invalid USB network mode or scope' } };
      }
      Object.assign(state.hardware.usb, { net_mode: params.value, net_scope: params.scope, net_auto: Number(params.auto) });
      return { ubusCode: 0, payload: { ok: 1 } };
    case 'boot_get':
      return { ubusCode: 0, payload: { ok: 1, current: state.hardware.osSlot, dualboot: 1, bootlock: 0 } };
    case 'sms_list': {
      const unread = state.sms.messages.filter((m) => m.status === 'unread').length;
      return {
        ubusCode: 0,
        payload: {
          total: state.sms.messages.length,
          unread,
          page: Number(params.page || 1),
          pages: 1,
          msgs: state.sms.messages.map((m) => ({
            id: m.id,
            status: m.status,
            dir: m.dir === 'out' ? 'mo' : 'mt',
            peer: m.peer,
            time: m.time,
            preview: m.text.slice(0, 60),
          })),
          sim_storage: { store: 'SM', used: state.sms.messages.length, total: 50, at: nowSec() },
        },
      };
    }
    case 'sms_show': {
      const msg = state.sms.messages.find((m) => String(m.id) === String(params.id));
      if (!msg) return { ubusCode: 0, payload: { ok: 0, error: 'Message not found' } };
      const out = msg.dir === 'out';
      const text = ['id: ' + msg.id, 'direction: ' + (out ? 'sent' : 'received'),
        (out ? 'to: ' : 'from: ') + msg.peer, 'status: ' + msg.status,
        'time: ' + msg.time, 'sim index: not on the SIM', '---', msg.text].join('\n');
      if (!out) msg.status = 'read';
      return { ubusCode: 0, payload: { ok: 1, text } };
    }
    case 'sms_send': {
      const num = String(params.num || '').trim();
      const text = String(params.text || '').trim();
      if (!num || !text) return { ubusCode: 0, payload: { ok: 0, error: 'Recipient and message text required' } };
      const id = String(state.sms.nextId++);
      const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
      state.sms.messages.unshift({
        id,
        status: 'read',
        dir: 'out',
        peer: num,
        time: nowStr,
        text,
      });
      state.sms.lastJob = { done: 1, running: 0, ok: 1, reply: '+CMGS: 42\nOK' };
      return { ubusCode: 0, payload: { ok: 1, started: 1, job: 1, limit: 200, id } };
    }
    case 'sms_job':
      return { ubusCode: 0, payload: state.sms.lastJob };
    case 'sms_delete': {
      const id = String(params.id || '');
      if (id === 'all') {
        state.sms.messages = [];
      } else {
        state.sms.messages = state.sms.messages.filter((m) => String(m.id) !== id);
      }
      return { ubusCode: 0, payload: { ok: 1 } };
    }
    case 'sms_sync':
      return { ubusCode: 0, payload: { ok: 1, started: 1 } };
    case 'forward_get':
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          enabled: state.sms.forward.enabled,
          email: state.sms.forward.email, sms: state.sms.forward.sms,
          webhook: state.sms.forward.webhook,
          telegram: state.sms.forward.telegram,
          webhook_format: state.sms.forward.webhook_format || 'json',
          webhook_body: state.sms.forward.webhook_body,
          webhook_url_set: state.sms.forward.webhook_set,
          webhook_url_hint: state.sms.forward.webhook_hint,
          template: state.sms.forward.template,
          calls: state.sms.forward.missed_call,
          telegram_chat: state.sms.forward.telegram_chat_id,
          log: state.sms.forward.logs,
        },
      };
    case 'forward_set': {
      if (params.enabled !== undefined) state.sms.forward.enabled = Number(params.enabled) ? 1 : 0;
      for (const key of ['webhook', 'telegram', 'webhook_format', 'webhook_body', 'email', 'sms']) {
        state.sms.forward[key] = params[key];
      }
      if (params.template !== undefined) state.sms.forward.template = String(params.template);
      state.sms.forward.missed_call = Number(params.calls);
      if (params.telegram_chat !== undefined) state.sms.forward.telegram_chat_id = params.telegram_chat;
      const url = params.webhook_url;
      if (url && typeof url === 'string' && url.trim()) {
        state.sms.forward.webhook_url = url.trim();
        state.sms.forward.webhook_set = 1;
        state.sms.forward.webhook_hint = `${url.trim().slice(0, 22)}...${url.trim().slice(-4)}`;
      }
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          enabled: state.sms.forward.enabled,
          email: state.sms.forward.email, sms: state.sms.forward.sms,
          webhook: state.sms.forward.webhook,
          telegram: state.sms.forward.telegram,
          webhook_format: state.sms.forward.webhook_format || 'json',
          webhook_body: state.sms.forward.webhook_body,
          webhook_url_set: state.sms.forward.webhook_set,
          webhook_url_hint: state.sms.forward.webhook_hint,
          template: state.sms.forward.template,
          calls: state.sms.forward.missed_call,
        },
      };
    }
    case 'forward_test': {
      const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
      state.sms.forward.logs.unshift({
        time: nowStr,
        channel: Number(state.sms.forward.telegram) ? 'telegram' : 'webhook',
        peer: 'TEST',
        status: 'ok',
        detail: 'Test push delivered (HTTP 200)',
      });
      return { ubusCode: 0, payload: { ok: 1, detail: 'Test push delivered' } };
    }
    case 'forward_log_clear':
      state.sms.forward.logs = [];
      return { ubusCode: 0, payload: { ok: 1 } };
    default:
      return { ubusCode: 4 };
  }
}

function handleMu300rates(method) {
  if (method !== 'netdev') return { ubusCode: 4 };
  tickCounters();
  const c = state.counters;
  const data = [
    'Inter-|   Receive                                                |  Transmit',
    ' face |bytes    packets errs drop fifo frame compressed multicast|bytes    packets errs drop fifo colls carrier compressed',
    `sipa_eth0: ${c.mobileRx} 1284120 0 0 0 0 0 0 ${c.mobileTx} 412890 0 0 0 0 0 0`,
    `br-lan: ${c.brlanRx} 1120410 0 0 0 0 0 0 ${c.brlanTx} 398120 0 0 0 0 0 0`,
    `wlan0: ${c.wlanRx} 892140 0 0 0 0 0 0 ${c.wlanTx} 281040 0 0 0 0 0 0`,
    `usb0: ${c.usbRx} 228270 0 0 0 0 0 0 ${c.usbTx} 117080 0 0 0 0 0 0`,
    `wg0: ${c.wgRx} 91020 0 0 0 0 0 0 ${c.wgTx} 42100 0 0 0 0 0 0`,
  ].join('\n');
  return { ubusCode: 0, payload: { data } };
}

function handleMu300vpn(method, params = {}) {
  switch (method) {
    case 'status':
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          installed: 1,
          now: nowSec(),
          since: state.vpn.running ? state.vpn.since : null,
          extra: 1,
          status: {
            running: state.vpn.running,
            engine: state.vpn.engine,
            profile: state.vpn.activeProfile,
            killswitch: state.vpn.killswitch,
            exit_ip: state.vpn.exit_ip,
          },
        },
      };
    case 'profiles':
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          profiles: state.vpn.subscriptions.map((s) => ({
            id: s.profiles?.[0] || s.id,
            name: s.name,
            type: s.type,
            active: s.id === state.vpn.activeProfile,
          })),
        },
      };
    case 'engines':
      return {
        ubusCode: 0,
        payload: { ok: 1, engines: [{ id: 'mihomo', name: 'Mihomo (Clash Meta)', version: 'v1.19.1', installed: true }] },
      };
    case 'subscriptions':
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          subscriptions: state.vpn.subscriptions.map((s) => ({
            ...s,
            active: s.id === state.vpn.activeProfile,
          })),
        },
      };
    case 'settings':
      return { ubusCode: 0, payload: { ok: 1, settings: state.vpn.settings } };
    case 'job':
      return { ubusCode: 0, payload: { ok: 1, job: state.vpn.job } };
    case 'service': {
      const op = String(params.op || '');
      if (op === 'on') { state.vpn.running = true; state.vpn.since = nowSec(); }
      if (op === 'off') { state.vpn.running = false; }
      if (op === 'restart') { state.vpn.running = true; state.vpn.since = nowSec(); }
      return { ubusCode: 0, payload: { ok: 1 } };
    }
    case 'killswitch':
      state.vpn.killswitch = params.value === 'on' || params.value === true || params.value === '1';
      state.vpn.settings.KILL_SWITCH = state.vpn.killswitch ? '1' : '0';
      return { ubusCode: 0, payload: { ok: 1, killswitch: state.vpn.killswitch } };
    case 'use': {
      const id = String(params.id || '');
      const found = state.vpn.subscriptions.find((s) => (s.profiles?.[0] || s.id) === id);
      if (found) {
        state.vpn.activeProfile = found.id;
        for (const s of state.vpn.subscriptions) s.active = s.id === found.id;
      }
      return { ubusCode: 0, payload: { ok: 1, active: state.vpn.activeProfile } };
    }
    case 'profile_add': {
      const id = `profile-${Date.now()}`;
      const name = String(params.name || 'Imported YAML').trim();
      state.vpn.subscriptions.push({
        id,
        name,
        host: params.source === 'url' ? String(params.data).split('/')[2] : '',
        type: String(params.type || 'mihomo'),
        interval: null,
        active: false,
        nodes: 6,
        used_bytes: 0,
        total_bytes: 100 * 1024 ** 3,
        expire: '2027-12-31',
        updated: new Date().toISOString().replace('T', ' ').slice(0, 19),
      });
      state.vpn.job = { kind: 'import-profile', state: 'done', started: nowSec(), log: 'Imported successfully', result: { id } };
      return { ubusCode: 0, payload: { ok: 1, id, name } };
    }
    case 'sub_add': {
      const name = String(params.name || '').trim() || 'New Subscription';
      const url = String(params.url || '').trim();
      const interval = params.interval ?? '';
      if (typeof interval !== 'string' || !/^([1-9][0-9]{0,2})?$/.test(interval)) {
        return { ubusCode: 0, payload: { ok: 0, error: 'The refresh interval is 1 to 999 hours' } };
      }
      if (url.length > 2048 || !/^https:\/\/[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?(\/[!-~]*)?$/.test(url)) {
        return { ubusCode: 0, payload: { ok: 0, error: 'Not an https URL' } };
      }
      const id = `sub-${Date.now()}`;
      const sub = {
        id,
        name,
        profiles: ['profile-' + id],
        host: url.split('/')[2].split(':')[0],
        type: String(params.type || 'mihomo'),
        interval: interval ? Number(interval) : null,
        active: false,
        nodes: 12,
        used_bytes: 5 * 1024 ** 3,
        total_bytes: 500 * 1024 ** 3,
        expire: '2027-12-31',
        updated: new Date().toISOString().replace('T', ' ').slice(0, 19),
      };
      state.vpn.subscriptions.push(sub);
      state.vpn.job = { kind: 'sub-add', state: 'done', started: nowSec(), log: `Fetched ${name} (12 nodes)`, result: null };
      return { ubusCode: 0, payload: { ok: 1, started: 1, kind: 'sub-add' } };
    }
    case 'sub_refresh': {
      const nowStr = new Date().toISOString().replace('T', ' ').slice(0, 19);
      for (const s of state.vpn.subscriptions) {
        if (!params.id || params.id === 'all' || s.id === params.id) s.updated = nowStr;
      }
      state.vpn.job = { kind: 'sub-refresh', state: 'done', started: nowSec(), log: 'Refreshed', result: { ok: 1 } };
      return { ubusCode: 0, payload: { ok: 1, started: 1, kind: 'sub-refresh' } };
    }
    case 'sub_remove':
    case 'profile_remove': {
      const id = String(params.id || '');
      state.vpn.subscriptions = state.vpn.subscriptions.filter((s) => s.id !== id);
      if (state.vpn.activeProfile === id && state.vpn.subscriptions.length > 0) {
        state.vpn.activeProfile = state.vpn.subscriptions[0].id;
        state.vpn.subscriptions[0].active = true;
      }
      return { ubusCode: 0, payload: { ok: 1 } };
    }
    case 'profile_rename': {
      const s = state.vpn.subscriptions.find((x) => x.id === params.id);
      if (s && params.name) s.name = String(params.name);
      return { ubusCode: 0, payload: { ok: 1 } };
    }
    case 'profile_check':
      return { ubusCode: 0, payload: { ok: 1, valid: true } };
    case 'profile_reveal':
      return { ubusCode: 0, payload: { ok: 1, config: 'mixed-port: 7890\nmode: rule\n' } };
    case 'profile_edit':
      return { ubusCode: 0, payload: { ok: 1 } };
    case 'latency':
      return { ubusCode: 0, payload: { ok: 1, latency_ms: 32, google_ms: 38, github_ms: 52, openai_ms: 68 } };
    case 'setting_set':
      if (!['TAILSCALE', 'IPV6', 'REMOTE_DNS', 'BOOTSTRAP_DNS', 'LAN_CIDRS'].includes(params.key)) {
        return { ubusCode: 0, payload: { ok: 0, error: 'Unknown VPN setting' } };
      }
      state.vpn.settings[String(params.key)] = String(params.value ?? '');
      return { ubusCode: 0, payload: { ok: 1 } };
    case 'logs':
      return { ubusCode: 0, payload: { ok: 1, log: state.vpn.logs.join('\n') } };
    default:
      return { ubusCode: 4 };
  }
}

const uciStaging = new Map();
let pendingApply;

function rollbackUci() {
  const { sid, previous, staged, timer } = pendingApply;
  clearTimeout(timer);
  Object.assign(state.uci, previous);
  uciStaging.set(sid, staged);
  pendingApply = null;
}

function handleUci(method, params, sid) {
  const cfgName = params.config;
  const staged = uciStaging.get(sid) || {};
  const ok = { ubusCode: 0, payload: {} };
  if (method === 'changes') {
    const changes = Object.fromEntries(Object.keys(staged).map(k => [k, [['set']]]));
    return { ubusCode: 0, payload: { changes } };
  }
  if (method === 'confirm' || method === 'rollback') {
    if (pendingApply?.sid !== sid) return { ubusCode: 6 };
    if (method === 'rollback') rollbackUci();
    else {
      clearTimeout(pendingApply.timer);
      pendingApply = null;
      if (state.uci.network?.wan?.apn) state.modem.apn = state.uci.network.wan.apn;
    }
    return ok;
  }
  if (method === 'apply') {
    if (pendingApply || !params.rollback) return { ubusCode: 6 };
    if (!Object.keys(staged).length) return { ubusCode: 5 };
    const previous = Object.fromEntries(Object.keys(staged).map(k => [k, state.uci[k]]));
    pendingApply = { sid, previous, staged, timer: setTimeout(rollbackUci, params.timeout * 1000) };
    Object.assign(state.uci, staged);
    uciStaging.delete(sid);
    return ok;
  }
  if (method === 'revert') {
    if (pendingApply) return { ubusCode: 6 };
    delete staged[cfgName];
    return ok;
  }
  if (method === 'get') {
    const cfg = staged[cfgName] || state.uci[cfgName] || {};
    if (params.section) {
      const sec = cfg[params.section];
      if (!sec) return { ubusCode: 4 };
      if (params.option) return { ubusCode: 0, payload: { value: sec[params.option] } };
      return { ubusCode: 0, payload: { values: sec } };
    }
    return { ubusCode: 0, payload: { values: cfg } };
  }
  if (method === 'set' || method === 'delete') {
    if (pendingApply) return { ubusCode: 6 };
    if (!params.section) return { ubusCode: 2 };
    const cfg = staged[cfgName] ??= structuredClone(state.uci[cfgName] || {});
    uciStaging.set(sid, staged);
    const section = cfg[params.section] ??= {};
    if (method === 'delete') delete section[params.option];
    for (const [key, value] of Object.entries(params.values || {})) {
      if (value === '' || (Array.isArray(value) && !value.length)) delete section[key];
      else section[key] = value;
    }
    return ok;
  }
  return { ubusCode: 4 };
}

function handleHostapd(method, params = {}) {
  if (method === 'get_status') {
    const { radio0: radio, default_radio0: ap } = state.uci.wireless;
    return { ubusCode: 0, payload: {
      status: radio.disabled === '1' || ap.disabled === '1' ? 'DISABLED' : 'ENABLED',
      channel: radio.channel === 'auto' ? (radio.band === '2g' ? 6 : 36) : Number(radio.channel),
      ssid: ap.ssid,
    } };
  }
  if (method === 'get_clients') {
    const clients = {};
    for (const c of state.clients) {
      if (c.online && c.iface.startsWith('wlan')) {
        clients[c.mac] = {
          auth: true,
          assoc: true,
          authorized: true,
          signal: c.signal,
          bytes: { rx: c.rx_bps * 60, tx: c.tx_bps * 60 },
          rate: { rx: 866700, tx: 866700 },
        };
      }
    }
    return { ubusCode: 0, payload: { freq: 5180, clients } };
  }
  if (method === 'del_client') {
    const addr = String(params.addr || '').toLowerCase();
    const target = state.clients.find((c) => c.mac.toLowerCase() === addr);
    if (target) target.online = 0;
    return { ubusCode: 0, payload: {} };
  }
  return { ubusCode: 4 };
}

function handleSystem(method) {
  if (method === 'board') {
    return {
      ubusCode: 0,
      payload: {
        kernel: '5.15.167',
        hostname: 'Melon-Air',
        model: 'ZTE F50',
        board_name: 'zte,f50',
        release: { distribution: 'OpenWrt', version: '24.10.0', revision: 'r28427-melon' },
      },
    };
  }
  if (method === 'info') {
    const ts = nowSec();
    return {
      ubusCode: 0,
      payload: {
        localtime: ts,
        uptime: ts - state.bootTime,
        load: [14500, 12800, 11200],
        memory: {
          total: 4096000 * 1024,
          free: 1920000 * 1024,
          shared: 12000 * 1024,
          buffered: 240000 * 1024,
          available: 2480000 * 1024,
        },
      },
    };
  }
  if (method === 'reboot') {
    return { ubusCode: 0, payload: {} };
  }
  return { ubusCode: 4 };
}

function handleNetworkDevice(method, params = {}) {
  if (method !== 'status') return { ubusCode: 4 };
  tickCounters();
  const map = {
    sipa_eth0: {
      up: true, carrier: true, mtu: 1500, macaddr: '02:00:5e:10:00:01',
      statistics: { rx_bytes: state.counters.mobileRx, tx_bytes: state.counters.mobileTx, rx_packets: 1284120, tx_packets: 412890 },
    },
    'br-lan': {
      up: true, carrier: true, mtu: 1500, macaddr: '02:00:5e:10:00:02',
      statistics: { rx_bytes: state.counters.brlanRx, tx_bytes: state.counters.brlanTx, rx_packets: 1120410, tx_packets: 398120 },
    },
    wlan0: {
      up: state.uci.wireless.radio0.disabled === '0', carrier: true, mtu: 1500, macaddr: '02:00:5e:10:00:03',
      statistics: { rx_bytes: state.counters.wlanRx, tx_bytes: state.counters.wlanTx, rx_packets: 892140, tx_packets: 281040 },
    },
    usb0: {
      up: true, carrier: true, mtu: 1500, macaddr: '02:00:5e:10:00:04',
      statistics: { rx_bytes: state.counters.usbRx, tx_bytes: state.counters.usbTx, rx_packets: 228270, tx_packets: 117080 },
    },
    wg0: {
      up: true, carrier: true, mtu: 1420, macaddr: '00:00:00:00:00:00',
      statistics: { rx_bytes: state.counters.wgRx, tx_bytes: state.counters.wgTx, rx_packets: 91020, tx_packets: 42100 },
    },
  };
  if (params.name) {
    return { ubusCode: 0, payload: map[params.name] || map.sipa_eth0 };
  }
  return { ubusCode: 0, payload: map };
}

function handleMihomoApi(params = {}) {
  if (!state.vpn.running) {
    return { ubusCode: 0, payload: { ok: 0, status: 0, error: 'Failed to reach local Mihomo API' } };
  }
  const method = String(params.method || 'GET').toUpperCase();
  const rawPath = String(params.path || '/proxies');
  const [pathname] = rawPath.split('?');

  if (pathname === '/proxies' && method === 'GET') {
    return { ubusCode: 0, payload: { ok: 1, status: 200, data: { proxies: state.mihomo.proxies } } };
  }
  if (pathname === '/traffic' && method === 'GET') {
    tickCounters();
    const wave = Math.sin(state.counters.tick * 0.7) * 0.5 + 0.5;
    return {
      ubusCode: 0,
      payload: {
        ok: 1,
        status: 200,
        data: {
          up: Math.round(180000 + wave * 950000),
          down: Math.round(1100000 + wave * 5400000),
        },
      },
    };
  }
  if (pathname === '/version' && method === 'GET') {
    return { ubusCode: 0, payload: { ok: 1, status: 200, data: { version: 'v1.19.1', meta: true } } };
  }
  if (pathname === '/rules' && method === 'GET') {
    return { ubusCode: 0, payload: { ok: 1, status: 200, data: { rules: state.mihomo.rules } } };
  }
  if (pathname === '/configs') {
    if (method === 'GET') {
      return { ubusCode: 0, payload: { ok: 1, status: 200, data: { ...state.mihomo.configs } } };
    }
    if (method === 'PATCH') {
      let body = params.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      if (body && typeof body === 'object') {
        if (body.mode && ['rule', 'global', 'direct'].includes(String(body.mode).toLowerCase())) {
          state.mihomo.configs.mode = String(body.mode).toLowerCase();
          state.vpn.logs.push(`time="${new Date().toISOString()}" level=info msg="[Config] mode switched to ${state.mihomo.configs.mode}"`);
        }
      }
      return { ubusCode: 0, payload: { ok: 1, status: 204, data: { ...state.mihomo.configs } } };
    }
  }
  if (pathname === '/connections') {
    if (method === 'GET') {
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          status: 200,
          data: {
            downloadTotal: state.counters.mobileRx,
            uploadTotal: state.counters.mobileTx,
            connections: state.mihomo.connections,
          },
        },
      };
    }
    if (method === 'DELETE') {
      state.mihomo.connections = [];
      state.vpn.logs.push(`time="${new Date().toISOString()}" level=info msg="[Connections] all connections closed"`);
      return { ubusCode: 0, payload: { ok: 1, status: 204, data: null } };
    }
  }
  const connMatch = pathname.match(/^\/connections\/([A-Za-z0-9._-]+)$/);
  if (connMatch && method === 'DELETE') {
    const cid = connMatch[1];
    state.mihomo.connections = state.mihomo.connections.filter((c) => c.id !== cid);
    return { ubusCode: 0, payload: { ok: 1, status: 204, data: null } };
  }

  // /proxies/<name>/delay
  const delayMatch = pathname.match(/^\/proxies\/([^/]+)\/delay$/);
  if (delayMatch && method === 'GET') {
    const name = decodeURIComponent(delayMatch[1]);
    const node = state.mihomo.proxies[name];
    if (!node) return { ubusCode: 0, payload: { ok: 0, status: 404, error: 'Proxy not found' } };
    const base = node.history?.[0]?.delay || 65;
    const jitter = ((Date.now() % 13) - 6);
    const delay = Math.max(12, base + jitter);
    node.history = [{ time: new Date().toISOString(), delay }];
    return { ubusCode: 0, payload: { ok: 1, status: 200, data: { delay } } };
  }

  // /proxies/<name>
  const proxyMatch = pathname.match(/^\/proxies\/([^/]+)$/);
  if (proxyMatch) {
    const name = decodeURIComponent(proxyMatch[1]);
    const group = state.mihomo.proxies[name];
    if (!group) return { ubusCode: 0, payload: { ok: 0, status: 404, error: 'Proxy group not found' } };
    if (method === 'GET') {
      return { ubusCode: 0, payload: { ok: 1, status: 200, data: group } };
    }
    if (method === 'PUT') {
      let body = params.body;
      if (typeof body === 'string') {
        try { body = JSON.parse(body); } catch { body = {}; }
      }
      const target = body?.name;
      if (!target || !group.all?.includes(target)) {
        return { ubusCode: 0, payload: { ok: 0, status: 400, error: 'Invalid target node' } };
      }
      group.now = target;
      state.vpn.logs.push(`time="${new Date().toISOString()}" level=info msg="[Selector] ${name} switched to ${target}"`);
      return { ubusCode: 0, payload: { ok: 1, status: 204, data: { now: target } } };
    }
  }

  return { ubusCode: 0, payload: { ok: 0, status: 403, error: `Path not allowlisted: ${rawPath}` } };
}

const cards = {
  enabled: false, pending: false,
  current: { id: 'test-current', alias: '', operator: '中国电信', phone: buildCell().msisdn, plan: '本地测试套餐' },
  history: [{ id: 'test-old', alias: '备用卡', operator: '中国移动', phone: '13800001234', plan: '月度流量包',
    day: 1, warn: 90, cut: 0, cap: 80 * 1024 ** 3, used: 7 * 1024 ** 3, mode: 'auto', ttl: 0, apn: '', nr: '', lte: '' }]
};
function handleMelonair(method, params = {}) {
  if (method === 'sub_list') {
    return {
      ubusCode: 0,
      payload: {
        ok: 1,
        subscriptions: state.vpn.subscriptions.map(s => ({
          ...s,
          profile_id: s.profile_id || (Array.isArray(s.profiles) ? s.profiles[0] : s.id),
          managed: 1,
          has_url: 1,
          user_agent: s.user_agent || 'Clash.Meta/1.18.0'
        }))
      }
    };
  }
  if (method === 'sub_add' || method === 'sub_refresh') return handleMu300vpn(method, params);
  if (method === 'sub_edit') {
    const s = state.vpn.subscriptions.find(x => x.id === params.id);
    if (!s) return { ubusCode: 0, payload: { ok: 0, error: '未找到可编辑的订阅' } };
    if (params.name) s.name = String(params.name).trim();
    if (params.interval !== undefined) s.interval = Number(params.interval) || 0;
    if (params.user_agent !== undefined) s.user_agent = String(params.user_agent).trim() || 'Clash.Meta/1.18.0';
    if (params.url) s.url_hint = String(params.url).replace(/^(https?:\/\/[^/?#]+).*/, '$1/...');
    return { ubusCode: 0, payload: { ok: 1, subscription: { ...s, managed: 1, has_url: 1 } } };
  }
  if (method === 'sub_remove') return handleMu300vpn('sub_remove', params);
  if (method === 'sub_upload_yaml') {
    return handleMu300vpn('profile_add', { source: 'text', data: params.content || '', name: params.name || '本地配置', type: 'mihomo' });
  }
  if (method === 'sim_profiles') {
    const { enabled, pending } = cards;
    return { ubusCode: 0, payload: { ok: 1, boot_id: 'mock-boot', ...(params.brief === '1'
      ? { enabled, pending, card_id: enabled && !pending ? cards.current.id : '' } : cards) } };
  }
  if (['sim_save', 'sim_enable', 'sim_delete', 'sim_apn'].includes(method)) {
    const card = [cards.current, ...cards.history].find(c => c.id === params.id);
    if (!card || (method === 'sim_delete' && card === cards.current)) return { ubusCode: 2 };
    if (method === 'sim_enable') cards.enabled = true;
    if (method === 'sim_save') {
      Object.assign(card, params);
      for (const key of ['cap','day','warn','cut','ttl']) if (key in card) card[key] = Number(card[key]);
    }
    if (method === 'sim_apn') state.uci.network.wan.apn = params.apn;
    if (method === 'sim_delete') cards.history = cards.history.filter(c => c !== card);
    return { ubusCode: 0, payload: { ok: 1 } };
  }
  switch (method) {
    case 'clients_list':
      tickCounters();
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          ts: nowSec(),
          clients: state.clients.map((c) => ({ ...c })),
        },
      };
    case 'client_limit_set': {
      const ip = String(params.ip || '').trim();
      const mac = String(params.mac || '').trim().toLowerCase();
      const limit = Number(params.limit_mbps);
      if (!ip || !Number.isFinite(limit) || limit < 0 || limit > 1000) {
        return { ubusCode: 0, payload: { ok: 0, error: 'Invalid ip or limit_mbps (0..1000)' } };
      }
      const client = state.clients.find((c) => c.ip === ip || (mac && c.mac.toLowerCase() === mac));
      if (client) client.limit_mbps = Math.round(limit);
      return {
        ubusCode: 0,
        payload: { ok: 1, mac: client?.mac || mac, ip, limit_mbps: Math.round(limit), backend: 'tc' },
      };
    }
    case 'client_bypass_set': {
      const ip = String(params.ip || '').trim();
      const bypass = (params.bypass === true || params.bypass === 1 || params.bypass === '1') ? 1 : 0;
      if (!ip) return { ubusCode: 0, payload: { ok: 0, error: 'Invalid ip' } };
      const client = state.clients.find((c) => c.ip === ip);
      if (client) client.bypass = bypass;
      return { ubusCode: 0, payload: { ok: 1, ip, bypass, backend: 'nft' } };
    }
    case 'mihomo_api':
      return handleMihomoApi(params);
    case 'ai_config_get':
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          enabled: state.ai.enabled,
          base_url: state.ai.base_url,
          model: state.ai.model,
          has_key: state.ai.api_key ? 1 : 0,
          key_hint: maskKey(state.ai.api_key),
        },
      };
    case 'ai_config_set': {
      if (params.enabled !== undefined) {
        state.ai.enabled = (params.enabled === true || params.enabled === 1 || params.enabled === '1') ? 1 : 0;
      }
      if (params.base_url !== undefined) {
        const u = String(params.base_url).trim();
        if (u && !u.startsWith('https://')) {
          return { ubusCode: 0, payload: { ok: 0, error: 'base_url must start with https://' } };
        }
        if (u) state.ai.base_url = u;
      }
      if (params.model !== undefined && String(params.model).trim()) {
        state.ai.model = String(params.model).trim();
      }
      if (params.clear_key === '1' || params.clear_key === 1 || params.clear_key === true) {
        state.ai.api_key = '';
      } else if (params.api_key && String(params.api_key).trim()) {
        state.ai.api_key = String(params.api_key).trim();
      }
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          enabled: state.ai.enabled,
          base_url: state.ai.base_url,
          model: state.ai.model,
          has_key: state.ai.api_key ? 1 : 0,
          key_hint: maskKey(state.ai.api_key),
        },
      };
    }
    case 'ai_chat': {
      if (!state.ai.enabled || !state.ai.api_key) {
        return { ubusCode: 0, payload: { ok: 0, error: 'Cloud AI is not enabled or API key is not configured' } };
      }
      const prompt = String(params.prompt || '').trim();
      let reply = `当前 ZTE F50 运行良好：5G SA n78 信号 RSRP -82 dBm、SINR 19 dB，SoC 温度 42.4°C，Mihomo 节点 ${state.mihomo.proxies.PROXY.now} 在线。检测到当前 5GHz 信道 36 有 4 个邻区干扰，建议切换至最空闲的无 DFS 信道 149。`;
      let proposed_actions = [
        {
          id: 'act-wifi-ch-149',
          title: '切换至空闲 5GHz 信道 149',
          action: 'wifi_channel',
          params: { channel: '149' },
          before: `信道 ${state.uci.wireless.radio0.channel} (4 个邻区)`,
          after: '信道 149 (0 个邻区 · 无 DFS)',
          impact: 'Wi-Fi 会短暂重连约 2 秒',
        },
      ];
      if (/账单|流量|余额|短信|bill|sms/i.test(prompt)) {
        reply = '已解析电信账单短信：本月已用国内通用流量 43.00 GB（占 100 GB 套餐的 43%），剩余 57.00 GB，当前话费余额 ¥128.50，预计本周期不会超额。';
        proposed_actions = [];
      } else if (/信号|频段|rsrp|sinr/i.test(prompt)) {
        reply = '当前主服务小区为 5G SA n78 (PCI 312)，RSRP -82 dBm 属于优秀范围，SINR 19 dB 干扰极低。可一键切换信道 149 进一步降低 Wi-Fi 同频干扰。';
      }
      return { ubusCode: 0, payload: { ok: 1, reply, model: state.ai.model, proposed_actions } };
    }
    case 'speedtest_run': {
      const mode = ['direct', 'proxy', 'both'].includes(String(params.mode)) ? String(params.mode) : 'direct';
      const customUrl = String(params.url || '').trim();
      const rfTag = `5G SA · n${state.signal?.nr?.band || 78} · ${state.signal?.nr?.rsrp ?? -85} dBm`;
      const proxyNode = state.mihomo?.proxies?.PROXY?.now || '🇯🇵 日本 02';
      const st = state.speedtest;
      if (st._timer) { clearInterval(st._timer); st._timer = null; }
      st.running = 1;
      st.mode = mode;
      st.phase = 'ping';
      st.live_mbps = 0;
      st.samples = [];
      st.rf_tag = rfTag;
      st.proxy_node = proxyNode;
      st.direct = null;
      st.proxy = null;
      st.started_at = Date.now();

      const steps = mode === 'both'
        ? [
            { phase: 'ping', mbps: 0, direct: { ping_ms: 19.6, jitter_ms: 2.3 } },
            { phase: 'download', mbps: 128.4 },
            { phase: 'download', mbps: 265.8 },
            { phase: 'download', mbps: 354.2 },
            { phase: 'download', mbps: 389.6 },
            { phase: 'download', mbps: 396.4 },
            { phase: 'upload', mbps: 38.2 },
            { phase: 'upload', mbps: 64.7 },
            { phase: 'upload', mbps: 71.5, direct: { ping_ms: 19.6, jitter_ms: 2.3, dl_mbps: 392.4, ul_mbps: 68.9, server: customUrl || '国内 5G 直连源' } },
            { phase: 'proxy_ping', mbps: 0 },
            { phase: 'proxy_download', mbps: 72.1 },
            { phase: 'proxy_download', mbps: 131.5 },
            { phase: 'proxy_download', mbps: 158.4 },
            { phase: 'proxy_upload', mbps: 29.4 },
            { phase: 'proxy_upload', mbps: 39.8 },
          ]
        : mode === 'proxy'
          ? [
              { phase: 'ping', mbps: 0 },
              { phase: 'download', mbps: 68.5 },
              { phase: 'download', mbps: 124.2 },
              { phase: 'download', mbps: 152.8 },
              { phase: 'download', mbps: 161.4 },
              { phase: 'upload', mbps: 28.6 },
              { phase: 'upload', mbps: 41.2 },
            ]
          : [
              { phase: 'ping', mbps: 0 },
              { phase: 'download', mbps: 145.2 },
              { phase: 'download', mbps: 284.6 },
              { phase: 'download', mbps: 368.9 },
              { phase: 'download', mbps: 402.5 },
              { phase: 'download', mbps: 398.1 },
              { phase: 'upload', mbps: 42.3 },
              { phase: 'upload', mbps: 67.8 },
              { phase: 'upload', mbps: 73.2 },
            ];

      let idx = 0;
      st._timer = setInterval(() => {
        if (idx < steps.length) {
          const cur = steps[idx++];
          st.phase = cur.phase;
          const jitter = cur.mbps > 0 ? Number((cur.mbps + (Math.random() - 0.5) * 14).toFixed(1)) : 0;
          st.live_mbps = Math.max(0, jitter);
          if (cur.mbps > 0) st.samples = [...st.samples.slice(-23), st.live_mbps];
          if (cur.direct) st.direct = cur.direct;
          return;
        }
        clearInterval(st._timer);
        st._timer = null;
        const ts = nowSec();
        const direct = (mode === 'direct' || mode === 'both')
          ? { ping_ms: 19.6, jitter_ms: 2.3, dl_mbps: 392.4, ul_mbps: 68.9, server: customUrl || '国内 5G 直连源' }
          : null;
        const proxy = (mode === 'proxy' || mode === 'both') && state.vpn.running
          ? { ping_ms: 46.8, jitter_ms: 4.9, dl_mbps: 158.4, ul_mbps: 39.8, server: customUrl || 'speed.cloudflare.com' }
          : null;
        const run = { ts, mode, rf_tag: rfTag, proxy_node: proxyNode, direct, proxy };
        st.direct = direct;
        st.proxy = proxy;
        st.running = 0;
        st.phase = 'done';
        st.live_mbps = (direct || proxy)?.dl_mbps || 0;
        st.history.unshift(run);
        st.history = st.history.slice(0, 10);
      }, 360);

      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          running: 1,
          mode,
          phase: 'ping',
          live_mbps: 0,
          samples: [],
          rf_tag: rfTag,
          proxy_node: proxyNode,
          history: st.history,
        },
      };
    }
    case 'speedtest_status':
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          running: state.speedtest.running,
          mode: state.speedtest.mode,
          phase: state.speedtest.phase,
          live_mbps: state.speedtest.live_mbps,
          samples: state.speedtest.samples,
          rf_tag: state.speedtest.rf_tag,
          proxy_node: state.speedtest.proxy_node,
          direct: state.speedtest.direct || null,
          proxy: state.speedtest.proxy || null,
          last: state.speedtest.history[0] || null,
          history: state.speedtest.history,
        },
      };
    case 'event_log': {
      const type = String(params.type || 'ui').slice(0, 24);
      const msg = String(params.msg || '').slice(0, 256);
      const ts = nowSec();
      if (msg) {
        state.events.push({ ts, type, msg });
        if (state.events.length > 200) state.events = state.events.slice(-200);
      }
      return { ubusCode: 0, payload: { ok: 1, ts } };
    }
    case 'diag_snapshot': {
      const ts = nowSec();
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          ts,
          hardware: { uptime: ts - state.bootTime, load: '0.38 0.34 0.29', mem_total_kb: 4096000, mem_avail_kb: 2480000, temp_c: 42.4 },
          cellular: { sig_src: 'nr', rsrp: -82, sinr: 19, band: 'n78', pci: 312, wan_up: 1 },
          wifi: {
            iface: 'wlan0',
            ssid: state.uci.wireless.default_radio0.ssid,
            channel: state.uci.wireless.radio0.channel,
            band: state.uci.wireless.radio0.band,
            clients_n: state.clients.filter((c) => c.online && c.iface.startsWith('wlan')).length,
          },
          clash: {
            running: state.vpn.running ? 1 : 0,
            engine: state.vpn.engine,
            mode: state.mihomo.configs.mode,
            logs_tail: state.vpn.logs.slice(-40),
          },
          connectivity: { dns_ok: 1, direct_ms: 26, proxy_ms: state.vpn.running ? 48 : null },
          events: state.events.slice(-20),
        },
      };
    }
    case 'wifi_channel_scan': {
      const band = state.uci.wireless.radio0.band === '2g' ? '2g' : '5g';
      const cur = Number(state.uci.wireless.radio0.channel) || (band === '5g' ? 36 : 6);
      const channels = band === '5g'
        ? [
            { channel: 36, band: '5g', dfs: 0, neighbors: 4, max_rssi: -62, score: 52, label: '较忙', recommended: 0 },
            { channel: 40, band: '5g', dfs: 0, neighbors: 3, max_rssi: -68, score: 65, label: '一般', recommended: 0 },
            { channel: 44, band: '5g', dfs: 0, neighbors: 2, max_rssi: -74, score: 76, label: '良好', recommended: 0 },
            { channel: 48, band: '5g', dfs: 0, neighbors: 2, max_rssi: -77, score: 78, label: '良好', recommended: 0 },
            { channel: 149, band: '5g', dfs: 0, neighbors: 0, max_rssi: null, score: 98, label: '推荐', recommended: 1 },
            { channel: 153, band: '5g', dfs: 0, neighbors: 1, max_rssi: -81, score: 88, label: '良好', recommended: 0 },
            { channel: 157, band: '5g', dfs: 0, neighbors: 1, max_rssi: -84, score: 90, label: '良好', recommended: 0 },
            { channel: 161, band: '5g', dfs: 0, neighbors: 0, max_rssi: null, score: 96, label: '空闲', recommended: 0 },
          ]
        : [
            { channel: 1, band: '2g', dfs: 0, neighbors: 6, max_rssi: -58, score: 38, label: '较忙', recommended: 0 },
            { channel: 6, band: '2g', dfs: 0, neighbors: 4, max_rssi: -64, score: 54, label: '一般', recommended: 0 },
            { channel: 11, band: '2g', dfs: 0, neighbors: 1, max_rssi: -82, score: 92, label: '推荐', recommended: 1 },
          ];
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          iface: String(params.iface || 'wlan0'),
          band,
          current_channel: cur,
          recommended_channel: band === '5g' ? 149 : 11,
          channels,
        },
      };
    }
    case 'portal_status':
      return {
        ubusCode: 0,
        payload: {
          ok: 1,
          enabled: state.portal.enabled,
          portal_url: state.portal.portal_url,
          exempted_ifaces: state.portal.exempted_ifaces,
          exempted_macs: state.portal.exempted_macs,
          pending: state.portal.pending,
          approved: state.portal.approved,
        },
      };
    case 'portal_toggle': {
      const en = (params.enabled === true || params.enabled === 1 || params.enabled === '1') ? 1 : 0;
      state.portal.enabled = en;
      const adminMac = String(params.admin_mac || '').trim().toLowerCase();
      if (adminMac && !state.portal.exempted_macs.includes(adminMac)) {
        state.portal.exempted_macs.push(adminMac);
      }
      return {
        ubusCode: 0,
        payload: { ok: 1, enabled: state.portal.enabled, exempted_macs: state.portal.exempted_macs, backend: 'nft' },
      };
    }
    case 'portal_submit': {
      const name = String(params.name || '').trim();
      const note = String(params.note || '').trim();
      if (!name) return { ubusCode: 0, payload: { ok: 0, error: 'Nickname is required' } };
      const mac = String(params.mac || state.portal.lastGuestMac).trim().toLowerCase();
      const ip = String(params.ip || state.portal.lastGuestIp).trim();
      state.portal.lastGuestMac = mac;
      state.portal.lastGuestIp = ip;
      if (state.portal.approved.some((a) => a.mac === mac) || state.portal.exempted_macs.includes(mac)) {
        return { ubusCode: 0, payload: { ok: 1, status: 'approved', ip, mac, name } };
      }
      state.portal.rejected = state.portal.rejected.filter((m) => m !== mac);
      const existing = state.portal.pending.find((p) => p.mac === mac);
      if (existing) {
        existing.name = name;
        existing.note = note;
        existing.ts = nowSec();
      } else {
        state.portal.pending.unshift({ mac, ip, name, note, ts: nowSec() });
      }
      return { ubusCode: 0, payload: { ok: 1, status: 'pending', ip, mac, name } };
    }
    case 'portal_check': {
      const mac = String(params.mac || state.portal.lastGuestMac).trim().toLowerCase();
      const ip = String(params.ip || state.portal.lastGuestIp).trim();
      if (!state.portal.enabled) {
        return { ubusCode: 0, payload: { ok: 1, enabled: 0, status: 'approved', ip, mac, name: '', expires_at: 0 } };
      }
      const appItem = state.portal.approved.find((a) => a.mac === mac || a.ip === ip);
      if (appItem || state.portal.exempted_macs.includes(mac)) {
        return {
          ubusCode: 0,
          payload: { ok: 1, enabled: 1, status: 'approved', ip, mac, name: appItem?.name || 'Admin', expires_at: appItem?.expires_at || 0 },
        };
      }
      const pendItem = state.portal.pending.find((p) => p.mac === mac || p.ip === ip);
      if (pendItem) {
        return { ubusCode: 0, payload: { ok: 1, enabled: 1, status: 'pending', ip: pendItem.ip, mac: pendItem.mac, name: pendItem.name, expires_at: 0 } };
      }
      if (state.portal.rejected.includes(mac)) {
        return { ubusCode: 0, payload: { ok: 1, enabled: 1, status: 'rejected', ip, mac, name: '', expires_at: 0 } };
      }
      return { ubusCode: 0, payload: { ok: 1, enabled: 1, status: 'unregistered', ip, mac, name: '', expires_at: 0 } };
    }
    case 'portal_approve': {
      const mac = String(params.mac || '').trim().toLowerCase();
      if (!mac) return { ubusCode: 0, payload: { ok: 0, error: 'MAC is required' } };
      const pend = state.portal.pending.find((p) => p.mac === mac);
      state.portal.pending = state.portal.pending.filter((p) => p.mac !== mac);
      const ip = String(params.ip || pend?.ip || '192.168.77.88');
      const name = String(params.name || pend?.name || mac);
      const limit_mbps = Number(params.limit_mbps) || 0;
      const bypass = (params.bypass === true || params.bypass === 1 || params.bypass === '1') ? 1 : 0;
      const ttl_hours = Number(params.ttl_hours) || 0;
      const expires_at = ttl_hours > 0 ? nowSec() + ttl_hours * 3600 : 0;
      state.portal.approved = state.portal.approved.filter((a) => a.mac !== mac);
      state.portal.approved.unshift({ mac, ip, name, limit_mbps, bypass, expires_at, approved_at: nowSec() });
      const client = state.clients.find((c) => c.mac.toLowerCase() === mac || c.ip === ip);
      if (client) {
        client.name = name;
        client.limit_mbps = limit_mbps;
        client.bypass = bypass;
      } else {
        state.clients.push({ name, iface: 'wlan0', ip, mac, rx_bps: 120000, tx_bps: 24000, limit_mbps, bypass, signal: -52, online: 1 });
      }
      return { ubusCode: 0, payload: { ok: 1, mac, ip, name, limit_mbps, bypass, expires_at } };
    }
    case 'portal_reject': {
      const mac = String(params.mac || '').trim().toLowerCase();
      state.portal.pending = state.portal.pending.filter((p) => p.mac !== mac);
      if (mac && !state.portal.rejected.includes(mac)) state.portal.rejected.push(mac);
      return { ubusCode: 0, payload: { ok: 1, mac, blocked: params.block ? 1 : 0 } };
    }
    case 'portal_revoke': {
      const mac = String(params.mac || '').trim().toLowerCase();
      if (state.portal.exempted_macs.includes(mac)) {
        return { ubusCode: 0, payload: { ok: 0, error: 'Cannot revoke exempted admin MAC' } };
      }
      state.portal.approved = state.portal.approved.filter((a) => a.mac !== mac);
      return { ubusCode: 0, payload: { ok: 1, mac } };
    }
    default:
      return { ubusCode: 4 };
  }
}

function processRpcCall(req) {
  const id = req?.id ?? null;
  if (!req || req.jsonrpc !== '2.0') {
    return { jsonrpc: '2.0', id, error: { code: -32600, message: 'Invalid Request' } };
  }

  if (req.method === 'list') {
    const [sessionToken] = Array.isArray(req.params) ? req.params : [];
    if (!state.sessions.has(sessionToken)) {
      return { jsonrpc: '2.0', id, error: { code: -32002, message: 'Access denied' } };
    }
    return {
      jsonrpc: '2.0',
      id,
      result: {
        session: {},
        mu300dash: {},
        mu300rates: {},
        mu300vpn: {},
        melonair: {},
        uci: {},
        system: {},
        'network.device': {},
        'hostapd.wlan0': {},
      },
    };
  }

  if (req.method !== 'call' || !Array.isArray(req.params) || req.params.length < 3) {
    return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Invalid params' } };
  }

  const [sessionToken, object, method, methodParams = {}] = req.params;

  if (object === 'session') {
    const res = handleSession(method, methodParams, sessionToken);
    if (res.rpcError) return { jsonrpc: '2.0', id, error: res.rpcError };
    return { jsonrpc: '2.0', id, result: res.payload !== undefined ? [res.ubusCode, res.payload] : [res.ubusCode] };
  }

  const isGuestPortalCall = object === 'melonair' && (method === 'portal_check' || method === 'portal_submit');
  if (!isGuestPortalCall && (!sessionToken || sessionToken === ZERO_SESSION || !state.sessions.has(sessionToken))) {
    return { jsonrpc: '2.0', id, error: { code: -32002, message: 'Access denied' } };
  }

  let res;
  if (object === 'luci' && method === 'setPassword' && methodParams.username === 'root') {
    mockPassword = methodParams.password;
    res = { ubusCode: 0, payload: { result: true } };
  }
  else if (object === 'mu300dash') res = handleMu300dash(method, methodParams);
  else if (object === 'mu300rates') res = handleMu300rates(method, methodParams);
  else if (object === 'mu300vpn') res = handleMu300vpn(method, methodParams);
  else if (object === 'uci') res = handleUci(method, methodParams, sessionToken);
  else if (object === 'system') res = handleSystem(method, methodParams);
  else if (object === 'network.device') res = handleNetworkDevice(method, methodParams);
  else if (object === 'melonair') res = handleMelonair(method, methodParams);
  else if (object.startsWith('hostapd.')) res = handleHostapd(method, methodParams);
  else res = { ubusCode: 4 };

  if (res.rpcError) return { jsonrpc: '2.0', id, error: res.rpcError };
  return {
    jsonrpc: '2.0',
    id,
    result: res.payload !== undefined ? [res.ubusCode, res.payload] : [res.ubusCode],
  };
}

// ---------------------------------------------------------------------------
// HTTP Server
// ---------------------------------------------------------------------------

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > 2 * 1024 * 1024) {
        reject(new Error('Body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function serveStatic(req, res, urlPath) {
  if (urlPath === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }
  if (urlPath === '/cgi-bin/luci' || urlPath.startsWith('/cgi-bin/luci/')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end('<!doctype html><title>LuCI (Mock)</title><h1>OpenWrt LuCI Mock Endpoint</h1>');
    return;
  }

  let rel = urlPath;
  if (rel === '/melon-air' || rel === '/melon-air/') rel = '/';
  else if (rel.startsWith('/melon-air/')) rel = rel.slice('/melon-air'.length);
  if (rel === '/') rel = '/index.html';

  const safePath = path.resolve(STATIC_ROOT, '.' + decodeURIComponent(rel));
  if (!safePath.startsWith(STATIC_ROOT)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }

  fs.stat(safePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not Found');
      return;
    }
    const ext = path.extname(safePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME_TYPES[ext] || 'application/octet-stream',
      'Cache-Control': 'no-store',
    });
    fs.createReadStream(safePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  const parsed = new URL(req.url || '/', 'http://127.0.0.1');

  if (parsed.pathname === '/cgi-bin/melon-air-peer') {
    const bearer = req.headers.authorization?.match(/^Bearer (.+)$/);
    const authenticated = bearer && state.sessions.has(bearer[1]);
    res.writeHead(authenticated ? 200 : 403, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(authenticated ? { mac: state.clients[1].mac } : {}));
    return;
  }

  if (parsed.pathname === '/ubus') {
    if (req.method === 'OPTIONS') {
      res.writeHead(204, {
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type',
      });
      res.end();
      return;
    }
    if (req.method !== 'POST') {
      res.writeHead(405, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Method Not Allowed' }));
      return;
    }
    try {
      const raw = await readBody(req);
      const body = JSON.parse(raw);
      const out = Array.isArray(body) ? body.map(processRpcCall) : processRpcCall(body);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(out));
    } catch (e) {
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: e.message } }));
    }
    return;
  }

  if (parsed.pathname === '/__mock/state' && req.method === 'GET') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({
      uci: state.uci,
      clients: state.clients,
      smsCount: state.sms.messages.length,
      smsLatest: state.sms.messages[0],
      vpn: {
        running: state.vpn.running,
        killswitch: state.vpn.killswitch,
        activeProfile: state.vpn.activeProfile,
        subscriptions: state.vpn.subscriptions,
      },
      mihomoProxyNow: state.mihomo.proxies.PROXY.now,
      mihomoMode: state.mihomo.configs.mode,
      mihomoRulesCount: state.mihomo.rules.length,
      mihomoConnsCount: state.mihomo.connections.length,
      speedtestCount: state.speedtest.history.length,
      eventsCount: state.events.length,
      portal: state.portal,
      ai: { enabled: state.ai.enabled, base_url: state.ai.base_url, model: state.ai.model, has_key: Boolean(state.ai.api_key) },
    }));
    return;
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    serveStatic(req, res, parsed.pathname);
    return;
  }

  res.writeHead(405, { 'Content-Type': 'text/plain' });
  res.end('Method Not Allowed');
});

const port = parsePort();
server.listen(port, '127.0.0.1', () => {
  const addr = server.address();
  console.log(`[mock-ubus] Serving ${STATIC_ROOT} on http://127.0.0.1:${addr.port}/ (ubus: POST /ubus)`);
});
