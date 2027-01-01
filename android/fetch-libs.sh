#!/bin/bash
# 앱에 넣는 라이브러리(구글 드라이브 연결, Word·HWP 파일 바꾸기)를 libs/에 받는다. 무엇을 받을지는 libs.lock에 지문(SHA-256)까지 적어 두었고,
# 지문이 다르면 멈춘다. 받은 파일은 저장소에 올리지 않는다.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mkdir -p "$here/libs"
while read -r sum name url; do
  case "$url" in https://dl.google.com/dl/android/maven2/*|https://repo1.maven.org/maven2/*|https://registry.npmjs.org/*) ;; *) echo "허용하지 않는 곳: $url"; exit 1 ;; esac
  file="$here/libs/$name"
  if [ ! -f "$file" ]; then
    echo "받는 중: $name"
    curl -fsS -m 600 -o "$file.part" "$url"
    mv "$file.part" "$file"
  fi
  [ "$(shasum -a 256 "$file" | cut -c1-64)" = "$sum" ] || { echo "지문이 다릅니다: $name. 지우고 다시 실행하세요."; exit 1; }
done < "$here/libs.lock"
# 목록에 없는 파일이 섞이면 APK에 들어가므로 막는다.
for file in "$here"/libs/*; do
  grep -q "  $(basename "$file")  " "$here/libs.lock" || { echo "목록에 없는 파일: $file"; exit 1; }
done
