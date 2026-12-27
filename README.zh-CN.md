# Melon Air

<p align="center">
  <a href="./README.md">English</a> | <strong>简体中文</strong>
</p>

专为 **中兴 F50（`MU300HW1.0` / 展锐 UMS9620 / OpenWrt 25.12 + Linux 6.18 LTS）** 打造的独立 Web 管理控制台与 OpenWrt 后端增强套件。

Melon Air 采用零构建原生 ES Module 前端 + OpenWrt `rpcd` / `ucode` 后端架构，支持桌面端完整运维控制台与移动端 9 屏原生质感交互，与系统原生 LuCI（`/cgi-bin/luci`）完全共存、零侵入。

![Melon Air 系统架构图](./docs/assets/architecture.svg)

---

## 目录结构说明

仓库中仅托管开源代码、后端脚本与设计文档；**中兴 F50 原厂备份镜像、越狱/刷机工具与固件二进制文件统一放在本地 `F50/` 目录下，已在 `.gitignore` 中永久忽略**（避免泄露设备 IMEI / NV 校准数据或上传大体积镜像）。

```text
melon-air/
├── melon-air-ui/                           # 【自定义 Web UI 与 OpenWrt 后端核心】
│   ├── www/melon-air/                      # 前端静态资源（零构建，直接部署至 /www/melon-air/）
│   │   ├── index.html                      # SPA 主入口（桌面侧栏 + 移动底栏 + AI/测速/二维码弹窗）
│   │   ├── portal.html                     # 访客 Wi-Fi 扫码准入申请页（Captive Portal）
│   │   ├── css/melon-air.css               # 浅色 / 哑光黑深色双主题与响应式样式（零渐变）
│   │   └── js/
│   │       ├── app.js                      # 路由、ubus 会话鉴权、AI 助手抽屉、测速与二维码防泄露
│   │       ├── sim-profiles.js             # 多 SIM 分卡档案与卡片网格视图
│   │       ├── pages/                      # 各功能页面模块
│   │       │   ├── overview.js             # 概览首页（实时网速、流量、信号、硬件状态）
│   │       │   ├── sms.js                  # 短信收件箱、验证码提取与远程推送配置
│   │       │   ├── clash.js                # Clash (Mihomo) 订阅、节点测速排序、规则与白名单
│   │       │   ├── cellular.js             # 5G 制式/频段锁定、套餐流量、APN/TTL 与邻区扫描
│   │       │   ├── wifi.js                 # 热点设置、访客准入审批、统一准入设备列表与 USB 协议
│   │       │   ├── network.js              # 移动端「网络」聚合页
│   │       │   ├── mobile.js               # 移动端访客审批、已连接设备与设备详情子页
│   │       │   └── settings.js             # CPU 温控、TCP BBR、指示灯、AI API 与原生 LuCI 入口
│   │       └── *.js                        # ubus 客户端、UCI 写入校验、流量/无线/锁频等工具模块
│   │
│   ├── backend/                            # OpenWrt 路由器侧脚本与部署工具
│   │   ├── deploy-to-f50.sh                # 幂等安装与卸载脚本（绝不改动原生 LuCI）
│   │   ├── CONTRACT.md                     # 前后端 ubus 接口契约文档
│   │   ├── usr/libexec/rpcd/melonair       # 核心 rpcd 服务（终端管控、QoS、白名单、Portal、测速等）
│   │   ├── usr/libexec/melon-air-sub       # ucode ClashMo 风格订阅拉取与 YAML 清洗管理器
│   │   ├── usr/libexec/melon-air-agent     # ucode Skill-based 路由器 AI Agent（12 项只读工具 + 安全提议）
│   │   ├── usr/libexec/melon-air-sim       # 冷换卡识别与分卡计量持久化核心
│   │   ├── etc/init.d/melon-air-sim        # 分卡计量开机自启脚本
│   │   ├── usr/share/rpcd/acl.d/melon-air.json  # OpenWrt ubus ACL 权限声明
│   │   └── www/cgi-bin/
│   │       ├── melon-air-captive           # Captive Portal 302 自动弹窗重定向与访客自查 IP/MAC CGI
│   │       └── melon-air-peer              # 已登录管理员来源 MAC 校验 CGI
│   │
│   └── dev/                                # 本地开发 Mock 与自动化验收测试
│       ├── mock-ubus-server.mjs            # 独立本地 Mock ubus 服务器（无需真机即可预览全部 UI）
│       └── verify-*.mjs                    # 基于 Chrome CDP 的桌面端/移动端回归验收脚本
│
├── docs/
│   ├── assets/architecture.svg             # 电子脉冲信号连线 SVG 系统架构图
│   └── UI/                                 # 【UI 设计文档、交互原型与视觉稿】
│       ├── melon-air-ui-design-spec.html   # 完整桌面端 + 移动端 UI/交互规范文档
│       ├── prototype.html                  # 交互原型页
│       ├── logo-picker.html                # SVG Logo 选型页
│       └── assets/                         # 桌面端 6 页 + 移动端 3 组视觉设计参考图
│
└── F50/                                    # 【仅本地保留，.gitignore 已排除，不提交 Git】
    ├── backups/                            # F50 原厂越狱前全分区/NV 备份 & 每次部署前的配置快照
    ├── downloads/                          # 降级解锁包、Magisk APK 与 OpenWrt 刷机固件包
    ├── zte-f50-toolkit/                    # 中兴 F50 越狱、Root 与分区备份工具
    └── mu300-linux/                        # 上游 OpenWrt 25.12 + Linux 6.18 LTS 固件适配工程
```

