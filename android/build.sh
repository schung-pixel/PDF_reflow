#!/bin/bash
# APK를 만든다. Gradle 없이 SDK 도구만 쓴다. 처음에는 fetch-libs.sh가 라이브러리를 받는다.
#   bash android/build.sh          시험용 서명(에뮬레이터)
#   bash android/build.sh release  배포용 빌드(폰에 설치). 암호를 묻지 않는다.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"; root="$(dirname "$here")"
sdk="$HOME/Library/Android/sdk"; tools="$sdk/build-tools/36.0.0"; jar="$sdk/platforms/android-36/android.jar"
export JAVA_HOME="$HOME/Library/Java/apk-jdk/Contents/Home"; export PATH="$JAVA_HOME/bin:$PATH"
mode="${1:-test}"
work="$(mktemp -d)"; trap 'rm -rf "$work"' EXIT
mkdir -p "$work/assets/web" "$work/classes" "$work/dex" "$here/out"
debug=(); [ "$mode" = release ] || debug=(--debug-mode)

# 라이브러리(libs.lock)를 푼다. 저장소 경로의 한글 때문에 임시 폴더로 옮겨 쓴다.
bash "$here/fetch-libs.sh"
mkdir -p "$work/jars" "$work/aar" "$work/gen" "$work/java-res"
cp "$here"/libs/*.jar "$work/jars/"
libres=(); packages=""
for f in "$here"/libs/*.aar; do
  n="$(basename "$f" .aar)"; d="$work/aar/$n"; mkdir -p "$d"
  unzip -q "$f" -d "$d"
  cp "$d/classes.jar" "$work/jars/$n.jar"
  packages="$packages${packages:+:}$(sed -n 's/.*package="\([^"]*\)".*/\1/p' "$d/AndroidManifest.xml" | head -1)"
  if [ -n "$(find "$d/res" -type f 2>/dev/null)" ]; then
    "$tools/aapt2" compile --dir "$d/res" -o "$work/aar/$n.zip"
    libres+=(-R "$work/aar/$n.zip")
  fi
done
classpath="$jar$(printf ':%s' "$work"/jars/*.jar)"

# 웹앱을 그대로 담는다. 서비스 워커는 APK에서 쓰지 않는다.
cp -R "$root/index.html" "$root/manifest.webmanifest" "$root/css" "$root/js" "$root/icons" "$root/vendor" "$work/assets/web/"
# Word 파일을 PDF로 바꾸는 화면과 변환기(Word.java).
mkdir -p "$work/assets/word" "$work/office"
cp "$here"/word/* "$work/assets/word/"
tar -xzf "$here"/libs/matbee_libreoffice-converter-*.tgz -C "$work/office" \
  package/dist/browser.worker.global.js package/wasm/soffice.js package/wasm/soffice.worker.js package/wasm/soffice.wasm package/wasm/soffice.data
mv "$work"/office/package/dist/* "$work"/office/package/wasm/* "$work/assets/word/"
# HWP 파일을 PDF로 바꾸는 화면과 엔진(Hwp.java).
mkdir -p "$work/assets/hwp" "$work/rhwp"
cp -R "$here"/hwp/. "$work/assets/hwp/"
tar -xzf "$here"/libs/rhwp_core-*.tgz -C "$work/rhwp" package/rhwp.js package/rhwp_bg.wasm package/LICENSE package/notices
mv "$work"/rhwp/package/* "$work/assets/hwp/"
find "$work/assets" -name '.DS_Store' -delete

"$tools/aapt2" compile --dir "$here/res" -o "$work/res.zip"
"$tools/aapt2" link -o "$work/base.apk" -I "$jar" --manifest "$here/AndroidManifest.xml" -A "$work/assets" \
  --min-sdk-version 30 --target-sdk-version 36 --version-code "$(( $(date +%s) / 60 ))" --version-name "$(date +%Y.%m.%d)" ${debug[@]+"${debug[@]}"} \
  -c ko --java "$work/gen" --extra-packages "$packages" --auto-add-overlay "${libres[@]}" -R "$work/res.zip"
(cd "$here" && javac -nowarn -Xlint:-options -source 11 -target 11 -encoding utf-8 -classpath "$classpath" -d "$work/classes" $(find src "$work/gen" -name '*.java'))
"$tools/d8" --release --lib "$jar" --min-api 30 --output "$work/dex" $(find "$work/classes" -name '*.class') "$work"/jars/*.jar
(cd "$work/dex" && zip -q "$work/base.apk" classes*.dex)
# 라이브러리가 실행 중에 찾아 읽는 목록(META-INF/services)은 APK에도 있어야 한다.
for f in "$work"/jars/*.jar; do unzip -qo "$f" 'META-INF/services/*' -d "$work/java-res" 2>/dev/null || true; done
if [ -d "$work/java-res/META-INF" ]; then (cd "$work/java-res" && zip -qr "$work/base.apk" META-INF); fi
"$tools/zipalign" -f 4 "$work/base.apk" "$work/aligned.apk"

if [ "$mode" = release ]; then
  # 개발용 기본 키(암호가 고정값 android)로 서명해 암호를 묻지 않는다. 키가 바뀌면 덮어 설치할 수 없으니 이 파일을 보관한다.
  key="$HOME/.android/debug.keystore"; out="$here/out/pdf-reflow.apk"
  [ -f "$key" ] || { echo "서명 키가 없습니다: $key (보관해 둔 파일을 되살리세요)"; exit 1; }
  "$tools/apksigner" sign --ks "$key" --ks-key-alias androiddebugkey --ks-pass pass:android --out "$out" "$work/aligned.apk"
else
  key="$HOME/.android/pdfreflow-test.keystore"; out="$here/out/pdf-reflow-test.apk"
  mkdir -p "$HOME/.android"
  [ -f "$key" ] || keytool -genkeypair -keystore "$key" -storepass android -keypass android -alias test -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=test" >/dev/null 2>&1
  "$tools/apksigner" sign --ks "$key" --ks-pass pass:android --out "$out" "$work/aligned.apk"
fi
rm -f "$out.idsig"
echo "만듦: $out ($(du -h "$out" | cut -f1))"
