# Melon Air

<p align="center">
  <strong>English</strong> | <a href="./README.zh-CN.md">简体中文</a>
</p>

A modern, zero-build OpenWrt Web UI and backend enhancement suite crafted specifically for the **ZTE F50 (`MU300HW1.0` / Unisoc UMS9620 / OpenWrt 25.12 + Linux 6.18 LTS)**.

Melon Air delivers a full-featured desktop operations console alongside a 9-screen iOS-inspired mobile interface, powered by native ES Modules and lightweight OpenWrt `rpcd` / `ucode` services — coexisting non-invasively with stock LuCI (`/cgi-bin/luci`).

![Melon Air System Architecture](./docs/assets/architecture.svg)

---

## Repository & Local Workspace Layout

This public repository tracks only open-source UI code, OpenWrt backend scripts, and UI design specifications. **Stock ZTE F50 backups, jailbreak/root toolkits, and firmware binaries live locally under `F50/` and are permanently excluded via `.gitignore`** so device-specific IMEI/NV calibration partitions are never committed.

```text
melon-air/
├── melon-air-ui/                           # Custom Web UI & OpenWrt Backend Suite
│   ├── www/melon-air/                      # Zero-build frontend SPA (deployed to /www/melon-air/)
│   │   ├── index.html                      # Main SPA shell (desktop sidebar, mobile bottom nav, AI/SpeedTest/QR modals)
│   │   ├── portal.html                     # Guest Wi-Fi Captive Portal request page
│   │   ├── css/melon-air.css               # Light / Matte-Dark themes & responsive styles (zero gradients)
│   │   └── js/
│   │       ├── app.js                      # Router, ubus auth, AI drawer, SpeedTest & QR privacy guard
│   │       ├── sim-profiles.js             # Multi-SIM profile cards & cold-swap state manager
│   │       ├── pages/                      # Page modules
│   │       │   ├── overview.js             # Real-time throughput, 5G RF signal, quota & hardware telemetry
│   │       │   ├── sms.js                  # SMS inbox, OTP extraction & webhook forwarding
│   │       │   ├── clash.js                # Clash (Mihomo) subscriptions, latency sort, rules & allowlist
│   │       │   ├── cellular.js             # 5G SA/NSA/LTE lock, band lock, quota, APN/TTL & neighbor scan
│   │       │   ├── wifi.js                 # Hotspot, Captive Portal queue, unified device table & USB/WireGuard
│   │       │   ├── network.js              # Mobile "Network" hub page
│   │       │   ├── mobile.js               # Mobile guest approvals, connected devices & device details
│   │       │   └── settings.js             # CPU thermal profile, TCP BBR, LED, Cloud AI config & LuCI link
│   │       └── *.js                        # ubus client, UCI write verifier, wireless/lock/traffic helpers
│   │
│   ├── backend/                            # OpenWrt router-side services & deployer
│   │   ├── deploy-to-f50.sh                # Idempotent installer & uninstaller (never touches stock LuCI)
│   │   ├── CONTRACT.md                     # Frontend/backend ubus RPC contract
│   │   ├── usr/libexec/rpcd/melonair       # Core rpcd service (clients, QoS, Clash allowlist, Portal, SpeedTest)
│   │   ├── usr/libexec/melon-air-sub       # ucode ClashMo-style subscription fetcher & YAML sanitizer
│   │   ├── usr/libexec/melon-air-agent     # ucode Skill-based AI Agent (12 read-only tools + confirm cards)
│   │   ├── usr/libexec/melon-air-sim       # Cold SIM-swap detector & per-card quota persistence
│   │   ├── etc/init.d/melon-air-sim        # Boot init script for per-SIM metering
│   │   ├── usr/share/rpcd/acl.d/melon-air.json  # OpenWrt ubus ACL grants
│   │   └── www/cgi-bin/
│   │       ├── melon-air-captive           # Captive Portal HTTP 302 auto-popup & self-peer MAC resolver
│   │       └── melon-air-peer              # Authenticated admin peer MAC lookup CGI
│   │
│   └── dev/                                # Local development mock & automated QA
│       ├── mock-ubus-server.mjs            # Standalone mock ubus server for hardware-free UI preview
│       └── verify-*.mjs                    # Chrome CDP regression & responsive verification suites
│
├── docs/
│   ├── assets/architecture.svg             # Animated pulse-signal system architecture diagram
│   └── UI/                                 # UI specs, interactive prototypes & visual references
│       ├── melon-air-ui-design-spec.html   # Full desktop + mobile UI/UX specification
│       ├── prototype.html                  # Interactive UI prototype
│       ├── logo-picker.html                # SVG logo exploration
│       └── assets/                         # Desktop & mobile reference mockups
│
└── F50/                                    # LOCAL ONLY (.gitignore excluded — NEVER committed to Git)
    ├── backups/                            # Pre-jailbreak stock partition/NV backups & pre-deploy snapshots
    ├── downloads/                          # Downgrade unlock packages, Magisk APK & OpenWrt firmware images
    ├── zte-f50-toolkit/                    # ZTE F50 jailbreak, root & partition backup toolkit
    └── mu300-linux/                        # Upstream OpenWrt 25.12 + Linux 6.18 LTS firmware project
```

