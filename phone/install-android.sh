#!/data/data/com.termux/files/usr/bin/bash
set -euo pipefail

APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
APK="$APP_DIR/android/app/build/outputs/apk/debug/app-debug.apk"

if [ ! -r "$APK" ]; then
  echo 'APK não encontrado. Execute primeiro: bash phone/build-android.sh' >&2
  exit 1
fi
if ! command -v termux-open >/dev/null 2>&1; then
  echo 'termux-open não encontrado. Execute este script dentro do Termux.' >&2
  exit 1
fi

echo 'Na lista do Android, escolha Instalador de pacotes (não Termux).'
echo 'Se solicitado, permita instalar apps desta fonte.'
termux-open --view --chooser --content-type application/vnd.android.package-archive "$APK"
