# 앱 아이콘 PNG를 만든다(외부 라이브러리 없이). 사용법: python3 tools/make_icons.py
import pathlib, struct, zlib

BLUE, WHITE, LINE = (36, 86, 214), (255, 255, 255), (150, 175, 235)

def rounded(x, y, x0, y0, x1, y1, r):
    if not (x0 <= x <= x1 and y0 <= y <= y1):
        return False
    cx = min(max(x, x0 + r), x1 - r)
    cy = min(max(y, y0 + r), y1 - r)
    return (x - cx) ** 2 + (y - cy) ** 2 <= r * r

def color(x, y, maskable):
    # x, y는 0~1. maskable은 가장자리가 잘리므로 배경을 꽉 채우고 그림은 가운데에 작게 둔다.
    if not maskable and not rounded(x, y, 0, 0, 1, 1, .22):
        return None
    k = .78 if maskable else 1.0
    u, v = (x - .5) / k + .5, (y - .5) / k + .5
    if rounded(u, v, .26, .19, .74, .81, .06):
        for i, (top, end) in enumerate([(.31, .66), (.42, .66), (.53, .66), (.64, .52)]):
            if rounded(u, v, .34, top, end, top + .05, .025):
                return BLUE if i == 0 else LINE
        return WHITE
    return BLUE

def png(path, size, maskable):
    n = 3
    rows = bytearray()
    for py in range(size):
        rows.append(0)
        for px in range(size):
            hits = [color((px + (i + .5) / n) / size, (py + (j + .5) / n) / size, maskable) for i in range(n) for j in range(n)]
            solid = [c for c in hits if c]
            rgb = [round(sum(c[k] for c in solid) / len(solid)) if solid else 0 for k in range(3)]
            rows += bytes(rgb + [round(255 * len(solid) / (n * n))])
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d))
    path.write_bytes(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0))
                     + chunk(b'IDAT', zlib.compress(bytes(rows), 9)) + chunk(b'IEND', b''))

out = pathlib.Path(__file__).resolve().parent.parent / 'icons'
out.mkdir(exist_ok=True)
png(out / 'icon-192.png', 192, False)
png(out / 'icon-512.png', 512, False)
png(out / 'icon-maskable-512.png', 512, True)
