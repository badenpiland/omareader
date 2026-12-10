#!/usr/bin/env bash
# Remove what install.sh added, for every browser, not only the default one.
# Browsers drop an external extension on their next start once its file is gone.
set -euo pipefail

HOST_NAME="com.bhp.omareader"
EXT_ID="mhglniaepbokfgnpeennihlifandcgjh"
CONFIG_HOME="${XDG_CONFIG_HOME:-$HOME/.config}"
SHARE="$HOME/.local/share/omareader"
# OMAREADER_SYSROOT prefixes the system paths below, for tests only.
SYSROOT="${OMAREADER_SYSROOT:-}"
PACKAGES=(omareader-bin omareader)

removed=0

remove() {
  local path="$1"
  if [[ -e "$path" || -L "$path" ]]; then
    rm -rf -- "$path"
    echo "Removed $path"
    removed=$((removed + 1))
  fi
}

# Every browser data folder: ~/.config/chromium, ~/.config/BraveSoftware/Brave-Origin,
# and any folder a picker passes with --user-data-dir. Only Omareader's own
# files are removed, so a folder that is not a browser's is left as it was.
shopt -s nullglob
for data_dir in "$CONFIG_HOME"/*/ "$CONFIG_HOME"/*/*/; do
  data_dir="${data_dir%/}"
  remove "$data_dir/External Extensions/${EXT_ID}.json"
  remove "$data_dir/NativeMessagingHosts/${HOST_NAME}.json"
done
shopt -u nullglob

remove "$SHARE"

# Files outside the home folder: the Chrome copy install.sh puts there with
# sudo, and what the omareader-bin package installs. Files a package owns are
# left for the package manager.
system_paths=()
shopt -s nullglob
for path in \
  "$SYSROOT/usr/share/google-chrome/extensions/${EXT_ID}.json" \
  "$SYSROOT/usr/share/chromium/extensions/${EXT_ID}.json" \
  "$SYSROOT/usr/share/microsoft-edge/extensions/${EXT_ID}.json" \
  "$SYSROOT"/etc/chromium/native-messaging-hosts/"${HOST_NAME}"*.json \
  "$SYSROOT"/etc/opt/chrome/native-messaging-hosts/"${HOST_NAME}"*.json \
  "$SYSROOT"/etc/opt/edge/native-messaging-hosts/"${HOST_NAME}"*.json \
  "$SYSROOT/usr/share/omareader" \
  "$SYSROOT/usr/lib/omareader"
do
  if [[ -e "$path" || -L "$path" ]]; then
    system_paths+=("$path")
  fi
done
shopt -u nullglob

installed_package=""
if command -v pacman >/dev/null 2>&1; then
  for package in "${PACKAGES[@]}"; do
    if pacman -Qq "$package" >/dev/null 2>&1; then
      installed_package="$package"
      break
    fi
  done
fi

loose_paths=()
for path in "${system_paths[@]}"; do
  if [[ -n "$installed_package" ]] && pacman -Qqo "$path" >/dev/null 2>&1; then
    continue
  fi
  loose_paths+=("$path")
done

system_accepted() {
  local choice
  case "${OMAREADER_SYSTEM:-ask}" in
    yes) return 0 ;;
    no) return 1 ;;
  esac
  # -r passes without a terminal too, so open it to be sure.
  if ! { : </dev/tty; } 2>/dev/null; then
    return 1
  fi
  printf '%s' "Omareader has files in system folders. Use sudo to remove them? [y/N] " >/dev/tty
  if ! IFS= read -r choice </dev/tty; then
    return 1
  fi
  case "$choice" in
    y | Y | yes | YES) return 0 ;;
    *) return 1 ;;
  esac
}

left=0
if [[ "${#loose_paths[@]}" -gt 0 ]]; then
  if system_accepted && sudo rm -rf -- "${loose_paths[@]}"; then
    printf 'Removed %s\n' "${loose_paths[@]}"
    removed=$((removed + 1))
  else
    echo "Omareader still has files in system folders. To remove them, run:"
    printf 'sudo rm -rf'
    printf ' %q' "${loose_paths[@]}"
    printf '\n'
    left=1
  fi
fi

if [[ -n "$installed_package" ]]; then
  echo "The ${installed_package} package also installs Omareader for every browser. To remove it, run:"
  echo "sudo pacman -R ${installed_package}"
  left=1
fi

if [[ "$left" -eq 1 ]]; then
  echo "Restart your browser once that is done."
elif [[ "$removed" -eq 0 ]]; then
  echo "Omareader's installer files were not found. Nothing to remove."
else
  echo "Omareader uninstalled. Restart your browser to finish."
fi
echo "If you added omareader.crx by hand, remove it from your browser's extensions page."
