# Melon-Air OpenWrt `/ubus` JSON-RPC Contract

All frontend RPC calls go to `POST /ubus` (`Content-Type: application/json`), using standard OpenWrt `uhttpd-mod-ubus` JSON-RPC 2.0 framing.

## 0. Wire Framing & Error Handling

**Request:**
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "method": "call",
  "params": ["<ubus_rpc_session>", "<object>", "<method>", { /* method args */ }]
}
```

**Response (success):**
```json
{
  "jsonrpc": "2.0",
  "id": 1,
  "result": [0, { /* method payload */ }]
}
```

**Ubus status codes (`result[0]`):**
- `0`: OK (`result[1]` is the payload object; may be omitted for void methods like `uci.commit`)
- `2`: Invalid argument
- `4`: Method / object not found
- `6`: Permission denied / session expired (re-login required; `session.login` returns `[6]` on bad password)
- `7`: Timeout

**Application-level error convention** (`mu300dash`, `mu300vpn`, `melonair`):
- Success: `{ "ok": 1, ... }` (some read-only `mu300dash` endpoints return the data object directly without `ok`)
- Failure: `{ "ok": 0, "error": "Human-readable message", "detail": "Optional detail", "busy": 1 }`
- The client reports explicit device failures through the same error path as RPC failures. A failed batch item does not invalidate its siblings. A queued or running `lock_job` also carries `ok: 0` and stays pending until a terminal result arrives. HTTP errors inside `mihomo_api` count as failures.
- Missing fields are unknown. Preserve explicit zeros. Keep last confirmed values for display during refresh and hold configuration editors read-only until the current read succeeds. AI write actions require explicit parameters.

---

## 1. `session` (Authentication)

Unauthenticated calls use `"00000000000000000000000000000000"` as `<ubus_rpc_session>`.

| Method | Params | Response (`result[1]`) |
| --- | --- | --- |
| `login` | `{ "username": "root", "password": "<pw>", "timeout": 3600 }` | `{ "ubus_rpc_session": "<32-hex>", "timeout": 3600, "expires": 3599, "acls": { ... }, "data": { "username": "root" } }` |
| `list` | `{}` | `{ "ubus_rpc_session": "...", "timeout": 3600, "expires": 3400, "acls": { ... }, "data": { ... } }` |
| `access` | `{ "scope": "ubus", "object": "melonair", "function": "clients_list" }` | `{ "access": true }` |
| `destroy` | `{}` | `{}` (invalidates current session) |

---

## 2. `mu300dash` & `mu300rates` (Modem, Cellular, System Telemetry, SMS, Hardware)

Source: `/usr/libexec/rpcd/mu300dash` and `/usr/share/rpcd/ucode/mu300rates.uc`.

### 2.1 Dashboard & Live Signal

- **`mu300dash.sysinfo`** `{}` — Fast local snapshot (no AT commands). Returns `info` object directly:
  ```json
  {
    "ts": 1735260000, "uptime": 12345, "host": "OpenWrt", "model": "ZTE F50",
    "fw": "v2026.10.27", "kernel": "5.15.x",
    "cpu": { "n": 8, "total": 123456, "idle": 98765, "freqs": [1800000, ...] },
    "mem": { "total_kb": 4096000, "avail_kb": 2500000 },
    "storage": { "total_kb": 16000000, "used_kb": 2000000, "avail_kb": 14000000 },
    "temps": { "soc": 42.5, "cpu": 43.0, "modem": 41.2, "board": 38.0, "hottest": 43.0 },
    "power": { "present": 1, "capacity": 100, "status": "Charging", "volt": 4200, "ua": 500000, "w": 2.1, "usb": "DCP", "in_volt": 5000, "in_ua": 1000000, "in_w": 5.0 },
    "net": { "mobile": { "rx": 123, "tx": 456, "up": 1 }, "sipa_eth0": {...}, "brlan": {...}, "wlan0": {...}, "usb0": {...} },
    "usblink": { "role": "device", "speed": "super-speed", "mbps": 5000, "max": "super-speed-plus", "max_mbps": 10000 },
    "data_device": "sipa_eth0",
    "sim": { "slot": 0, "present": 1, ... },
    "traffic": { "level": "ok", "today": 104857600, "used": 1073741824, "cap": 107374182400, "warn": 80, "clock": 1, "remaining": 106300440576, "yearly": null },
    "wan": { "up": 1, "uptime": 12000, "proto": "mu300cell", "apn": "ctnet", "ip4": "10.x.x.x", "ip6": "240e:...", "dns": "114.114.114.114", "roaming": { "allowed": 1, "held": 0 } },
    "wifi": { "up": 1, "ssid": "Melon-Air", "channel": "36", "band": "5g", "width": "HE80", "country": "CN", "enc": "psk2", "hidden": 0, "hostapd": 1, "clients": [{ "mac": "aa:bb:cc:dd:ee:ff", "host": "iPhone", "ip": "192.168.77.10", "signal": -48, "tx": "866.7 MBit/s", "rx": "866.7 MBit/s", "conn": "320" }], "clients_n": 1 },
    "lan": { "leases": 2, "ip": "192.168.77.1", "list": [{ "host": "iPhone", "ip": "192.168.77.10", "mac": "aa:bb:cc:dd:ee:ff", "left": 43100 }] },
    "modem": { "alive": 1, "atd": 1, "data_paused": 0, "sim_state": "ready" },
    "capabilities": { "vpn": 1, "dualboot": 1, "bootlock": 0 },
    "update": "", "conns": 128,
    "vpn": { "enabled": 1, "engine": "mihomo", "up": 1, "orphaned": 0 }
  }
  ```
- **`mu300dash.status`** `{}` — Returns `{ "info": <sysinfo>, "cell": <full-cell|null>, "sig": <fast-sig|null>, "cell_age": 2, "sig_age": 1, "refreshing": 0|1 }`.
  - `sig` shape: `{ "ts": N, "cfun": 1, "reg": { "stat": 1, "tac": "...", "ci": "...", "act": 12 }, "reg5g": {...}, "sig_src": "nr"|"lte"|"cesq", "sig": { "rsrp": -85, "rsrq": -9, "sinr": 18, "pci": 123, "band": "n78", "earfcn": 627264, ... }, "lte": {...}, "nr": {...} }`
  - `cell` shape: extends `sig` with `operator`, `qos`, `neigh`, `ident` (`mfg`, `model`, `fw`, `imei`, `imei1`, `imei2`, `imsi`, `iccid`), `msisdn`, `msisdn_src`, `lte_ta`.
- **`mu300dash.signal`** `{}` — Uncached live serving-cell read (returns `sig` shape or `{ "busy": 1, "error": "..." }`).
- **`mu300rates.netdev`** `{}` — Returns `{ "data": "<raw /proc/net/dev text>" }` for 1 Hz live speed delta calculation.

### 2.2 Actions, AT, Locks, SIM, Hardware

| Method | Params | Response |
| --- | --- | --- |
| `act` | `{ "op": "radio"\|"wifi"\|"wifi-country"\|"data"\|"roaming"\|"vpn"\|"os"\|"modem-reset"\|"reboot"\|"poweroff", "arg": "on"\|"off"\|"up"\|"down"\|"start"\|"stop"\|"CN"\|... }` | `{ "ok": 1, "started": 1, "op": "..." }` (detached) or `{ "ok": 1, ... }` (inline) |
| `at` | `{ "cmd": "AT+CSQ", "confirm": "0"\|"1" }` | `{ "ok": 1, "reply": "..." }` or `{ "ok": 0, "confirm": 1, ... }` |
| `at_job` / `at_history` / `ops_log` | `{}` | Job state / raw AT history / `{ "ok": 1, "now": "...", "prev": "..." }` |
| `lock_get` | `{ "fresh": "0"\|"1" }` | `mode.label` is auto, auto152, sa, nsa or 4g. `nr.locked` and `lte.locked` hold comma-separated numbers. An empty string means automatic. |
| `lock_set` | Send `kind` and `val` as strings. Use mode labels, one nr or lte list per request, `nr:ARFCN,PCI` or `lte:ARFCN,PCI` for cell, and `auto` for reset. | `{ "ok": 1, "started": 1, "job": "..." }` (reset has no job ID) |
| `lock_job` | Pass the returned `job` as `id`. | `state` progresses through queued or running to done or error. AI replaces only the explicitly requested families. Read back the lock configuration after completion. |
| `sim_get` / `sim_set` | `{}` / `{ "op": "default"\|"hot"\|"switch"\|"card", "value": "1"\|"2"\|"0"\|"none" }` | SIM slot status JSON / `{ "ok": 1, "started": 1 }` |
| `simcard_get` / `simcard_set` | `{}` / `{ "kind": "radio"\|"volte"\|"vonr", "slot": "0"\|"1", "state": "on"\|"off" }` | Per-SIM radio & VoLTE/VoNR status |
| `power_get` / `power_set` | `{}` / `{ "op": "set"\|"wake"\|"idle", "key": "...", "value": "..." }` | Power state + `conf` (`PROFILE`, `CHARGE_TO`, `SAVER_BELOW`, etc.) |
| `cpu_get` / `cpu_set` / `cpu_tune` | `{}` / `{ "profile": "saving"\|"balanced"\|"performance" }` / `{ "op": "core"\|"lowlatency", "cpu": "1", "state": "on"\|"off" }` | CPU governor/profile state |
| `ttl_get` / `ttl_set` | `{}` / `{ "value": "off"\|"64"\|"128" }` | `{ "ok": 1, "enabled": 0\|1, "value": 64, "backend": "...", "offload": 0\|1, "iface": [...] }` |
| `tcp_get` / `tcp_set` | `{}` / `{ "value": "default"\|"cubic"\|"bbr" }` | `{ "ok": 1, "supported": 1, "saved": "bbr", "current": "bbr", "qdisc": "fq", "offered": ["cubic","bbr"] }` |
| `led_get` / `led_set` | `{}` / `{ "key": "network"\|"wifi"\|"battery"\|"boot"\|"timeout"\|"thermal"\|"*_brightness", "value": "..." }` | LED configuration / `{ "ok": 1 }` |
| `traffic_get` / `traffic_set` | Operations include `cap` (bytes), `warn` (1–100), `reset_day` (1–31) `cut` (on/off), `used` (cycle correction in bytes) and `clear` (all history, value `yes`). | Read `cap.bytes`, `cap.remaining`, `cap.warn`, `cycle.used` and `reset_day`. The status summary may contain flat counters. Reconcile each edited field with traffic_get even after a partial failure or lost reply. |
| `usb_get` / `usb_set` | `{ "kind": "net", "value": "ncm", "scope": "permanent", "auto": "1" }` | `net_current` reports the active mode. `net_mode` is the saved policy. Keep the returned `net_scope` (once/permanent) and `net_auto` (0/1) on protocol changes. Read negotiated speed from `sysinfo.usblink.mbps`. |
| `boot_get` | `{}` | Dual-boot slot state |

### 2.3 SMS

| Method | Params | Response |
| --- | --- | --- |
| `sms_list` | `{ "page": "1" }` | `{ "total": 12, "unread": 2, "page": 1, "pages": 2, "msgs": [{ "id": "1", "status": "unread", "dir": "in", "peer": "10001", "time": "2026-12-27 10:00:00", "preview": "..." }], "sim_storage": { "store": "SM", "used": 5, "total": 50, "at": 1735260000 } }` |
| `sms_show` | `{ "id": "1" }` | `{ "ok": 1, "text": "full message text..." }` |
| `sms_send` | `{ "num": "+8613800138000", "text": "hello" }` | `{ "ok": 1, "started": 1, "job": 1, "limit": 200 }` (poll `sms_job` for up to 20 seconds, then offer a manual check of the latest device job without sending again) |
| `sms_job` | `{}` | `{ "none": 1 }` or `{ "running": 1, "elapsed": 3, "limit": 200 }` or `{ "done": 1, "running": 0, "ok": 1, "reply": "..." }` |
| `sms_delete` | `{ "id": "1"\|"all", "sim": "0"\|"1" }` | `{ "ok": 1 }` |
| `sms_sync` | `{}` | `{ "ok": 1, "started": 1 }` |
| `forward_get` / `forward_set` / `forward_test` / `forward_log_clear` | `forward_set` replaces the configuration. Preserve filters and non-edited targets. Require the enabled, webhook, telegram, email and sms flags. Missed-call forwarding is optional. If the device omits the calls flag and its aliases, hide that control and omit calls from writes. Select a preset only for enabled targets. A stored template alone must never activate a dormant target. Use `json`, `form` or `text` for `webhook_format` and put the request template in `webhook_body`. | Secret fields stay on the device. Never submit their display hints. |

---

## 3. `mu300vpn` (VPN / Mihomo / Clash Core Management)

The Clash UI starts subscriptions through authenticated **`melonair.sub_add` and `melonair.sub_refresh`** using the same parameters as the stock methods below. The adapter passes stdin directly to the stock RPC script. Its child processes inherit `CURL_HOME=/usr/libexec/rpcd/../../share/melon-air/clash`, where the bundled `.curlrc` requests Clash YAML with `User-Agent: Clash.Meta/1.18.0`. This leaves global curl, stock LuCI and TLS checks unchanged. Deploy the adapter, curl configuration, ACL and frontend together.

Both operations share the stock background job. Poll `mu300vpn.job`, check `job.kind`, and wait for `job.state` to reach `done` or `failed`. A completed task may report skipped configurations or zero profiles. Show only fixed diagnostic messages, never the raw log. Use the returned `profiles` IDs for activation and the subscription ID for refresh and removal. The list exposes the host and a numeric interval in hours or null. The interval sets eligibility for a due refresh, without installing a timer.

Source: `/usr/libexec/rpcd/mu300vpn`.

| Method | Params | Response |
| --- | --- | --- |
| `status` | `{ "exit_ip": "0"\|"1" }` | `{ "ok": 1, "installed": 1, "now": N, "since": N\|null, "extra": 1, "status": { "running": true, "engine": "mihomo", "profile": "...", "killswitch": true, "exit_ip": "..." } }` |
| `profiles` | `{}` | `{ "ok": 1, "profiles": [ { "id": "...", "name": "...", "type": "mihomo", "active": true, ... } ] }` |
| `engines` | `{ "check": "0"\|"1" }` | `{ "ok": 1, "engines": [ ... ] }` |
| `subscriptions` | `{}` | `{ "ok": 1, "subscriptions": [ ... ] }` |
| `settings` | `{}` | `{ "ok": 1, "settings": { "KILL_SWITCH": "...", "TAILSCALE": "...", "IPV6": "...", "REMOTE_DNS": "...", "BOOTSTRAP_DNS": "...", "LAN_CIDRS": "..." } }` |
| `job` | `{}` | `{ "ok": 1, "job": { "kind": "..."\|null, "state": "running"\|"done"\|"failed"\|null, "started": N\|null, "log": "...", "result": ... } }` |
| `service` | `{ "op": "on"\|"off"\|"restart" }` | `{ "ok": 1 }` |
| `killswitch` | `{ "value": "on"\|"off" }` | `{ "ok": 1 }` |
| `use` | `{ "id": "<profile-id>" }` | `{ "ok": 1 }` |
| `profile_add` | `{ "source": "link"\|"text"\|"file"\|"url", "data": "...", "name": "...", "type": "auto"\|"mihomo"\|... }` | `{ "ok": 1, ... }` or `{ "ok": 1, "started": 1, "kind": "import-url" }` |
| `profile_rename` / `profile_remove` / `profile_check` | `{ "id": "...", "name": "..." }` | `{ "ok": 1, ... }` |
| `profile_reveal` / `profile_edit` | `{ "id": "..." }` / `{ "id": "...", "config": "..." }` | `{ "ok": 1, "config": "..." }` / `{ "ok": 1 }` |
| `latency` | `{ "id": "<profile-id>"\|"all" }` | Single latency JSON or `{ "ok": 1, "started": 1, "kind": "latency-all" }` |
| `sub_add` | `{ "name": "...", "url": "https://...", "type": "mihomo", "interval": "24" }`. Use a decimal string from 1 to 999 hours or `""` for manual refresh. | `{ "ok": 1, "started": 1, "kind": "sub-add" }` |
| `sub_refresh` | `{ "id": "all"\|"due"\|"<id>" }` | `{ "ok": 1, "started": 1, "kind": "sub-refresh" }` |
| `sub_remove` | `{ "id": "...", "keep": "0"\|"1" }` | `{ "ok": 1 }` |
| `setting_set` | `{ "key": "TAILSCALE"\|"IPV6"\|"REMOTE_DNS"\|"BOOTSTRAP_DNS"\|"LAN_CIDRS", "value": "..." }` | `{ "ok": 1 }` |
| `logs` | `{ "engine": "all"\|"mihomo"\|..., "lines": "100" }` | `{ "ok": 1, "log": "..." }` |

---

## 4. `uci` (Wireless & Network Configuration)

Standard OpenWrt `rpcd` `uci` object.

Resolve the radio through the AP's `device` option. Read the saved `country` from this radio. An unset country may leave 5 GHz AP operation unavailable after reboot even when the current regulatory domain allows it. Show an explicit selection prompt for missing settings. Submit only changed fields. Keep credentials out of the shared display cache. Filter 5 GHz channels using the F50 SC2355 non-DFS country list in `wifi-channels.sh`. Channel 165 requires 20 MHz. When changing the band with a fixed channel, supply an explicit compatible channel or `auto`.

Wireless and APN saves share one write path. Check for existing changes across the session before staging. Apply with a 45-second rollback window and no preceding commit. Read back the submitted fields. For an enabled AP, require two consecutive matching `hostapd.<ifname>.get_status` responses (ENABLED, SSID, fixed channel) before confirming. Preserve disabled radios. APN readback verifies saved configuration only.

If staging fails, revert the affected package. On failed verification, roll back before reverting because rpcd can restore the pending changes as well as the files. When disconnected or logged out, leave the timer to rpcd and check pending changes after reconnecting. Serialize writes within the page. Avoid editing the same session concurrently from other tabs. Device-side timeout, radio recovery and ACL availability still require hardware validation.

| Method | Params | Response |
| --- | --- | --- |
| `get` | `{ "config": "wireless" }` | `{ "values": { "radio0": { ".type": "wifi-device", "channel": "36", "country": "CN", "htmode": "HE80", "disabled": "0" }, "default_radio0": { ".type": "wifi-iface", "device": "radio0", "mode": "ap", "ssid": "Melon-Air", "encryption": "psk2", "key": "********", "hidden": "0", "macfilter": "deny", "maclist": ["aa:bb:cc:dd:ee:ff"] } } }` |
| `set` | `{ "config": "wireless", "section": "default_radio0", "values": { "ssid": "NewSSID", "key": "newpass123", "hidden": "0", "macfilter": "deny", "maclist": ["aa:bb:cc:dd:ee:ff"] } }` | `{}` |
| `set` (radio) | `{ "config": "wireless", "section": "radio0", "values": { "channel": "auto", "country": "CN" } }` | `{}` |
| `changes` | `{}` | `{ "changes": { "wireless": [...] } }` or an empty changes object |
| `apply` | `{ "rollback": true, "timeout": 45 }` | `{}` on accepted apply |
| `confirm` / `rollback` | `{}` | Confirm or restore the applying session's snapshot |
| `revert` | `{ "config": "wireless" }` | Clear staged values of the named package |

---

## 5. `hostapd.*` (Wi-Fi Client Control)

Dynamic objects named per AP interface (e.g. `hostapd.wlan0`, `hostapd.phy0-ap0`). Discover via `ubus list` or use `mu300dash.sysinfo` / `melonair.clients_list` `iface` field.

| Method | Params | Response |
| --- | --- | --- |
| `get_clients` | `{}` | `{ "freq": 5180, "clients": { "aa:bb:cc:dd:ee:ff": { "auth": true, "assoc": true, "authorized": true, "signal": -48, "bytes": { "rx": 12345, "tx": 67890 }, "rate": { "rx": 866700, "tx": 866700 } } } }` |
| `del_client` | `{ "addr": "aa:bb:cc:dd:ee:ff", "reason": 5, "deauth": true, "ban_time": 60000 }` | `{}` (kicks client immediately; combine with `uci.set` `macfilter=deny` + `maclist` for persistent block) |

---

## 6. `system` & `network.device`

| Object.Method | Params | Response |
| --- | --- | --- |
| `system.board` | `{}` | `{ "kernel": "5.15.x", "hostname": "OpenWrt", "model": "ZTE F50", "board_name": "...", "release": { "distribution": "OpenWrt", "version": "24.10.x", "revision": "..." } }` |
| `system.info` | `{}` | `{ "localtime": N, "uptime": N, "load": [1234, 2345, 3456], "memory": { "total": N, "free": N, "shared": N, "buffered": N, "available": N } }` |
| `system.reboot` | `{}` | `{}` |
| `network.device.status` | `{ "name": "sipa_eth0" }` (omit `name` for all devices) | `{ "up": true, "carrier": true, "mtu": 1500, "macaddr": "...", "statistics": { "rx_bytes": N, "tx_bytes": N, "rx_packets": N, "tx_packets": N } }` |

---

## 7. `melonair` (Custom Melon-Air RPC Object)

Source: `/usr/libexec/rpcd/melonair`. All inputs are strictly validated; secrets never leave the device.

### 7.1 `melonair.clients_list`
- **Params:** `{}`
- **Response:**
  ```json
  {
    "ok": 1,
    "ts": 1735260000,
    "clients": [
      {
        "name": "iPhone-16-Pro",
        "iface": "wlan0",
        "ip": "192.168.77.10",
        "mac": "aa:bb:cc:dd:ee:ff",
        "rx_bps": 125000,
        "tx_bps": 42000,
        "limit_mbps": 0,
        "bypass": 0,
        "signal": -48,
        "online": 1,
        "stale": 0
      }
    ]
  }
  ```
  - Count only `online: 1`. An associated station is online even with a stale neighbor entry. A `STALE` neighbor without other online evidence has `online: 0, stale: 1` and is shown read-only. Lease-only records are excluded from the UI. On F50, learned `usb0` entries in the LAN bridge forwarding database identify USB clients even when the neighbor table only reports `br-lan`. This does not change online status.
  - Merges DHCP leases (`/tmp/dhcp.leases`), ARP/neighbor table (`ip neigh`), Wi-Fi station table (`iw dev <iface> station dump`), persisted QoS limits (`/etc/melon-air/qos.conf`), and bypass state (`/etc/melon-air/bypass.conf`).
  - `rx_bps` / `tx_bps` are bytes/sec estimated from delta counters (station bytes or conntrack/nft counters; `0` on first sample).

#### Management peer for Wi-Fi access changes

The bundled uhttpd CGI `GET /cgi-bin/melon-air-peer` requires `Authorization: Bearer <ubus_rpc_session>` with access to `melonair.clients_list` (otherwise HTTP 403). It resolves only `REMOTE_ADDR` against the router neighbor table and returns `{"mac":"..."}` in lowercase, or an empty MAC if unknown. Install it together with the UI. The UI stops filter changes that could lock out an unidentified or current peer. This check assumes direct LAN access, not a reverse proxy. It is a UI safeguard and does not change ubus permissions.

### 7.2 `melonair.client_limit_set`
- **Params:** `{ "mac": "aa:bb:cc:dd:ee:ff", "ip": "192.168.77.10", "limit_mbps": 10 }`
  - `limit_mbps`: integer `0..1000` (`0` removes the limit). At least `ip` (IPv4) is required; `mac` is optional but recommended for persistence.
- **Response:**
  ```json
  { "ok": 1, "mac": "aa:bb:cc:dd:ee:ff", "ip": "192.168.77.10", "limit_mbps": 10, "backend": "tc" }
  ```
  - Uses `tc` HTB on `br-lan` when `tc` + `sch_htb` are available; automatically falls back to `nftables` `inet melonair_qos` `limit rate` rules. Persisted in `/etc/melon-air/qos.conf`.

### 7.3 `melonair.client_bypass_set`
- **Params:** `{ "ip": "192.168.77.10", "bypass": 1 }` (`bypass`: `0` or `1`, or `"0"`/`"1"`, or boolean)
- **Response:**
  ```json
  { "ok": 1, "ip": "192.168.77.10", "bypass": 1, "backend": "nft" }
  ```
  - Adds/removes client IPv4 in `nftables` set `inet melonair_bypass bypass_v4` (prerouting mark / accept before transparent proxy) and/or `ip rule` priority `500` lookup `main`. Persisted in `/etc/melon-air/bypass.conf`.

### 7.4 `melonair.mihomo_api`
- **Params:** `{ "method": "GET"|"PUT"|"POST"|"PATCH"|"DELETE", "path": "/proxies", "body": "" }`
  - **Allowlisted paths** (strictly matched; no `..`, no query injection):
    - `/proxies` (`GET`)
    - `/proxies/<encoded-name>` (`GET`, `PUT` — switch active node `{ "name": "<node>" }`)
    - `/proxies/<encoded-name>/delay` (`GET`, optional query `?timeout=5000&url=http://www.gstatic.com/generate_204`)
    - `/rules` (`GET` — returns `{ "rules": [{ "type": "DOMAIN-SUFFIX", "payload": "...", "proxy": "PROXY" }] }`)
    - `/configs` (`GET`, `PATCH` — live mode switch `{ "mode": "rule"|"global"|"direct" }`)
    - `/traffic` (`GET` — single snapshot line)
    - `/version` (`GET`)
    - `/connections` (`GET`, `DELETE` — list or close all active connections)
    - `/connections/<id>` (`DELETE` — close a single connection; `<id>` validated as `[A-Za-z0-9._-]+`)
  - Connects to `http://127.0.0.1:9090` (or `external-controller` from Mihomo config) and attaches `Authorization: Bearer <secret>` read locally from Mihomo config. **Secret is never returned to the browser.**
