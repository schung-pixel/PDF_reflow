#!/bin/bash
# 배포용 서명 키를 한 번만 만든다. 암호는 직접 정해 입력한다.
# 키 파일과 암호를 잃으면 새 버전을 덮어 설치할 수 없으니 따로 백업한다.
set -euo pipefail
key="$HOME/.android/pdfreflow-release.keystore"
[ -f "$key" ] && { echo "이미 있습니다: $key"; exit 0; }
mkdir -p "$HOME/.android"
"$HOME/Library/Java/apk-jdk/Contents/Home/bin/keytool" -genkeypair -keystore "$key" -alias pdfreflow \
  -keyalg RSA -keysize 4096 -validity 20000 -dname "CN=PDF Reflow"
chmod 600 "$key"
echo "만듦: $key — 이 파일과 암호를 백업해 두세요."
