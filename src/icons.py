"""Build the release toolbar icons from vector primitives."""

from math import cos, pi, sin
from pathlib import Path

from PIL import Image, ImageDraw


class Glyph:
    # All shapes use a 32-unit grid. Half-width insets center each stroke.
    scale = 12

    def __init__(self, size, active=False):
        self.size = size
        self.image = Image.new('RGBA', (32 * self.scale, 32 * self.scale))
        self.pen = ImageDraw.Draw(self.image)
        self.ink = '#ffffff' if active else '#1d2731'
        self.accent = '#ffffff' if active else '#08796b'
        self.weight = 2.25 if size > 16 else 2.85

    def coords(self, values):
        return [round(v*self.scale) for v in values]

    def disk(self, x, y, r, color=None):
        self.pen.ellipse(self.coords((x-r, y-r, x+r, y+r)), fill=color or self.ink)

    def line(self, *xy, color=None, width=None):
        ink, w = color or self.ink, width or self.weight
        self.pen.line(self.coords(xy), fill=ink, width=round(w*self.scale), joint='curve')
        for i in (0, len(xy)-2):
            self.disk(xy[i], xy[i+1], w/2, ink)

    def rect(self, x, y, u, v, radius=2, color=None, width=None):
        w = width or self.weight
        d = w/2
        self.pen.rounded_rectangle(self.coords((x-d, y-d, u+d, v+d)),
                                   radius=round((radius+d)*self.scale),
                                   outline=color or self.ink, width=round(w*self.scale))

    def arc(self, x, y, r, start, stop, color=None):
        points = []
        for i in range(81):
            a = (start+(stop-start)*i/80)*pi/180
            points.extend((x+r*cos(a), y+r*sin(a)))
        self.line(*points, color=color)

    def output(self, target):
        self.image.resize((self.size, self.size), Image.Resampling.LANCZOS).save(target, optimize=True)


