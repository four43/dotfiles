"""Measure a model against an orthographic reference drawing (a three-view sheet).

  uv run --with pillow --with numpy python refsheet.py trace VIEW.png --x 0:1290:20 --y 120:420 [--dark 70] [--centre 416]
      Per drawing column: the first and last outline pixel (darker than --dark) between --y rows. With --centre, the
      outline pixels nearest above and below that row instead (a top view's half-widths; interior lines confuse
      the first/last rule there). Read the printed table, drop the columns where a wing, nacelle or label hides
      the outline, and copy the rest into the build script as a pixel table (see templates in reference-art.md).

  uv run --with pillow --with numpy python refsheet.py overlay TILE.png VIEW.png OUT.png --px-per-m 96.6 \\
      --size 12.8,5.38 --at 24,0 [--rotate 90] [--alpha 0.55]
      TILE.png is a look.mjs tile of one view (--view left|top|front, big --tile). Its orange bounding box is found,
      the tile is scaled so its box is --size metres (width, height) at --px-per-m, and placed so the box's left/top
      corner lands on --at (drawing px), then blended over VIEW.png. --rotate turns the tile first (look's TOP tile
      has the front at the bottom; --rotate 90 puts it on the left). Where model and drawing disagree it shows.
      --crop x,y,w,h [--zoom 4]: keep one feature's region (drawing px) and enlarge it. A whole-model overlay
      hides a 10 px error on a window; check every inventory detail this way.
"""
import argparse
import numpy as np
from PIL import Image


def rng(s):
    a = [int(v) for v in s.split(':')]
    return a if len(a) == 3 else a + [1]


def trace(a):
    im = np.asarray(Image.open(a.image).convert('L')).astype(int)
    dark = im < a.dark
    y0, y1 = (int(v) for v in a.y.split(':'))
    x0, x1, step = rng(a.x)
    print('x  first  last' if a.centre is None else 'x  above  below  half-width')
    for x in range(x0, min(x1, im.shape[1] - 1) + 1, step):
        col = np.where(dark[y0:y1, x])[0] + y0
        if a.centre is None:
            print(x, col[0] if len(col) else '-', col[-1] if len(col) else '-')
        else:
            up = [y for y in col if y < a.centre - 8]
            dn = [y for y in col if y > a.centre + 8]
            u, d = (up[-1] if up else None), (dn[0] if dn else None)
            hw = f'{(d - u) / 2:.1f}' if u is not None and d is not None else '-'
            print(x, u if u is not None else '-', d if d is not None else '-', hw)


def bbox(img):
    px = np.asarray(img.convert('RGB')).astype(int)
    r, g, b = px[..., 0], px[..., 1], px[..., 2]
    o = (r > 200) & (g > 120) & (g < 190) & (b < 90)     # look.mjs draws the bounding box in orange
    o[:30] = False; o[-40:] = False                       # not the label or the footer
    ys, xs = np.where(o)
    if not len(xs):
        raise SystemExit('no orange bounding box in the tile: render it with look.mjs (default sheet)')
    return xs.min(), ys.min(), xs.max(), ys.max()


def overlay(a):
    tile = Image.open(a.tile).convert('RGBA')
    if a.rotate:
        tile = tile.rotate(-a.rotate, expand=True)        # PIL turns counter-clockwise; --rotate is clockwise
    x0, y0, x1, y1 = bbox(tile)
    w_m, h_m = (float(v) for v in a.size.split(','))
    sx, sy = a.px_per_m * w_m / (x1 - x0), a.px_per_m * h_m / (y1 - y0)
    if abs(sx - sy) / sx > 0.03:
        print(f'warning: x and y scales differ ({sx:.3f} vs {sy:.3f}): wrong --size, or a perspective tile')
    s = (sx + sy) / 2
    tile = tile.resize((round(tile.width * s), round(tile.height * s)), Image.LANCZOS)
    px = np.asarray(tile).copy()
    bg = px[5, 5, :3].astype(int)                         # the tile's background colour
    near = np.abs(px[..., :3].astype(int) - bg).sum(axis=2) < 30
    px[..., 3] = np.where(near, 0, int(255 * a.alpha))
    tile = Image.fromarray(px)
    view = Image.open(a.view).convert('RGBA')
    ax, ay = (float(v) for v in a.at.split(','))
    view.alpha_composite(tile, (round(ax - x0 * s), round(ay - y0 * s)))
    out = view.convert('RGB')
    if a.crop:                                            # one feature, in the drawing's pixels, enlarged
        cx, cy, cw, ch = (int(v) for v in a.crop.split(','))
        out = out.crop((cx, cy, cx + cw, cy + ch))
        out = out.resize((cw * a.zoom, ch * a.zoom), Image.LANCZOS)
    out.save(a.out)
    print(f'wrote {a.out}: tile scaled x{s:.3f}, box corner at {a.at}' + (f', crop {a.crop} x{a.zoom}' if a.crop else ''))


p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
sp = p.add_subparsers(dest='cmd', required=True)
t = sp.add_parser('trace'); t.add_argument('image'); t.add_argument('--x', required=True); t.add_argument('--y', required=True)
t.add_argument('--dark', type=int, default=70); t.add_argument('--centre', type=float)
o = sp.add_parser('overlay'); o.add_argument('tile'); o.add_argument('view'); o.add_argument('out')
o.add_argument('--px-per-m', type=float, required=True); o.add_argument('--size', required=True); o.add_argument('--at', required=True)
o.add_argument('--rotate', type=int, default=0); o.add_argument('--alpha', type=float, default=0.55)
o.add_argument('--crop', help='x,y,w,h in the drawing\'s pixels: keep only this region (one feature)')
o.add_argument('--zoom', type=int, default=4, help='enlarge the --crop region this many times')
a = p.parse_args()
trace(a) if a.cmd == 'trace' else overlay(a)
