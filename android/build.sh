#!/bin/bash
# APK를 만든다. Gradle 없이 SDK 도구만 쓴다.
#   bash android/build.sh          시험용 서명(에뮬레이터)
#   bash android/build.sh release  배포용 서명(폰에 설치). 키 암호를 묻는다.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$(dirname "$here")"
sdk="$HOME/Library/Android/sdk"; tools="$sdk/build-tools/36.0.0"; jar="$sdk/platforms/android-36/android.jar"
export JAVA_HOME="$HOME/Library/Java/apk-jdk/Contents/Home"; export PATH="$JAVA_HOME/bin:$PATH"
mode="${1:-test}"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
mkdir -p "$work/assets/web" "$work/classes" "$work/dex" "$here/out"
debug=(); [ "$mode" = release ] || debug=(--debug-mode)

# 웹앱을 그대로 담는다. 서비스 워커는 APK에서 쓰지 않는다.
cp -R "$root/index.html" "$root/manifest.webmanifest" "$root/css" "$root/js" "$root/icons" "$root/vendor" "$work/assets/web/"
find "$work/assets" -name '.DS_Store' -delete

"$tools/aapt2" compile --dir "$here/res" -o "$work/res.zip"
"$tools/aapt2" link -o "$work/base.apk" -I "$jar" --manifest "$here/AndroidManifest.xml" -A "$work/assets" \
  --min-sdk-version 30 --target-sdk-version 36 --version-code "$(( $(date +%s) / 60 ))" --version-name "$(date +%Y.%m.%d)" ${debug[@]+"${debug[@]}"} "$work/res.zip"
(cd "$here" && javac -Xlint:-options -source 11 -target 11 -encoding utf-8 -classpath "$jar" -d "$work/classes" $(find src -name '*.java'))
"$tools/d8" --release --lib "$jar" --min-api 30 --output "$work/dex" $(find "$work/classes" -name '*.class')
(cd "$work/dex" && zip -q "$work/base.apk" classes.dex)
"$tools/zipalign" -f 4 "$work/base.apk" "$work/aligned.apk"

if [ "$mode" = release ]; then
  key="$HOME/.android/pdfreflow-release.keystore"; out="$here/out/pdf-reflow.apk"
  [ -f "$key" ] || { echo "서명 키가 없습니다. 먼저 bash android/make-key.sh 를 실행하세요."; exit 1; }
  "$tools/apksigner" sign --ks "$key" --out "$out" "$work/aligned.apk"
else
  key="$HOME/.android/pdfreflow-test.keystore"; out="$here/out/pdf-reflow-test.apk"
  mkdir -p "$HOME/.android"
  [ -f "$key" ] || keytool -genkeypair -keystore "$key" -storepass android -keypass android -alias test -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=test" >/dev/null 2>&1
  "$tools/apksigner" sign --ks "$key" --ks-pass pass:android --out "$out" "$work/aligned.apk"
fi
rm -f "$out.idsig"
echo "만듦: $out ($(du -h "$out" | cut -f1))"