> **安全提示**：如果你也在本地使用 `F50/` 存放自己的中兴 F50 备份镜像和刷机工具，请务必保持 `.gitignore` 中的 `F50/` 规则，切勿将包含 IMEI、基带校准分区或个人密钥的备份文件提交到任何远程仓库。

---

## 核心功能一览

- **实时概览与一键测网速**
  - 实时上下行速率波形、5G 射频信号（RSRP / SINR / 频段）、机身温度与剩余流量一屏可见；
  - 内置路由器本机 `curl` 测速，支持 **5G 蜂窝直连**、**Clash 代理出口** 与 **双链路对比**。
- **Clash (Mihomo) 代理中心**
  - **ClashMo 风格订阅管理**：支持 HTTPS 订阅拉取、多列卡片网格展示剩余流量与到期日、本地 YAML 上传及 YAML 格式/Emoji 兼容清洗；
  - **原生并发延迟测速与按延迟排序**：支持按策略组一键并发测速并按延迟升序排列；
  - **默认直连白名单策略**：新接入设备默认走 5G 直连，仅由管理员在后台显式开启 Clash 的设备走代理隧道。
- **Wi-Fi 热点、扫码准入审批与统一设备管控**
  - **防泄露 Wi-Fi 二维码**：默认遮罩隐藏且不渲染进 DOM，点击显示后 **60 秒自动隐藏**（切页/切后台立即隐藏）；
  - **Captive Portal 访客审批**：开启后未授权 Wi-Fi 设备自动拦截并触发系统 302 弹窗申请上网，管理员可一站式设置备注、限速、直连/Clash 与有效期；限时放行由 Linux `nftables` 内核原生 `timeout` 到秒自动断网并清理；
  - **单一准入设备列表**：每台设备按 MAC 合并为唯一记录，统一展示在线/离线状态、实时速率、QoS 限速、Clash 开关与撤销/拉黑操作；USB 网卡设备永久豁免防锁死。
- **移动网络与多 SIM 分卡档案**
  - 紧凑多列卡片展示当前卡与历史卡，冷换卡后自动识别并保留旧卡的备注、套餐、APN、频段锁定与流量统计；
  - 支持 5G SA / NSA / 仅 4G 制式切换、频段锁定、出站 TTL 伪装与邻区基站扫描。
- **短信收件箱与远程推送**
  - 短信会话展示、验证码自动提取一键复制、支持配置远程推送 Webhook。
- **Skill-based 路由器 AI 助手（可选 Opt-in）**
  - 对接用户自备的 OpenAI 兼容 API（密钥以 `0600` 仅存路由器本地）；
  - 内置 **12 项只读脱敏 Skill 工具**（实时查询设备列表、Clash 节点/规则/连接/订阅、Wi-Fi 信道扫描、5G 射频、流量/短信与脱敏日志），带思考呼吸动效与可折叠工具调用轨迹；
  - 所有配置修改均需通过二次确认卡片由管理员人工点击执行，严禁自动写入或触碰高危操作。

---

## 快速开始

### 1. 本地浏览器预览（无需连接真机）

需要 Node.js 20+：

```bash
cd melon-air-ui
node dev/mock-ubus-server.mjs --port 8787
```

浏览器打开 `http://127.0.0.1:8787/` 即可完整体验桌面端与移动端 UI（Mock 环境默认密码任意或留空）。

### 2. 部署到中兴 F50（OpenWrt）

确保 F50 已刷入 OpenWrt 25.12（`mu300-linux`）且可通过 SSH 访问（默认 `root@192.168.77.1`）：

```bash
cd melon-air-ui/backend
./deploy-to-f50.sh --host root@192.168.77.1
```

部署完成后：
- **Melon Air 控制台**：`http://192.168.77.1/melon-air/`
- **原生 LuCI（完全不受影响）**：`http://192.168.77.1/cgi-bin/luci`

如需卸载（恢复纯原生系统，不触碰原生 LuCI）：

```bash
./deploy-to-f50.sh --host root@192.168.77.1 --uninstall
```

### 3. 运行自动化回归测试

```bash
cd melon-air-ui
node --experimental-websocket dev/verify-cdp.mjs
node --experimental-websocket dev/verify-v21-cdp.mjs
```

---

## 许可与致谢

- 本项目面向中兴 F50 OpenWrt 社区开源，前端与自定义后端脚本按 MIT 协议开放。
- 底层硬件适配、基带服务（`mu300dash`）与 VPN 核心集成基于上游 `mu300-linux` 与 OpenWrt 生态。
