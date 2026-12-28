"""Draws marks on nothing: a pencil that underlines and a cursor that clicks."""
import math
import random

import numpy as np
from PIL import Image, ImageDraw

from frames import Writer

SUPER = 3


def colour(text, alpha=255):
    text = str(text).lstrip('#')
    return (*(int(text[i:i + 2], 16) for i in (0, 2, 4)), alpha)


def ease(share):
    share = min(1.0, max(0.0, share))
    return share * share * (3 - 2 * share)


def paste(frame, sprite, x, y):
    """Lays a sprite over the frame with its top left corner at (x, y), which may be outside."""
    x, y = round(x), round(y)
    left, top = max(0, -x), max(0, -y)
    if left >= sprite.width or top >= sprite.height or x >= frame.width or y >= frame.height:
        return
    frame.alpha_composite(sprite, (max(0, x), max(0, y)), (left, top))


# ── Pencil ──────────────────────────────────────────────────────────────────

def strokes(mark, a, b, width):
    """The paths the pencil walks, each a list of points; a hand never draws a ruler line."""
    chance = random.Random(f'{mark}{a}{b}')
    (ax, ay), (bx, by) = a, b
    if mark == 'circle':
        cx, cy = (ax + bx) / 2, (ay + by) / 2
        rx = max(abs(bx - ax) / 2 * 1.15, width * 5)
        ry = max(abs(by - ay) / 2 * 1.3, width * 4)
        phase = chance.random() * math.tau
        points = []
        for i in range(241):
            share = i / 240
            angle = -math.pi * 0.85 + share * math.tau * 1.12
            swell = 1 + 0.035 * math.sin(angle * 2 + phase) + 0.05 * (share - 0.5)
            points.append((cx + rx * swell * math.cos(angle), cy + ry * swell * math.sin(angle)))
        return [points]

    long = math.hypot(bx - ax, by - ay) or 1
    nx, ny = -(by - ay) / long, (bx - ax) / long

    def line(shift, back=False):
        phase = chance.random() * math.tau
        wobble = 0 if mark == 'marker' else width * 0.5
        points = []
        for i in range(121):
            share = i / 120
            off = shift + wobble * math.sin(share * math.tau * 1.3 + phase) + chance.uniform(-0.08, 0.08) * wobble
            points.append((ax + (bx - ax) * share + nx * off, ay + (by - ay) * share + ny * off))
        return points[::-1] if back else points

    return [line(0), line(width * 2.4, back=True)] if mark == 'double' else [line(0)]


def walked(paths, share):
    """The part of the paths drawn by `share` of the whole way, and where the tip is."""
    lengths = [[math.dist(p, q) for p, q in zip(path, path[1:])] for path in paths]
    left = share * sum(map(sum, lengths))
    done, tip = [], paths[0][0]
    for path, steps in zip(paths, lengths):
        part = [path[0]]
        for point, step in zip(path[1:], steps):
            if left <= 0:
                break
            cut = min(1, left / step) if step else 1
            part.append((part[-1][0] + (point[0] - part[-1][0]) * cut, part[-1][1] + (point[1] - part[-1][1]) * cut))
            left -= step
        if len(part) > 1:
            done.append(part)
            tip = part[-1]
        if left <= 0:
            break
    return done, tip