> **Security Note**: If you keep your own ZTE F50 partition dumps or flashing tools inside `F50/`, always preserve the `F50/` rule in `.gitignore` to avoid leaking device IMEIs, modem NV calibrations, or personal credentials.

---

## Key Features

- **Real-Time Overview & Built-In SpeedTest**
  - Live upload/download waveform, 5G RF metrics (RSRP / SINR / band), SoC temperature, and data quota at a glance.
  - On-router `curl` SpeedTest comparing **5G Direct**, **Clash Proxy**, and **Dual-Link Side-by-Side**.
- **Clash (Mihomo) Proxy Center**
  - **ClashMo-Style Multi-Subscription Manager**: HTTPS subscription fetching with usage/expiry headers, compact multi-column card grid, local YAML upload, and automatic YAML indentation & Unicode emoji flag sanitization.
  - **Native Concurrent Latency Testing & Sorting**: Fast Mihomo `/group/<name>/delay` testing with one-click latency sorting.
  - **Opt-In Device Allowlist**: Newly connected devices default to 5G direct routing; only devices explicitly enabled by the admin traverse Clash (`clash-allow.conf` + `nftables`).
- **Wi-Fi Hotspot, Captive Portal & Unified Device Control**
  - **Privacy-Guarded Wi-Fi QR Code**: Hidden by default (never rendered into DOM until revealed) with a **60-second auto-hide countdown** and instant mask on tab switch or backgrounding.
  - **Captive Portal Guest Approval**: Unapproved Wi-Fi clients are intercepted and automatically prompted via HTTP 302 to `portal.html`; admins set nickname, QoS limit, Clash/Direct policy, and TTL in one click. Timed grants expire at the exact second in Linux `nftables` (`flags timeout`).
  - **Unified Access Device Table**: Single record per MAC combining online/offline status, real-time rate, QoS cap, Clash toggle, and revoke/block actions, with USB host devices permanently exempted.
- **5G Cellular & Multi-SIM Profiles**
  - Compact multi-column SIM profile cards that preserve per-card nickname, plan, APN, band locks, and data quota across cold SIM swaps.
  - 5G SA / NSA / LTE-only mode lock, band locking, outbound TTL spoofing (64/128), and neighbor cell scanning.
- **SMS Inbox & Webhook Forwarding**
  - Threaded SMS viewer, automatic OTP extraction with one-click copy, and configurable remote webhook forwarding.
- **Skill-Based Router AI Agent (Opt-In)**
  - Connects to any user-supplied OpenAI-compatible API (key stored locally at `0600`).
  - Equipped with **12 read-only, secret-redacted Skill tools** (clients, Clash proxies/rules/connections/subs, Wi-Fi config & channel scan, 5G RF, quota/TTL, recent SMS, system status & sanitized logs), breathing thinking animation, and collapsible tool-call trace.
  - All write recommendations render as **human-confirmed action cards** — never auto-executed and strictly blocked from destructive actions.

---

## Quick Start

### 1. Local Browser Preview (No Hardware Required)

Requires Node.js 20+:

```bash
cd melon-air-ui
node dev/mock-ubus-server.mjs --port 8787
```

Open `http://127.0.0.1:8787/` to explore both desktop and mobile interfaces (leave password empty or enter any value in mock mode).

### 2. Deploy to ZTE F50 (OpenWrt)

Ensure your F50 is running OpenWrt 25.12 (`mu300-linux`) and reachable via SSH (`root@192.168.77.1` by default):

```bash
cd melon-air-ui/backend
./deploy-to-f50.sh --host root@192.168.77.1
```

After deployment:
- **Melon Air Console**: `http://192.168.77.1/melon-air/`
- **Stock LuCI (untouched)**: `http://192.168.77.1/cgi-bin/luci`

To uninstall cleanly without affecting stock LuCI:

```bash
./deploy-to-f50.sh --host root@192.168.77.1 --uninstall
```

### 3. Run Automated Regression Tests

```bash
cd melon-air-ui
node --experimental-websocket dev/verify-cdp.mjs
node --experimental-websocket dev/verify-v21-cdp.mjs
```

---

## License & Credits

- Frontend and custom backend scripts are released under the **MIT License**.
- Built on top of the OpenWrt ecosystem and upstream `mu300-linux` hardware/modem (`mu300dash`) and Mihomo integrations.