def glyph(name, size, active=False):
    g = Glyph(size, active)
    line, box, dot, c = g.line, g.rect, g.disk, g.accent
    if name == 'presentation':
        box(4, 5, 28, 21)
        line(16, 21, 16, 24)
        line(10, 28, 16, 24, 22, 28)
        line(9, 16, 13, 12, 17, 15, 23, 9, color=c)
    elif name == 'csv-res':
        g.ink='#1b1c20'
        line(3.8,27.3,3.8,4.2,12.2,4.2,15.3,8.2,25.4,8.2,25.4,12.1,width=2.6)
        line(3.8,27.3,7.4,12.1,28.9,12.1,25.1,27.3,3.8,27.3,width=2.6)
    elif name == 'view-only':
        line(2.3,16,5.7,11.6,10.5,8.4,16,7.2,21.5,8.4,26.3,11.6,29.7,16,26.3,20.4,21.5,23.6,16,24.8,10.5,23.6,5.7,20.4,2.3,16)
        g.arc(16,16,4.7,0,360,c)
        dot(16,16,1.55,c)
    elif name == 'window':
        box(4, 5, 28, 22)
        line(4, 11, 28, 11)
        line(13, 22, 12, 27, 20, 27, 19, 22)
        dot(8, 8, 1, c)
        dot(11.5, 8, 1, c)
    elif name in ('import', 'export'):
        line(5, 19, 5, 26, 27, 26, 27, 19)
        line(16, 4, 16, 20, color=c)
        y, tip = (11, 4) if name == 'export' else (13, 20)
        line(9, y, 16, tip, 23, y, color=c)
    elif name in ('folder-open', 'folder-closed', 'folder-new'):
        line(4, 25, 4, 6, 12, 6, 15, 9, 26, 9, 26, 12 if name == 'folder-open' else 25)
        if name == 'folder-open':
            line(4, 25, 8, 14, 29, 14, 25, 25, 4, 25, color=c if size == 32 else g.ink)
        else:
            line(4, 25, 26, 25)
            if name == 'folder-new':
                line(11, 17, 19, 17, color=c)
                line(15, 13, 15, 21, color=c)
    elif name == 'compare':
        line(4, 26, 4, 5)
        line(4, 26, 29, 26)
        line(7, 21, 9, 20, 12, 9, 13, 7, 14, 9, 17, 20, 20, 21, 26, 21)
        line(7, 21, 14, 21, 17, 20, 20, 13, 21, 12, 22, 13, 25, 20, 27, 21, color=c)
    elif name in ('close', 'close-red'):
        if name == 'close-red':
            dot(16, 16, 13.7, '#da3834')
            g.ink = '#ffffff'
        line(11, 11, 21, 21, width=3)
        line(11, 21, 21, 11, width=3)
        if name == 'close':
            g.arc(16, 16, 12, 0, 360)
    elif name == 'reset':
        g.arc(16, 16, 11, 210, 503)
        line(6, 3.5, 6, 11, 13.5, 11, color=c)
    elif name == 'data-points':
        line(4, 21, 10, 13, 15, 19, 22, 9, 28, 16)
        for x, y in ((10, 13), (22, 9)):
            line(x, 5, x, 27, color=c, width=1.8)
            dot(x, y, 3.25, c)
            dot(x, y, 1.25, (0, 0, 0, 0))
    elif name == 'fractions':
        for x in (7, 16, 25):
            line(x-3, 10, x-3, 24)
            g.arc(x, 24, 3, 0, 180)
            line(x+3, 10, x+3, 24)
        line(3, 10, 29, 10)
        line(13, 3, 16, 6, 19, 3, color=c)
        line(16, 16, 16, 23, width=2.6, color=c)
    elif name in ('horizontal-default', 'vertical-default'):
        def direction(*xy):
            if name == 'vertical-default':
                xy = [v for x, y in zip(xy[::2], xy[1::2]) for v in (y, x)]
            line(*xy)
        direction(4, 7, 4, 25)
        direction(28, 7, 28, 25)
        direction(9, 16, 23, 16)
        direction(13, 12, 9, 16, 13, 20)
        direction(19, 12, 23, 16, 19, 20)
    elif name == 'fit-to-chart':
        for x, sx in ((4, 1), (28, -1)):
            for y, sy in ((5, 1), (27, -1)):
                line(x+5*sx, y, x, y, x, y+5*sy)
        line(5, 21, 10, 21, 12, 19, 15, 10, 16, 9, 17, 10, 20, 19, 22, 21, 27, 21, color=c)
    elif name == 'normalize':
        box(10, 4, 22, 27)
        line(4, 15, 28, 15, color=c)
        line(24, 11, 28, 15, 24, 19, color=c)
        line(13, 23, 19, 23)
    elif name == 'tile':
        for x in (5, 18):
            for y in (5, 18):
                box(x, y, x+9, y+9, 1.5, color=c if x == y == 5 else g.ink)
    elif name == 'overlay':
        line(9, 21, 4, 21, 4, 5, 22, 5, 22, 9)
        box(10, 11, 28, 27, color=c)
    elif name in ('apply-to-all', 'apply-to-all-uv'):
        line(22, 25, 22, 28, 4, 28, 4, 10, 7, 10)
        box(10, 4, 28, 22)
        if name == 'apply-to-all-uv':
            line(13, 16, 16, 16, 19, 9, 22, 16, 25, 16, color=c)
        else:
            line(14, 13, 18, 17, 24, 10, color=c)
    elif name == 'curve-thickness':
        for y, w in ((7, 1.5), (15, 3), (24, 5)):
            line(6, y, 26, y, width=w)
    elif name == 'curve-dash-style':
        line(5, 7, 27, 7)
        for x in (5, 14, 23):
            line(x, 16, x+4, 16)
        for x in (5, 10.5, 16, 21.5, 27):
            dot(x, 25, 1.55)
    elif name == 'color':
        for x, y, fill in ((16, 10, '#3475af'), (9, 21, '#da6546'), (23, 21, '#238571')):
            dot(x, y, 6, fill)
    elif name == 'method-marks':
        line(7, 28, 7, 5, 25, 5, 21, 11, 25, 17, 7, 17)
    elif name == 'phases':
        line(4, 25, 4, 6)
        line(4, 25, 28, 25)
        line(5, 19, 12, 19, 12, 12, 19, 12, 19, 6, 27, 6, color=c)
    elif name == 'settings':
        g.arc(16, 16, 10, 0, 360)
        g.arc(16, 16, 4, 0, 360, color=c)
        for i in range(8):
            dx, dy = cos(i*pi/4), sin(i*pi/4)
            line(16+10*dx, 16+10*dy, 16+12*dx, 16+12*dy, width=4)
    elif name == 'scouting-variables':
        for y, x in ((7, 11), (16, 21), (25, 15)):
            line(5, y, 27, y)
            dot(x, y, 3.5, c)
            dot(x, y, 1.4, (0, 0, 0, 0))
    elif name == 'documentation':
        line(6, 4, 20, 4, 26, 10, 26, 28, 6, 28, 6, 4)
        line(20, 4, 20, 10, 26, 10)
        for y in (14, 19, 24):
            line(11, y, 21 if y != 24 else 17, y)
    elif name == 'filtration-analysis':
        line(4, 5, 28, 5, 19, 16, 19, 21, 13, 21, 13, 16, 4, 5)
        dot(16, 26.5, 2.2, c)
    elif name.startswith('filtration-'):
        line(4, 5, 4, 26, 28, 26)
        if name == 'filtration-any-vs-any':
            for x, y in ((9, 18), (13, 14), (16, 20), (19, 9), (22, 14), (26, 7)):
                dot(x, y, 1.9, c)
        elif name == 'filtration-capacity-plot':
            for x, y in ((10, 18), (17, 12), (24, 6)):
                line(x, y, x, 25, width=4, color=c)
        elif name == 'filtration-nwf':
            line(8, 21, 25, 6, color=c)
            dot(18, 12, 2.9)
        elif name == 'filtration-process-optimization':
            line(8, 20, 14, 12, 19, 17, 27, 6, color=c)
            line(20, 6, 27, 6, 27, 13, color=c)
        elif name == 'filtration-diafiltration':
            line(8, 6, 9, 11, 12, 16, 17, 19, 22, 20, 27, 20, color=c)
    elif name == 'zoomstate-copy':
        g.arc(11, 11, 7, 0, 360, color='#67767b')
        line(16, 16, 22, 22, color='#67767b')
        line(8, 11, 14, 11)
        line(11, 8, 11, 14)
    elif name == 'filter':
        line(4, 6, 28, 6, 19, 16, 19, 24, 13, 27, 13, 16, 4, 6)
    elif name == 'integrate':
        line(5, 26, 27, 26)
        line(5, 23, 9, 22, 12, 17, 14, 8, 16, 5, 18, 8, 20, 17, 23, 22, 27, 23)
        line(16, 14, 16, 25, width=4, color=c)
    elif name == 'copy':
        line(7, 22, 4, 22, 4, 4, 20, 4, 20, 7)
        box(11, 11, 27, 28)
    elif name == 'cut':
        for x, xx in ((8, 24), (24, 8)):
            g.arc(x, 23, 4, 0, 360)
            line(x+(2 if x == 8 else -2), 19, xx, 5)
    elif name in ('split', 'include'):
        for y in (7, 25):
            line(5, 16, 12, 16, 20, y, 28, y)
            if name == 'split':
                line(24, y-4, 28, y, 24, y+4)
        if name == 'include':
            line(9, 11, 4, 16, 9, 21)
    elif name == 'edit':
        line(5, 27, 7, 19, 22, 4, 28, 10, 13, 25, 5, 27)
        line(17, 9, 23, 15)
    elif name == 'minimize':
        line(4, 17, 28, 17)
    elif name == 'restore':
        box(5, 11, 21, 27, radius=.5)
        line(11, 8, 11, 5, 27, 5, 27, 21, 24, 21)
    elif name == 'exit':
        line(5, 5, 27, 27)
        line(5, 27, 27, 5)
    else:
        raise KeyError(name)
    return g