- **Response:**
  ```json
  { "ok": 1, "status": 200, "data": { /* raw Mihomo JSON */ } }
  ```

### 7.5 `melonair.ai_config_get` / `melonair.ai_config_set` / `melonair.ai_chat`
- **`ai_config_get`** `{}`:
  ```json
  { "ok": 1, "enabled": 0, "base_url": "https://api.openai.com/v1", "model": "gpt-4o-mini", "has_key": 0, "key_hint": "" }
  ```
  - Never returns plaintext `api_key`. `key_hint` shows at most first 3 + last 4 chars (e.g. `sk-...9a2f`).
- **`ai_config_set`** `{ "enabled": "1", "base_url": "https://api.openai.com/v1", "model": "gpt-4o-mini", "api_key": "sk-...", "clear_key": "0" }`:
  - `base_url` must be `https://...` (rejects loopback/link-local SSRF).
  - Stored in `/etc/melon-air/ai.conf` (`chmod 600`). Omitting `api_key` keeps the existing key.
  - Returns the same shape as `ai_config_get`.
- **`ai_chat`** `{ "prompt": "Why is my 5G signal weak?", "context": "<optional telemetry summary>", "diag_snapshot": "<optional diag_snapshot JSON>" }`:
  - Requires `enabled=1` and a configured key; otherwise returns `{ "ok": 0, "error": "Cloud AI is not enabled or API key is not configured" }`.
  - Attaches sanitized `diag_snapshot` (auto-collected if omitted) and instructs the model that it may only propose allowlisted safe actions (`clash_mode`, `clash_node`, `speedtest_run`, `wifi_channel`, `wifi_band`, `cellular_rat`, `cellular_bands`, `client_limit`, `client_bypass`, `clash_rule_add`, `cpu_profile`, `led_setting`) and never dangerous actions (Android switch, reboot, passwords, secrets, deleting subs/SMS).
  - **Response:**
    ```json
    {
      "ok": 1,
      "reply": "Your RSRP is -108 dBm...",
      "model": "gpt-4o-mini",
      "proposed_actions": [
        { "id": "act-1", "title": "切换至空闲 5G 信道 149", "action": "wifi_channel", "params": { "channel": "149" }, "before": "信道 36 (4 邻区)", "after": "信道 149 (0 邻区)", "impact": "Wi-Fi 会短暂重连约 2 秒" }
      ]
    }
    ```

