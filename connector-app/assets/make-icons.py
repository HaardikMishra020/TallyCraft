# Draws the app and tray icons as PNG files with no image library. Run: python assets/make-icons.py
import struct, zlib, math, os
here = os.path.dirname(os.path.abspath(__file__))
def png(path, size, shade):
    S = 4  # supersampling for smooth edges
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            acc = [0, 0, 0, 0]
            for sy in range(S):
                for sx in range(S):
                    r, g, b, a = shade((x + (sx + .5) / S) / size, (y + (sy + .5) / S) / size)
                    acc[0] += r * a; acc[1] += g * a; acc[2] += b * a; acc[3] += a
            a = acc[3] / (S * S)
            row += bytes([int(acc[0] / acc[3]) if acc[3] else 0, int(acc[1] / acc[3]) if acc[3] else 0, int(acc[2] / acc[3]) if acc[3] else 0, round(a * 255)])
        rows.append(bytes(row))
    raw = b''.join(rows)
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    open(path, 'wb').write(b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 6, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b''))

PLUM, WHITE, MAG = (91, 20, 80), (255, 255, 255), (214, 92, 170)
def rounded(u, v, r):
    dx = max(abs(u - .5) - (.5 - r), 0); dy = max(abs(v - .5) - (.5 - r), 0)
    return math.hypot(dx, dy) <= r
def mark(u, v, bg):
    # two linked rings: the site and the computer, joined
    for cx, cy in ((.39, .5), (.61, .5)):
        d = math.hypot(u - cx, v - cy)
        if .135 <= d <= .2: return WHITE + (1,)
    return bg
def app_icon(u, v):
    if not rounded(u, v, .22): return (0, 0, 0, 0)
    return mark(u, v, PLUM + (1,))
png(os.path.join(here, 'icon.png'), 256, app_icon)
DOTS = {'good': (23, 163, 116), 'warn': (209, 138, 0), 'bad': (208, 53, 44), 'idle': (150, 135, 158)}
for name, col in DOTS.items():
    def tray(u, v, col=col):
        if math.hypot(u - .77, v - .77) <= .25: return (255, 255, 255, 1) if math.hypot(u - .77, v - .77) > .19 else col + (1,)
        if not rounded(u, v, .24): return (0, 0, 0, 0)
        return mark(u, v, PLUM + (1,))
    png(os.path.join(here, f'tray-{name}.png'), 32, tray)
print('icons written')
