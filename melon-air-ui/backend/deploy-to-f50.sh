#!/bin/sh
# deploy-to-f50.sh -- Idempotent deployer & uninstaller for Melon-Air UI on ZTE F50 OpenWrt.
#
# Installs ONLY:
#   - /www/melon-air/                        (frontend static assets)
#   - /www/cgi-bin/melon-air-peer           (read-only peer lookup)
#   - /etc/init.d/melon-air-sim and /usr/libexec/melon-air-sim (opt-in only)
#   - /usr/libexec/rpcd/melonair             (custom rpcd backend)
#   - /usr/share/melon-air/clash/.curlrc     (subscription client identifier)
#   - /usr/share/rpcd/acl.d/melon-air.json   (ubus ACL grant)
#
# Never modifies /cgi-bin/luci, /www/index.html, or stock luci-app-mu300 files.

set -eu

SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
PROJECT_DIR=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd)

TARGET="${F50_HOST:-root@192.168.77.1}"
SSH_PORT="${F50_PORT:-22}"
MODE="install"
PURGE=0
DRY_RUN=0

usage() {
    cat <<EOF
Usage: $0 [options]

Options:
  --host <user@ip>   Target SSH host (default: $TARGET)
  --port <port>      SSH port (default: $SSH_PORT)
  --uninstall        Remove Melon-Air files and nftables rules (keeps /etc/melon-air)
  --purge            With --uninstall, also delete /etc/melon-air config & keys
  --dry-run          Print actions without connecting to the device
  -h, --help         Show this help
EOF
}

while [ $# -gt 0 ]; do
    case "$1" in
        --host)      TARGET="${2:-}"; shift 2 ;;
        --port)      SSH_PORT="${2:-}"; shift 2 ;;
        --uninstall) MODE="uninstall"; shift ;;
        --purge)     PURGE=1; shift ;;
        --dry-run)   DRY_RUN=1; shift ;;
        -h|--help)   usage; exit 0 ;;
        *)           echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
    esac
done

SSH_OPTS="-p $SSH_PORT -o ConnectTimeout=8 -o ServerAliveInterval=5"
SCP_OPTS="-P $SSH_PORT -o ConnectTimeout=8"

run_ssh() {
    if [ "$DRY_RUN" = 1 ]; then
        echo "[dry-run] ssh $SSH_OPTS $TARGET -- $*"
    else
        # shellcheck disable=SC2086
        ssh $SSH_OPTS "$TARGET" "$@"
    fi
}

run_scp() {
    if [ "$DRY_RUN" = 1 ]; then
        echo "[dry-run] scp $SCP_OPTS $*"
    else
        # shellcheck disable=SC2086
        scp $SCP_OPTS "$@"
    fi
}

do_uninstall() {
    echo "==> Uninstalling Melon-Air from $TARGET ..."
    local purge_cmd=""
    if [ "$PURGE" = 1 ]; then
        purge_cmd="rm -rf /etc/melon-air /var/run/melon-air;"
    else
        purge_cmd="rm -rf /var/run/melon-air;"
    fi
    run_ssh "set -e
        if [ -f /usr/libexec/melon-air-sim ]; then
            /usr/libexec/rpcd/melonair sim-unmanage
            rm -f /etc/init.d/melon-air-sim /usr/libexec/melon-air-sim
        fi
        if [ -f /etc/init.d/melon-air ]; then
            /etc/init.d/melon-air disable 2>/dev/null || true
            rm -f /etc/init.d/melon-air
        fi
        rm -rf /www/melon-air /www/melon-air.new /www/melon-air.old
        rm -f /www/cgi-bin/melon-air-peer /www/cgi-bin/melon-air-captive /usr/libexec/rpcd/melonair /usr/libexec/melon-air-sub /usr/libexec/melon-air-agent /usr/libexec/melon-air-speedtest /usr/share/rpcd/acl.d/melon-air.json /usr/share/melon-air/clash/.curlrc
        if [ "$(uci -q get uhttpd.main.error_page 2>/dev/null)" = "/cgi-bin/melon-air-captive" ]; then
            uci -q delete uhttpd.main.error_page 2>/dev/null || true
            uci -q commit uhttpd 2>/dev/null || true
            /etc/init.d/uhttpd reload 2>/dev/null || true
        fi
        $purge_cmd
        if command -v nft >/dev/null 2>&1; then
            nft delete table inet melonair_qos 2>/dev/null || true
            nft delete table inet melonair_bypass 2>/dev/null || true
            nft delete table inet melon_portal 2>/dev/null || true
        fi
        if command -v tc >/dev/null 2>&1; then
            tc qdisc del dev br-lan root 2>/dev/null || true
        fi
        if command -v ip >/dev/null 2>&1; then
            while ip -4 rule del pref 500 lookup main 2>/dev/null; do :; done
        fi
        /etc/init.d/rpcd restart
    "
    echo "==> Uninstall complete. Stock LuCI (/cgi-bin/luci) and luci-app-mu300 untouched."
}