### 7.6 `melonair.speedtest_run` & `melonair.speedtest_status`
- **`speedtest_run`** `{ "mode": "direct"|"proxy"|"both", "url": "<optional https url>" }`:
  - Runs lightweight `curl` latency/jitter/DL/UL probes on F50 (comparing 5G direct vs Mihomo local HTTP/SOCKS proxy when running). Persists last 5 runs in `/tmp/melon-air-speedtest.json`.
  - **Response:**
    ```json
    {
      "ok": 1, "ts": 1735260000, "mode": "both",
      "direct": { "ping_ms": 28.4, "jitter_ms": 4.2, "dl_mbps": 185.6, "ul_mbps": 42.3, "server": "speed.cloudflare.com" },
      "proxy":  { "ping_ms": 54.1, "jitter_ms": 6.8, "dl_mbps": 112.4, "ul_mbps": 28.7, "server": "speed.cloudflare.com" },
      "history": [ ]
    }
    ```
- **`speedtest_status`** `{}`:
  - **Response:** `{ "ok": 1, "running": 0, "last": <run|null>, "history": [ ...last 5 runs... ] }`

### 7.7 `melonair.diag_snapshot` & `melonair.event_log`
- **`event_log`** `{ "type": "ui"|"ai"|"qos"|"portal"|"wifi"|"clash"|"system", "msg": "..." }`:
  - Appends one timestamped line to `/tmp/melon-air-events.log` (ring buffer capped at 200 lines).
  - **Response:** `{ "ok": 1, "ts": 1735260000 }`
