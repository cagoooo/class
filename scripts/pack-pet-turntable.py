"""把 art/pets/turntable/{種類}-{階段}-NN.png 合成網站用的橫向長條圖 assets/pets/turntable/{種類}-{階段}.webp。

每格縮成 360×405（網站最大顯示約 240 寬，兩倍密度也夠），24 格（v3.76.1 起，每格 15 度）由左到右排成一張，前端用背景位置切換角度。
需要 Pillow：python scripts/pack-pet-turntable.py [--frames 24]
"""
import sys, re
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
SRC = ROOT / 'art/pets/turntable'
DEST = ROOT / 'assets/pets/turntable'
FRAMES = int(sys.argv[sys.argv.index('--frames') + 1]) if '--frames' in sys.argv else 24
W, H = 360, 405

DEST.mkdir(parents=True, exist_ok=True)
groups = {}
for png in SRC.glob('*.png'):
    m = re.fullmatch(r'([a-z]+-(?:baby|junior|grown|glory))-(\d\d)', png.stem)
    if m: groups.setdefault(m.group(1), {})[int(m.group(2))] = png
packed = 0
for name, frames in sorted(groups.items()):
    if sorted(frames) != list(range(FRAMES)):
        print('SKIP 不完整', name, sorted(frames)); continue
    strip = Image.new('RGBA', (W * FRAMES, H), (0, 0, 0, 0))
    for i in range(FRAMES):
        frame = Image.open(frames[i]).convert('RGBA').resize((W, H), Image.LANCZOS)
        strip.alpha_composite(frame, (i * W, 0))
    strip.save(DEST / f'{name}.webp', 'WEBP', quality=82, method=4)
    packed += 1
total = sum(p.stat().st_size for p in DEST.glob('*.webp'))
print(f'PACKED {packed} strips, {total/1024/1024:.1f} MB')
