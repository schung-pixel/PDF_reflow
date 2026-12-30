# 앱 아이콘을 만든다(외부 라이브러리 없이). 그림은 tools/app_icons.json, 사용법: python3 tools/make_icons.py
# 좌표 0~100은 화면에 실제로 보이는 영역이다. 바탕색은 끝까지 채우고 모서리는 둥글리지 않는다(기기가 자른다).
import json, math, pathlib, re, struct, zlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
ICONS = json.loads((ROOT / 'tools/app_icons.json').read_text())
DEFAULT = 'brush_r'  # MainActivity.java, AndroidManifest.xml의 처음 아이콘과 같아야 한다.
NAMES = {'#FAF9F5': 'icon_light', '#D97757': 'icon_clay'}
XML = '<?xml version="1.0" encoding="utf-8"?>\n'

def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text)

# 고르는 화면의 그림(SVG)과 설치형 앱의 적응형 아이콘
def svg(icon):
    paths = ''.join(f'<path d="{p["d"]}" fill="{p["fill"]}"' + (' fill-rule="evenodd"' if p['evenodd'] else '') + '/>' for p in icon['paths'])
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" fill="{icon["back"]}"/>{paths}</svg>\n'

def android(icon):
    res, key = ROOT / 'android/res', icon['key']
    paths = ''.join(f'\n    <path android:pathData="{p["d"]}" android:fillColor="{p["fill"]}"' + (' android:fillType="evenOdd"' if p['evenodd'] else '') + '/>' for p in icon['paths'])
    # 적응형 아이콘은 108dp 중 가운데 72dp가 보인다.
    write(res / f'drawable/icon_{key}.xml', XML + '<vector xmlns:android="http://schemas.android.com/apk/res/android"\n    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">\n'
          f'  <group android:translateX="18" android:translateY="18" android:scaleX="0.72" android:scaleY="0.72">{paths}\n  </group>\n</vector>\n')
    write(res / f'mipmap-anydpi-v26/icon_{key}.xml', XML + '<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n'
          f'  <background android:drawable="@color/{NAMES[icon["back"]]}"/>\n  <foreground android:drawable="@drawable/icon_{key}"/>\n</adaptive-icon>\n')

# 웹 앱의 PNG. 경로는 직선(M, L, Z)만 쓴다.
def rings(d):
    assert not re.search(r'[A-KN-Y]', d), '직선 경로만 그릴 수 있습니다'
    return [[(float(a), float(b)) for a, b in zip(n[::2], n[1::2])] for n in (re.findall(r'-?[\d.]+', part) for part in d.split('M')[1:])]

def cover(polys, evenodd, size, scale, shift, sub=4):
    """픽셀마다 덮인 비율. 한 줄을 sub번 가로로 훑는다."""
    edges = []
    for ring in polys:
        pts = [(x * scale + shift, y * scale + shift) for x, y in ring]
        for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]):
            if y0 != y1:
                edges.append((min(y0, y1), max(y0, y1), x0, y0, (x1 - x0) / (y1 - y0), 1 if y1 > y0 else -1))
    out = {}
    for row in range(size * sub):
        y = (row + .5) / sub
        xs = sorted((x0 + (y - y0) * k, turn) for lo, hi, x0, y0, k, turn in edges if lo <= y < hi)
        wind, count, start = 0, 0, None
        for x, turn in xs:
            was = (count % 2 == 1) if evenodd else wind != 0
            wind, count = wind + turn, count + 1
            now = (count % 2 == 1) if evenodd else wind != 0
            if now and not was:
                start = x
            elif was and not now:
                a, b = max(0.0, start), min(float(size), x)
                for px in range(int(a), math.ceil(b)):
                    at = (row // sub, px)
                    out[at] = out.get(at, 0) + (min(b, px + 1) - max(a, px)) / sub
    return out

def png(path, size, icon, part):
    """part: 0~100이 차지하는 비율(maskable은 가장자리가 잘려 가운데에 둔다)."""
    rgb = lambda c: [int(c[i:i + 2], 16) for i in (1, 3, 5)]
    canvas = [[rgb(icon['back']) for _ in range(size)] for _ in range(size)]
    for p in icon['paths']:
        for (y, x), a in cover(rings(p['d']), p['evenodd'], size, size * part / 100, size * (1 - part) / 2).items():
            if 0 <= y < size:
                a = min(1.0, a)
                canvas[y][x] = [o + (n - o) * a for o, n in zip(canvas[y][x], rgb(p['fill']))]
    rows = b''.join(b'\0' + bytes(round(v) for px in line for v in px) for line in canvas)
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    path.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(rows, 9)) + chunk(b'IEND', b''))

for icon in ICONS:
    write(ROOT / f'icons/app/{icon["key"]}.svg', svg(icon))
    android(icon)
write(ROOT / 'android/res/values/icons.xml', XML + '<resources>\n' + ''.join(f'  <color name="{name}">{color}</color>\n' for color, name in NAMES.items()) + '</resources>\n')
first = next(i for i in ICONS if i['key'] == DEFAULT)
png(ROOT / 'icons/icon-192.png', 192, first, 1.0)
png(ROOT / 'icons/icon-512.png', 512, first, 1.0)
png(ROOT / 'icons/icon-maskable-512.png', 512, first, .86)