- **`diag_snapshot`** `{}`:
  - Returns sanitized diagnostic snapshot (hardware, 5G RF, Wi-Fi, Clash status + last 40 sanitized logs, connectivity probe, recent events; zero passwords/secrets).
  - **Response:**
    ```json
    {
      "ok": 1, "ts": 1735260000,
      "hardware": { "uptime": 12345, "load": "0.42 0.38 0.31", "mem_total_kb": 4096000, "mem_avail_kb": 2400000, "temp_c": 42.5 },
      "cellular": { "sig_src": "nr", "rsrp": -85, "sinr": 18, "band": "n78", "pci": 123, "wan_up": 1 },
      "wifi": { "iface": "wlan0", "ssid": "Melon-Air", "channel": "36", "band": "5g", "clients_n": 3 },
      "clash": { "running": 1, "engine": "mihomo", "mode": "rule", "logs_tail": [] },
      "connectivity": { "dns_ok": 1, "direct_ms": 28, "proxy_ms": 54 },
      "events": []
    }
    ```

### 7.8 `melonair.wifi_channel_scan`
- **Params:** `{ "iface": "wlan0", "radio": "radio0" }` (optional)
- Parses `iwinfo <iface> scan` for counts and RSSI. The client scores occupied blocks and filters by country and width.
- **Response:**
  ```json
  {
    "ok": 1, "iface": "wlan0", "band": "5g", "current_channel": 36,
    "channels": [
      { "channel": 36, "band": "5g", "dfs": 0, "neighbors": 4, "max_rssi": -62 },
      { "channel": 149, "band": "5g", "dfs": 0, "neighbors": 0, "max_rssi": null }
    ]
  }
  ```

