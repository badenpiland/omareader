#!/usr/bin/env bash
# Install into a few browsers in a throwaway home, then uninstall.
set -euo pipefail

ROOT="$(cd -- "$(dirname -- "$0")/.." && pwd)"
WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"' EXIT

EXT_JSON="mhglniaepbokfgnpeennihlifandcgjh.json"
HOST_JSON="com.bhp.omareader.json"
HOME_DIR="$WORK/home"
CONFIG="$HOME_DIR/.config"
printf 'crx\n' > "$WORK/omareader.crx"

BIN="$WORK/bin"
mkdir -p "$BIN"
cat > "$BIN/sudo" <<'EOS'
#!/bin/bash
printf '%s\n' sudo-called >> "${OMAREADER_SUDO_LOG:?}"
exit 99
EOS
chmod +x "$BIN/sudo"

run() {
  HOME="$HOME_DIR" \
    XDG_CONFIG_HOME="$CONFIG" \
    OMAREADER_SYSTEM=no \
    OMAREADER_SUDO_LOG="$WORK/sudo-called" \
    OMAREADER_CRX="$WORK/omareader.crx" \
    PATH="$BIN:$PATH" \
    "$@"
}

mkdir -p "$CONFIG"
for browser in chromium brave brave-origin edge chrome helium; do
  run env OMAREADER_BROWSER="$browser" "$ROOT/install.sh" >/dev/null
done
# A picker's separate instance, and files that are not Omareader's.
mkdir -p "$CONFIG/brave-work/External Extensions" "$CONFIG/brave-work/NativeMessagingHosts"
cp "$CONFIG/chromium/External Extensions/$EXT_JSON" "$CONFIG/brave-work/External Extensions/$EXT_JSON"
cp "$CONFIG/chromium/NativeMessagingHosts/$HOST_JSON" "$CONFIG/brave-work/NativeMessagingHosts/$HOST_JSON"
printf '{}\n' > "$CONFIG/chromium/External Extensions/other.json"
printf '{}\n' > "$CONFIG/chromium/NativeMessagingHosts/other.json"
mkdir -p "$HOME_DIR/.local/share/other"

test -f "$CONFIG/BraveSoftware/Brave-Origin/External Extensions/$EXT_JSON"
test -f "$CONFIG/net.imput.helium/External Extensions/$EXT_JSON"
test -f "$HOME_DIR/.local/share/omareader/omareader-host"

run "$ROOT/uninstall.sh" >"$WORK/out"
grep -q "Omareader uninstalled" "$WORK/out"
for dir in chromium BraveSoftware/Brave-Browser BraveSoftware/Brave-Origin microsoft-edge google-chrome net.imput.helium brave-work; do
  test ! -e "$CONFIG/$dir/External Extensions/$EXT_JSON"
  test ! -e "$CONFIG/$dir/NativeMessagingHosts/$HOST_JSON"
done
test ! -e "$HOME_DIR/.local/share/omareader"
test -f "$CONFIG/chromium/External Extensions/other.json"
test -f "$CONFIG/chromium/NativeMessagingHosts/other.json"
test -d "$HOME_DIR/.local/share/other"
test ! -e "$WORK/sudo-called"

# A second run finds nothing and still succeeds.
run "$ROOT/uninstall.sh" >"$WORK/out2"
grep -q "Nothing to remove" "$WORK/out2"

echo "uninstall checked"

# System folders: the Chrome copy and an omareader-bin package.
SYSROOT="$WORK/root"
EXT_SYS=(
  "usr/share/google-chrome/extensions/$EXT_JSON"
  "usr/share/chromium/extensions/$EXT_JSON"
  "usr/share/microsoft-edge/extensions/$EXT_JSON"
  "etc/chromium/native-messaging-hosts/$HOST_JSON"
  "etc/opt/chrome/native-messaging-hosts/com.bhp.omareader.pkg.json"
  "etc/opt/edge/native-messaging-hosts/$HOST_JSON"
  "usr/lib/omareader/omareader-host"
  "usr/share/omareader/omareader.crx"
)
seed_system() {
  rm -rf "$SYSROOT"
  local rel
  for rel in "${EXT_SYS[@]}"; do
    mkdir -p "$SYSROOT/$(dirname -- "$rel")"
    printf '{}\n' > "$SYSROOT/$rel"
  done
  printf '{}\n' > "$SYSROOT/usr/share/chromium/extensions/other.json"
}
cat > "$BIN/sudo-run" <<'EOS'
#!/bin/bash
printf '%s\n' sudo-called >> "${OMAREADER_SUDO_LOG:?}"
exec "$@"
EOS
chmod +x "$BIN/sudo-run"

# Not packaged, no terminal: print the command, touch nothing.
seed_system
rm -f "$WORK/sudo-called"
run env OMAREADER_SYSROOT="$SYSROOT" OMAREADER_SYSTEM=ask "$ROOT/uninstall.sh" </dev/null >"$WORK/out3" 2>"$WORK/err3"
test ! -s "$WORK/err3"
grep -q "^sudo rm -rf .*usr/share/chromium/extensions/$EXT_JSON" "$WORK/out3"
grep -q "etc/opt/chrome/native-messaging-hosts/com.bhp.omareader.pkg.json" "$WORK/out3"
test -f "$SYSROOT/usr/share/chromium/extensions/$EXT_JSON"
test ! -e "$WORK/sudo-called"

# Not packaged, accepted: removed with sudo.
mkdir -p "$WORK/bin-sudo"
ln -sf "$BIN/sudo-run" "$WORK/bin-sudo/sudo"
run env PATH="$WORK/bin-sudo:$PATH" OMAREADER_SYSROOT="$SYSROOT" OMAREADER_SYSTEM=yes "$ROOT/uninstall.sh" >"$WORK/out4"
for rel in "${EXT_SYS[@]}"; do
  test ! -e "$SYSROOT/$rel"
done
test ! -e "$SYSROOT/usr/lib/omareader"
test -f "$SYSROOT/usr/share/chromium/extensions/other.json"
test -f "$WORK/sudo-called"
grep -q "Omareader uninstalled" "$WORK/out4"

# Packaged: point at pacman -R and leave the package's files alone.
seed_system
rm -f "$WORK/sudo-called"
mkdir -p "$WORK/bin-pacman"
cat > "$WORK/bin-pacman/pacman" <<'EOS'
#!/bin/bash
case "$1" in
  -Qq) [[ "$2" == omareader-bin ]] ;;
  -Qqo) [[ "$2" != */usr/share/google-chrome/* ]] ;;
  *) exit 1 ;;
esac
EOS
chmod +x "$WORK/bin-pacman/pacman"
run env PATH="$WORK/bin-pacman:$WORK/bin-sudo:$PATH" OMAREADER_SYSROOT="$SYSROOT" OMAREADER_SYSTEM=yes "$ROOT/uninstall.sh" >"$WORK/out5"
grep -q "sudo pacman -R omareader-bin" "$WORK/out5"
test -f "$SYSROOT/usr/share/chromium/extensions/$EXT_JSON"
test -f "$SYSROOT/usr/lib/omareader/omareader-host"
test ! -e "$SYSROOT/usr/share/google-chrome/extensions/$EXT_JSON"
if grep -q "Omareader uninstalled" "$WORK/out5"; then
  echo "said uninstalled while the package is still installed" >&2
  exit 1
fi

echo "uninstall system folders checked"
