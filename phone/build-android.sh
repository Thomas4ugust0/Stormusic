#!/usr/bin/env bash
set -euo pipefail
APP_DIR="$(cd "$(dirname "$0")/.." && pwd)"
export ANDROID_HOME="${ANDROID_HOME:-$APP_DIR/.android-tools/sdk}"
export ANDROID_USER_HOME="${ANDROID_USER_HOME:-$APP_DIR/.android-tools/android-user}"
export GRADLE_USER_HOME="${GRADLE_USER_HOME:-$APP_DIR/.android-tools/gradle-home}"
VARIANT=Debug
if [ "${1:-}" = "--release" ]; then
  : "${STORMUSIC_RELEASE_KEYSTORE:?Informe o caminho absoluto da chave de release.}"
  : "${STORMUSIC_RELEASE_STORE_PASSWORD:?Informe a senha do keystore.}"
  : "${STORMUSIC_RELEASE_KEY_ALIAS:?Informe o alias da chave.}"
  : "${STORMUSIC_RELEASE_KEY_PASSWORD:?Informe a senha da chave.}"
  VARIANT=Release
elif [ "$#" -ne 0 ]; then
  echo 'Uso: bash phone/build-android.sh [--release]' >&2
  exit 2
fi
if [ -z "${JAVA_HOME:-}" ] && [ -d /data/data/com.termux/files/usr/lib/jvm/java-17-openjdk ]; then
  export JAVA_HOME=/data/data/com.termux/files/usr/lib/jvm/java-17-openjdk
fi
if [ ! -f "$ANDROID_HOME/platforms/android-35/android.jar" ]; then
  echo 'Instale Android SDK platform 35 e build-tools 35.0.0; configure ANDROID_HOME.' >&2
  exit 1
fi
OPTIONS=()
if [ -n "${PREFIX:-}" ] && command -v aapt2 >/dev/null 2>&1; then
  OPTIONS+=("-Pandroid.aapt2FromMavenOverride=$(command -v aapt2)")
fi
cd "$APP_DIR"
mkdir -p "$APP_DIR/.android-tools"
if [ "$VARIANT" = Debug ] && [ ! -f "$APP_DIR/.android-tools/debug.keystore" ]; then
  env -u LD_LIBRARY_PATH keytool -genkeypair -keystore "$APP_DIR/.android-tools/debug.keystore" -storepass android -keypass android -alias androiddebugkey -dname 'CN=Android Debug,O=Android,C=US' -keyalg RSA -keysize 2048 -validity 10000
fi
bash phone/build-quickjs.sh
env -u LD_LIBRARY_PATH npm run build -- --mode android --outDir android/app/build/generated/stormusic/assets/site
env -u LD_LIBRARY_PATH bash android/gradlew -p android "${OPTIONS[@]}" "assemble$VARIANT"
printf '\nAPK: %s/android/app/build/outputs/apk/%s/app-%s.apk\n' "$APP_DIR" "${VARIANT,,}" "${VARIANT,,}"