### 7.9 Wi-Fi QR Admission Control (`melon_portal`)

Pending requests carry `mac`, `ip`, `name`, `note` and `ts` (Unix seconds). The UI identifies a request by MAC and timestamp.

Unauthenticated guest sessions (`00000000000000000000000000000000`) are granted access ONLY to `portal_submit` and `portal_check` via `acl.d/melon-air.json`. All admin actions require an authenticated session.

| Method | Params | Response |
| --- | --- | --- |
| `portal_status` | `{}` | `{ "ok": 1, "enabled": 0\|1, "portal_url": "http://192.168.77.1/melon-air/portal.html", "exempted_ifaces": ["usb0"], "exempted_macs": [...], "pending": [...], "approved": [...] }` |
| `portal_toggle` | `{ "enabled": 0\|1, "admin_mac": "aa:bb:cc:dd:ee:01" }` | `{ "ok": 1, "enabled": 0\|1, "exempted_macs": [...], "backend": "nft" }` (always exempts `usb0` + `admin_mac`) |
| `portal_submit` | `{ "name": "访客手机", "note": "借网", "ip": "192.168.77.55", "mac": "..." }` | `{ "ok": 1, "status": "pending"\|"approved", "ip": "...", "mac": "...", "name": "..." }` |
| `portal_check` | `{ "ip": "192.168.77.55", "mac": "..." }` | `{ "ok": 1, "enabled": 0\|1, "status": "approved"\|"pending"\|"rejected"\|"unregistered", "ip": "...", "mac": "...", "name": "...", "expires_at": 0 }` |
| `portal_approve` | `{ "mac": "...", "ip": "...", "name": "...", "limit_mbps": 20, "bypass": 0, "ttl_hours": 24 }` | `{ "ok": 1, "mac": "...", "ip": "...", "name": "...", "limit_mbps": 20, "bypass": 0, "expires_at": N }` |
| `portal_reject` | `{ "mac": "...", "block": 0\|1 }` | `{ "ok": 1, "mac": "...", "blocked": 0\|1 }` |
| `portal_revoke` | `{ "mac": "..." }` | `{ "ok": 1, "mac": "..." }` (refuses to revoke exempted `admin_mac`) |

