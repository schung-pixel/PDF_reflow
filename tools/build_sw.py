# 오프라인에 저장할 파일 목록(sw-files.js)을 만든다. 앱 파일을 고친 뒤에는 다시 실행한다.
import hashlib, json, pathlib

root = pathlib.Path(__file__).resolve().parent.parent
files = [root / 'index.html', root / 'manifest.webmanifest']
for folder in ['css', 'js', 'icons', 'vendor']:
    files += sorted(p for p in (root / folder).rglob('*') if p.is_file() and not p.name.startswith('.') and 'LICENSE' not in p.name and 'vendor/ocr/' not in p.as_posix() and 'vendor/chosun-myeongjo/' not in p.as_posix())
digest = hashlib.sha256((root / 'sw.js').read_bytes())
for p in files:
    digest.update(p.relative_to(root).as_posix().encode() + p.read_bytes())
names = ['./'] + [p.relative_to(root).as_posix() for p in files]
# 파일마다의 지문. 업데이트할 때 내용이 같은 파일은 다시 받지 않는다. './'는 index.html이다.
hashes = {n: hashlib.sha256((root / ('index.html' if n == './' else n)).read_bytes()).hexdigest()[:16] for n in names}
dump = lambda v: json.dumps(v, ensure_ascii=False, indent=0)
(root / 'sw-files.js').write_text(f"// tools/build_sw.py가 만든 파일\nexport const VERSION = '{digest.hexdigest()[:12]}';\nexport const FILES = {dump(names)};\nexport const HASHES = {dump(hashes)};\n")
print(len(names), sum(p.stat().st_size for p in files))