do_install() {
    local www_src="$PROJECT_DIR/www/melon-air"
    local peer_src="$SCRIPT_DIR/www/cgi-bin/melon-air-peer"
    local captive_src="$SCRIPT_DIR/www/cgi-bin/melon-air-captive"
    local rpcd_src="$SCRIPT_DIR/usr/libexec/rpcd/melonair"
    local sub_src="$SCRIPT_DIR/usr/libexec/melon-air-sub"
    local agent_src="$SCRIPT_DIR/usr/libexec/melon-air-agent"
    local speedtest_src="$SCRIPT_DIR/usr/libexec/melon-air-speedtest"
    local acl_src="$SCRIPT_DIR/usr/share/rpcd/acl.d/melon-air.json"
    local curl_src="$SCRIPT_DIR/usr/share/melon-air/clash/.curlrc"

    [ -f "$peer_src" ] || { echo "Missing $peer_src" >&2; exit 1; }
    [ -f "$captive_src" ] || { echo "Missing $captive_src" >&2; exit 1; }
    [ -f "$rpcd_src" ] || { echo "Missing $rpcd_src" >&2; exit 1; }
    [ -f "$sub_src" ]  || { echo "Missing $sub_src" >&2; exit 1; }
    [ -f "$agent_src" ] || { echo "Missing $agent_src" >&2; exit 1; }
    [ -f "$speedtest_src" ] || { echo "Missing $speedtest_src" >&2; exit 1; }
    [ -f "$acl_src" ]  || { echo "Missing $acl_src" >&2; exit 1; }
    [ -f "$curl_src" ] || { echo "Missing $curl_src" >&2; exit 1; }
    [ -d "$www_src" ]  || { echo "Missing $www_src (frontend assets not built yet)" >&2; exit 1; }

    echo "==> Checking syntax locally ..."
    sh -n "$peer_src"
    sh -n "$captive_src"
    sh -n "$rpcd_src"
    sh -n "$speedtest_src"
    sh -n "$SCRIPT_DIR/usr/libexec/melon-air-sim"
    sh -n "$SCRIPT_DIR/etc/init.d/melon-air-sim"
    sh -n "$SCRIPT_DIR/etc/init.d/melon-air"
    if command -v python3 >/dev/null 2>&1; then
        python3 -m json.tool "$acl_src" >/dev/null
    fi

    echo "==> Deploying Melon-Air to $TARGET ..."
    run_ssh "set -e
        umask 022
        mkdir -p /www/cgi-bin /usr/libexec/rpcd /usr/share/rpcd/acl.d /usr/share/melon-air/clash /www/melon-air.new
        (umask 077; mkdir -p /etc/melon-air /var/run/melon-air)
    "

    # Upload rpcd script and ACL atomically via staging files
    run_scp "$peer_src" "$TARGET:/www/cgi-bin/melon-air-peer.new"
    run_scp "$captive_src" "$TARGET:/www/cgi-bin/melon-air-captive.new"
    run_scp "$SCRIPT_DIR/usr/libexec/melon-air-sim" "$TARGET:/usr/libexec/melon-air-sim.new"
    run_scp "$SCRIPT_DIR/etc/init.d/melon-air-sim" "$TARGET:/etc/init.d/melon-air-sim.new"
    run_scp "$SCRIPT_DIR/etc/init.d/melon-air" "$TARGET:/etc/init.d/melon-air.new"
    run_scp "$rpcd_src" "$TARGET:/usr/libexec/rpcd/melonair.new"
    run_scp "$sub_src"  "$TARGET:/usr/libexec/melon-air-sub.new"
    run_scp "$agent_src" "$TARGET:/usr/libexec/melon-air-agent.new"
    run_scp "$speedtest_src" "$TARGET:/usr/libexec/melon-air-speedtest.new"
    run_scp "$acl_src"  "$TARGET:/usr/share/rpcd/acl.d/melon-air.json.new"
    run_scp "$curl_src" "$TARGET:/usr/share/melon-air/clash/.curlrc.new"

    # Upload frontend static directory via tar-over-SSH (works with busybox tar on OpenWrt)
    if [ "$DRY_RUN" = 1 ]; then
        echo "[dry-run] COPYFILE_DISABLE=1 tar -C $www_src -cf - . | ssh $SSH_OPTS $TARGET 'tar -C /www/melon-air.new -xf -'"
    else
        # shellcheck disable=SC2086
        COPYFILE_DISABLE=1 tar -C "$www_src" -cf - . | ssh $SSH_OPTS "$TARGET" "tar -C /www/melon-air.new -xf -"
    fi

    # Atomic swap & rpcd reload (never touches /cgi-bin/luci or luci-app-mu300)
    run_ssh "set -e
        chmod 0755 /www/cgi-bin/melon-air-peer.new /www/cgi-bin/melon-air-captive.new /usr/libexec/rpcd/melonair.new
        mv -f /www/cgi-bin/melon-air-peer.new /www/cgi-bin/melon-air-peer
        mv -f /www/cgi-bin/melon-air-captive.new /www/cgi-bin/melon-air-captive
        if [ -z "$(uci -q get uhttpd.main.error_page 2>/dev/null)" ]; then
            uci set uhttpd.main.error_page='/cgi-bin/melon-air-captive'
            uci commit uhttpd
            /etc/init.d/uhttpd reload
        fi
        chmod 0644 /usr/share/rpcd/acl.d/melon-air.json.new
        chmod 0755 /etc/init.d/melon-air-sim.new /etc/init.d/melon-air.new
        chmod 0644 /usr/libexec/melon-air-sim.new
        mv -f /etc/init.d/melon-air-sim.new /etc/init.d/melon-air-sim
        mv -f /etc/init.d/melon-air.new /etc/init.d/melon-air
        /etc/init.d/melon-air enable 2>/dev/null || true
        /etc/init.d/melon-air start 2>/dev/null || true
        mv -f /usr/libexec/melon-air-sim.new /usr/libexec/melon-air-sim
        chmod 0644 /usr/share/melon-air/clash/.curlrc.new
        mv -f /usr/share/melon-air/clash/.curlrc.new /usr/share/melon-air/clash/.curlrc
        chmod 0755 /usr/libexec/melon-air-sub.new /usr/libexec/melon-air-agent.new /usr/libexec/melon-air-speedtest.new
        mv -f /usr/libexec/melon-air-sub.new /usr/libexec/melon-air-sub
        mv -f /usr/libexec/melon-air-agent.new /usr/libexec/melon-air-agent
        mv -f /usr/libexec/melon-air-speedtest.new /usr/libexec/melon-air-speedtest
        mv -f /usr/libexec/rpcd/melonair.new /usr/libexec/rpcd/melonair
        mv -f /usr/share/rpcd/acl.d/melon-air.json.new /usr/share/rpcd/acl.d/melon-air.json
        rm -rf /www/melon-air.old
        [ -d /www/melon-air ] && mv /www/melon-air /www/melon-air.old
        mv /www/melon-air.new /www/melon-air
        rm -rf /www/melon-air.old
        /etc/init.d/rpcd restart
        sleep 1
        ubus list melonair >/dev/null
        echo 'OK: ubus object melonair is registered'
    "

    local host_ip="${TARGET#*@}"
    echo "==> Deploy complete!"
    echo "    Melon-Air UI: http://${host_ip}/melon-air/"
    echo "    Stock LuCI:   http://${host_ip}/cgi-bin/luci (untouched)"
}

if [ "$MODE" = "uninstall" ]; then
    do_uninstall
else
    do_install
fi