## Desktop account, SMS and SIM profiles

- Re-authenticate root using a temporary session.login session, call luci.setPassword with that session, destroy it and log the current session out after success. No password is stored by Melon Air. Use a trusted management connection.
- sms_list returns mt/mo and a preview. sms_show marks incoming messages read and may return a record header followed by a line containing --- and the body. Only open messages on explicit conversation selection.
- wifi_channel_scan reports observations. The UI restricts candidates to the configured region, hardware and channel width. A suggestion never commits a channel.
- Authenticated melonair.sim_profiles lists the active card and archived profiles. Both responses include `boot_id` from the current kernel (empty if unavailable). Pass `{"brief":"1"}` to read only ok, enabled, pending, boot_id and card_id. The latter is the same opaque profile ID as current.id for a ready managed card, otherwise empty. The UI checks these values before refreshing per-card data. The brief check never queries the modem. sim_enable imports the installed settings and ledger once. sim_save edits a profile. sim_apn accepts the current id and an APN, with the empty string restoring automatic selection. sim_delete removes only an inactive card and its ledger. Card IDs are derived from a freshly verified ICCID. No full ICCID is sent by the profile API. Store private files with owner-only permissions, never in browser storage or logs.
- F50 single removable SIM only. Swap with power off. A boot worker selects the ledger and restores settings without depending on the browser. Unknown identities must not activate another profile. Device-level Wi-Fi, country, USB, VPN and credentials remain independent. Device validation and installation require a separate acceptance step.

### SIM ownership and restart semantics

- Opt-in requires the native counter to be running. The active marker pins the selected storage path. A different mount, an existing archive for the imported card, or an existing disk marker for another card blocks import. Reinstall with the last active SIM. Uninstall preserves native ledgers and their owner markers, even if the UI settings are purged.
- The native traffic directory owns its `.card` marker. During a cold swap, hold the native ledger lock, persist the restore intent, archive the old directory, then activate the target directory by same-filesystem rename. No separate file needs to commit a second copy of the current ID. An interrupted swap can resume with either card. A nonempty, unowned RAM ledger blocks switching. Never discard or force-merge it.
- A running PID and matching disk, RAM and ready markers are required for a managed card. Stopping the service invalidates readiness. The desktop hides old usage and pauses writes while pending, then reads the newly selected card's data. Do not run external counter maintenance commands during startup.
- Network restoration checks raw modem readings and compares band sets. A partial failure records the actual state. At the next start, only subsequent manual changes override the desired settings. The warning remains visible while counting continues.
- Local regression entry point is `node --test dev/verify-sim-profiles.mjs` from the UI directory. These are isolated script tests with simulated services. Live procd scheduling, persistence on sudden loss of power and real radio readback require separate hardware validation.