def pencil_sprite(length, lead):
    """A pencil pointing down and left at 45°; returns it with the place of its tip."""
    size = int(length * SUPER)
    thick = size * 0.13
    image = Image.new('RGBA', (size, int(thick * 1.6)))
    pen = ImageDraw.Draw(image)
    mid, half = image.height / 2, thick / 2
    wood, graphite = size * 0.18, size * 0.06
    pen.polygon([(0, mid), (wood, mid - half), (wood, mid + half)], fill=(232, 190, 134, 255))
    pen.polygon([(0, mid), (graphite, mid - half * graphite / wood), (graphite, mid + half * graphite / wood)], fill=lead)
    pen.rectangle((wood, mid - half, size * 0.84, mid + half), fill=(255, 196, 30, 255))
    pen.rectangle((wood, mid - half / 3, size * 0.84, mid + half / 3), fill=(255, 214, 80, 255))
    pen.rectangle((size * 0.84, mid - half, size * 0.9, mid + half), fill=(180, 186, 196, 255))
    pen.rounded_rectangle((size * 0.89, mid - half, size - 1, mid + half), half * 0.7, fill=(240, 120, 140, 255))
    turned = image.rotate(45, expand=True, resample=Image.BICUBIC)
    # Where the tip has gone: the left end of the axis, turned about the middle.
    reach = image.width / 2 * math.cos(math.pi / 4)
    tip = (turned.width / 2 - reach, turned.height / 2 + reach)
    small = turned.resize((max(1, turned.width // SUPER), max(1, turned.height // SUPER)), Image.LANCZOS)
    return small, (tip[0] / SUPER, tip[1] / SUPER)


class Pencil:
    def __init__(self, options, width, height):
        self.size = (width, height)
        mark = options['mark']
        point = lambda p: (p['x'] / 100 * width, p['y'] / 100 * height)
        base = max(2.0, options['thickness'] / 100 * width)
        self.width = base * 4.5 if mark == 'marker' else base
        self.colour = colour(options['color'], 120 if mark == 'marker' else 255)
        self.paths = strokes(mark, point(options['from']), point(options['to']), base)
        self.draw = float(options['draw'])
        self.length = self.draw + 0.35
        self.sprite = pencil_sprite(width * 0.22, colour(options['color'])) if options.get('pencil', True) else None

    def stroke(self, image, paths):
        if not paths:
            return
        margin = self.width * 2
        xs = [x for path in paths for x, _ in path]
        ys = [y for path in paths for _, y in path]
        left, top = math.floor(min(xs) - margin), math.floor(min(ys) - margin)
        box = (math.ceil(max(xs) + margin) - left, math.ceil(max(ys) + margin) - top)
        # Drawn large and brought down, so that the edge is smooth; only the part the mark is in.
        layer = Image.new('L', (box[0] * SUPER, box[1] * SUPER))
        pen = ImageDraw.Draw(layer)
        for path in paths:
            scaled = [((x - left) * SUPER, (y - top) * SUPER) for x, y in path]
            pen.line(scaled, fill=255, width=round(self.width * SUPER), joint='curve')
            for x, y in (scaled[0], scaled[-1]):
                radius = self.width * SUPER / 2
                pen.ellipse((x - radius, y - radius, x + radius, y + radius), fill=255)
        mask = layer.resize(box, Image.LANCZOS).point(lambda a: a * self.colour[3] // 255)
        ink = Image.new('RGBA', box, self.colour[:3] + (0,))
        ink.putalpha(mask)
        paste(image, ink, left, top)

    def frame(self, clock):
        image = Image.new('RGBA', self.size)
        paths, tip = walked(self.paths, ease(clock / self.draw))
        self.stroke(image, paths)
        if self.sprite and clock < self.length:
            sprite, (tx, ty) = self.sprite
            gone = ease((clock - self.draw) / (self.length - self.draw))
            if gone < 1:
                part = sprite
                if gone > 0:
                    part = sprite.copy()
                    part.putalpha(sprite.getchannel('A').point(lambda a: int(a * (1 - gone))))
                paste(image, part, tip[0] - tx + gone * sprite.width * 0.4, tip[1] - ty - gone * sprite.height * 0.4)
        return image


# ── Cursor ──────────────────────────────────────────────────────────────────

def cursor_sprite(kind, height):
    """The cursor and the place of its hot spot, the point that clicks."""
    unit = height * SUPER / 24
    image = Image.new('RGBA', (int(20 * unit), int(26 * unit)))
    pen = ImageDraw.Draw(image)
    edge = max(2, int(unit * 1.3))
    at = lambda x, y: (x * unit, y * unit)
    if kind == 'hand':
        parts = [(6, 1, 10, 15), (9.5, 8, 13.5, 16), (13, 9, 17, 17), (5.5, 11, 17, 23), (1.5, 11.5, 7, 18)]
        for x0, y0, x1, y1 in parts:
            pen.rounded_rectangle((*at(x0 - 0.9, y0 - 0.9), *at(x1 + 0.9, y1 + 0.9)), int(3 * unit), fill=(20, 20, 24, 255))
        for x0, y0, x1, y1 in parts:
            pen.rounded_rectangle((*at(x0, y0), *at(x1, y1)), int(2 * unit), fill=(255, 255, 255, 255))
        spot = (8, 1)
    else:
        shape = [at(x + 2, y + 2) for x, y in ((0, 0), (0, 17), (4.2, 13.2), (7, 19.6), (10.2, 18.2), (7.4, 12), (13, 12))]
        pen.polygon(shape, fill=(255, 255, 255, 255))
        pen.line(shape + shape[:2], fill=(20, 20, 24, 255), width=edge, joint='curve')
        spot = (2, 2)
    small = image.resize((image.width // SUPER, image.height // SUPER), Image.LANCZOS)
    return small, (spot[0] * unit / SUPER, spot[1] * unit / SUPER)


class Click:
    def __init__(self, options, width, height):
        self.size = (width, height)
        self.target = (options['point']['x'] / 100 * width, options['point']['y'] / 100 * height)
        self.cursor = max(16.0, options['size'] / 100 * width)
        self.colour = colour(options['color'])
        self.fly = float(options['fly'])
        self.clicks = [self.fly, self.fly + 0.22] if options.get('double') else [self.fly]
        self.length = self.clicks[-1] + 0.55
        self.sprite, self.spot = cursor_sprite(options.get('cursor'), self.cursor)
        # It comes from the side of the frame there is more room on.
        side = lambda value, size: 1 if value < size * 0.6 else -1
        self.start = (self.target[0] + side(self.target[0], width) * width * 0.35,
                      self.target[1] + side(self.target[1], height) * height * 0.18)

    def ripple(self, image, age):
        share = age / 0.5
        if not 0 <= share < 1:
            return
        radius = self.cursor * (0.25 + 1.1 * (1 - (1 - share) ** 3))
        stroke = max(2.0, self.cursor * 0.09 * (1 - share * 0.6))
        side = math.ceil((radius + stroke) * 2)
        ring = Image.new('RGBA', (side * SUPER, side * SUPER), self.colour[:3] + (0,))
        pen = ImageDraw.Draw(ring)
        centre, big = side * SUPER / 2, radius * SUPER
        fade = 1 - share
        box = (centre - big, centre - big, centre + big, centre + big)
        pen.ellipse(box, fill=self.colour[:3] + (int(60 * fade),), outline=self.colour[:3] + (int(255 * fade),), width=round(stroke * SUPER))
        paste(image, ring.resize((side, side), Image.LANCZOS), self.target[0] - side / 2, self.target[1] - side / 2)

    def frame(self, clock):
        image = Image.new('RGBA', self.size)
        for click in self.clicks:
            self.ripple(image, clock - click)
        way = 1 - (1 - min(1, clock / self.fly)) ** 3 if self.fly > 0 else 1
        x = self.start[0] + (self.target[0] - self.start[0]) * way
        y = self.start[1] + (self.target[1] - self.start[1]) * way
        sprite, (sx, sy) = self.sprite, self.spot
        # The button goes down for a moment on each click.
        if any(0 <= clock - click < 0.1 for click in self.clicks):
            sprite = sprite.resize((max(1, round(sprite.width * 0.82)), max(1, round(sprite.height * 0.82))), Image.LANCZOS)
            sx, sy = sx * 0.82, sy * 0.82
        paste(image, sprite, x - sx, y - sy)
        return image


def run(job):
    options = job.options
    width, height, fps = int(options['width']), int(options['height']), float(options['fps'])
    mark = (Pencil if options['kind'] == 'pencil' else Click)(options, width, height)
    total = math.ceil(mark.length * fps) + 1
    writer = Writer(job.output('video', '.mov'), width, height, fps, channels=4)
    try:
        for index in range(total):
            writer.write(np.asarray(mark.frame(index / fps)))
            job.step(index / total)
        writer.close()
    except BaseException:
        writer.abort()
        raise