def build(app: Path):
    assets = Path(app) / 'assets'
    assets.mkdir(exist_ok=True)
    toggles = (
        'data-points', 'fractions', 'horizontal-default', 'vertical-default',
        'fit-to-chart', 'normalize', 'method-marks', 'phases', 'overlay',
        'filtration-any-vs-any', 'filtration-capacity-plot', 'filtration-nwf',
        'filtration-process-optimization', 'filtration-diafiltration',
    )
    ribbon = (
        'apply-to-all', 'apply-to-all-uv', 'close', 'close-red', 'color',
        'compare', 'curve-dash-style', 'curve-thickness', 'documentation',
        'export', 'csv-res', 'view-only', 'filtration-analysis', 'folder-open', 'presentation', 'reset',
        'scouting-variables', 'settings', 'tile', 'window',
    )
    menus = ('close-red', 'copy', 'cut', 'edit', 'filter', 'include', 'integrate', 'split')
    js = '\n'.join(file.read_text(encoding='utf-8') for file in Path(app).glob('*.js'))
    for name in ('import', 'folder-new'):
        if name == "import" or f"'{name}'" in js or f'"{name}"' in js:
            ribbon += (name,)
    for name in ribbon + toggles:
        glyph(name, 32).output(assets / f'32-{name}.png')
    for name in toggles:
        glyph(name, 32, active=True).output(assets / f'32-{name}-w.png')
    for name in menus:
        glyph(name, 16).output(assets / f'16-{name}.png')
    for state in ('open', 'closed'):
        glyph(f'folder-{state}', 16).output(assets / f'16-folder-{state}-grey.png')
    for name in ('minimize', 'restore', 'close'):
        glyph('exit' if name == 'close' else name, 12).output(assets / f'button-20{name}-20dark.png')
    glyph('zoomstate-copy', 32).output(assets / 'zoomstate-copy.png')


