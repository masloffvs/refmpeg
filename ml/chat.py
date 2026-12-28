"""Draws a conversation that types itself out, in a design of the editor's own."""
import glob
import math
import re

from PIL import Image, ImageChops, ImageDraw, ImageFont

from frames import TaskError, Writer, read_image

# One picture of an emoji: a flag, or a sign with its tone and whatever is joined to it.
_SIGN = r'[\U0001F000-\U0001FAFF\u2600-\u27BF\u2B00-\u2BFF][\uFE0F\U0001F3FB-\U0001F3FF]*'
EMOJI = re.compile(rf'([\U0001F1E6-\U0001F1FF]{{2}}|[#*0-9]\uFE0F\u20E3|{_SIGN}(?:\u200D{_SIGN})*)')

THEMES = {
    'dark': {'top': (24, 20, 40), 'bottom': (10, 12, 20), 'theirs': (46, 48, 62), 'text': (240, 240, 246), 'faint': (150, 152, 170)},
    'light': {'top': (236, 240, 252), 'bottom': (250, 244, 240), 'theirs': (255, 255, 255), 'text': (28, 28, 36), 'faint': (110, 112, 128)},
}


def _font(names, size):
    for name in names:
        found = sorted(glob.glob(f'/usr/share/fonts/**/{name}', recursive=True))
        if found:
            return ImageFont.truetype(found[0], size)
    import matplotlib  # comes with MediaPipe, and carries a font with Cyrillic
    return ImageFont.truetype(f'{matplotlib.get_data_path()}/fonts/ttf/DejaVuSans.ttf', size)


class Text:
    """Lines of words and emoji of one size, measured and drawn."""

    def __init__(self, size, bold=False):
        self.size = size
        self.font = _font(['Inter-SemiBold.?tf', 'Inter-Bold.?tf'] if bold else ['Inter-Regular.?tf'], size)
        self.emoji_font = next(iter(glob.glob('/usr/share/fonts/**/NotoColorEmoji.ttf', recursive=True)), None)
        self.emoji = {}

    def _picture(self, sign):
        if sign not in self.emoji:
            # The colour font has one size of its own: drawn large, then brought down.
            canvas = Image.new('RGBA', (160, 140))
            if self.emoji_font:
                ImageDraw.Draw(canvas).text((0, 0), sign, font=ImageFont.truetype(self.emoji_font, 109), embedded_color=True)
            box = canvas.getbbox() or (0, 0, 1, 1)
            canvas = canvas.crop(box)
            scale = self.size * 1.1 / max(canvas.size)
            self.emoji[sign] = canvas.resize((max(1, round(canvas.width * scale)), max(1, round(canvas.height * scale))), Image.LANCZOS)
        return self.emoji[sign]

    def _runs(self, line):
        for i, part in enumerate(EMOJI.split(line)):
            if part:
                yield part, i % 2 == 1

    def width(self, line):
        return sum(self._picture(part).width if emoji else self.font.getlength(part) for part, emoji in self._runs(line))

    def wrap(self, text, limit):
        lines, line = [], ''
        for word in text.split():
            joined = f'{line} {word}' if line else word
            if self.width(joined) <= limit:
                line = joined
                continue
            if line:
                lines.append(line)
            # A word longer than the bubble is cut where it stops fitting.
            while self.width(word) > limit and len(word) > 1:
                cut = len(word) - 1
                while cut > 1 and self.width(word[:cut]) > limit:
                    cut -= 1
                lines.append(word[:cut])
                word = word[cut:]
            line = word
        return lines + [line] if line else lines

    def draw(self, image, x, y, line, colour):
        pen = ImageDraw.Draw(image)
        for part, emoji in self._runs(line):
            if emoji:
                picture = self._picture(part)
                image.alpha_composite(picture, (round(x), round(y + (self.size * 1.25 - picture.height) / 2)))
                x += picture.width
            else:
                pen.text((x, y), part, font=self.font, fill=colour)
                x += self.font.getlength(part)


def rounded(size, radius, colour, scale=4):
    """A rounded rectangle with smooth edges."""
    mask = Image.new('L', (size[0] * scale, size[1] * scale))
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, mask.width - 1, mask.height - 1), radius * scale, fill=255)
    shape = Image.new('RGBA', size, (*colour, 255))
    shape.putalpha(mask.resize(size, Image.LANCZOS))
    return shape


class Scene:
    def __init__(self, job):
        options = job.options
        self.width, self.height = int(options['width']), int(options['height'])
        self.theme = THEMES.get(options.get('theme'), THEMES['dark'])
        accent = str(options.get('accent', '#7C5CFF')).lstrip('#')
        self.accent = tuple(int(accent[i:i + 2], 16) for i in (0, 2, 4))
        w = self.width
        self.text = Text(round(w * 0.042))
        self.pad = (round(w * 0.034), round(w * 0.024))
        self.gap = round(w * 0.018)
        self.side = round(w * 0.05)
        self.line = round(self.text.size * 1.32)
        # Below the header of the app that shows the video, above its caption.
        self.header_top = round(self.height * 0.11)
        self.top = self.header_top + round(w * 0.17)
        self.bottom = round(self.height * 0.78)
        self.messages = options['messages']
        self.bubbles = [self._bubble(message) for message in self.messages]
        self.background = self._background(str(options.get('name', ''))[:40] or 'Чат', job.inputs.get('avatar'))

    def _bubble(self, message):
        lines = self.text.wrap(str(message['text']), self.width * 0.64) or ['…']
        size = (round(max(self.text.width(line) for line in lines)) + 2 * self.pad[0], len(lines) * self.line + 2 * self.pad[1])
        size = (max(size[0], round(self.width * 0.11)), min(size[1], self.bottom - self.top))
        mine = message['mine']
        bubble = rounded(size, self.width * 0.045, self.accent if mine else self.theme['theirs'])
        for i, line in enumerate(lines):
            self.text.draw(bubble, self.pad[0], self.pad[1] + i * self.line, line, (255, 255, 255) if mine else self.theme['text'])
        return bubble

    def _background(self, name, avatar):
        w, h = self.width, self.height
        ramp = Image.linear_gradient('L').resize((w, h))
        image = Image.composite(Image.new('RGB', (w, h), self.theme['bottom']), Image.new('RGB', (w, h), self.theme['top']), ramp).convert('RGBA')
        side = round(w * 0.12)
        if avatar:
            picture = Image.fromarray(read_image(avatar, channels=4))
            least = min(picture.size)
            left, top = (picture.width - least) // 2, (picture.height - least) // 2
            face = picture.crop((left, top, left + least, top + least)).resize((side, side), Image.LANCZOS)
        else:
            face = Image.new('RGBA', (side, side), (*self.accent, 255))
            initial = Text(round(side * 0.5), bold=True)
            letter = name.strip()[:1].upper()
            initial.draw(face, (side - initial.width(letter)) / 2, side * 0.18, letter, (255, 255, 255))
        face.putalpha(rounded((side, side), side / 2, (0, 0, 0)).getchannel('A'))
        image.alpha_composite(face, (self.side, self.header_top))
        title = Text(round(w * 0.046), bold=True)
        shown = title.wrap(name, w * 0.6)[0]
        title.draw(image, self.side + side + self.gap * 2, self.header_top + side * 0.24, shown, self.theme['text'])
        return image

    def typing(self, clock):
        size = (round(self.width * 0.17), self.line + 2 * self.pad[1])
        bubble = rounded(size, self.width * 0.045, self.theme['theirs'])
        pen = ImageDraw.Draw(bubble)
        radius = self.width * 0.009
        for i in range(3):
            lift = max(0, math.sin((clock * 1.6 - i * 0.18) * 2 * math.pi)) * radius * 1.2
            x = size[0] / 2 + (i - 1) * radius * 3.4
            y = size[1] / 2 - lift
            pen.ellipse((x - radius, y - radius, x + radius, y + radius), fill=(*self.theme['faint'], 255))
        return bubble

    def frame(self, clock):
        shown = [(i, m) for i, m in enumerate(self.messages) if m['at'] <= clock]
        items = [(self.bubbles[i], m['mine'], clock - m['at']) for i, m in shown]
        coming = next((m for m in self.messages if m['at'] > clock), None)
        if coming and coming.get('typing') is not None and clock >= coming['typing']:
            items.append((self.typing(clock), False, clock - coming['typing']))
        # What no longer fits pushes the conversation up, smoothly as the newest one arrives.
        heights = [bubble.height + self.gap for bubble, _, _ in items]
        space = self.bottom - self.top
        over = max(0, sum(heights) - space)
        if items:
            before = max(0, sum(heights[:-1]) - space)
            over = before + (over - before) * ease(items[-1][2] / 0.22)
        image = self.background.copy()
        window = Image.new('RGBA', (self.width, space))
        y = -over
        for (bubble, mine, age), height in zip(items, heights):
            grow = ease(age / 0.2)
            if y + bubble.height > 0 and y < space:
                part = bubble
                if grow < 1:
                    scale = 0.8 + 0.2 * grow
                    part = bubble.resize((max(1, round(bubble.width * scale)), max(1, round(bubble.height * scale))), Image.BILINEAR)
                    part.putalpha(part.getchannel('A').point(lambda a: int(a * grow)))
                x = self.width - self.side - part.width if mine else self.side
                _composite(window, part, x, round(y + bubble.height - part.height))
            y += height
        if over > 0:
            # What scrolls out fades under the header instead of being cut off with a ruler.
            fade = round(self.width * 0.07)
            ramp = Image.new('L', window.size, 255)
            ramp.paste(Image.linear_gradient('L').resize((self.width, fade)), (0, 0))
            window.putalpha(ImageChops.multiply(window.getchannel('A'), ramp))
        image.alpha_composite(window, (0, self.top))
        return image.convert('RGB')


def _composite(canvas, part, x, y):
    """`alpha_composite` takes no position above the canvas."""
    canvas.alpha_composite(part, (x, max(0, y)), (0, max(0, -y)))


def ease(share):
    share = min(1.0, max(0.0, share))
    return 1 - (1 - share) ** 3


def run(job):
    options = job.options
    if not options.get('messages'):
        raise TaskError('В переписке нет сообщений')
    scene = Scene(job)
    fps = float(options['fps'])
    total = max(1, round(float(options['duration']) * fps))
    writer = Writer(job.output('video', '.mp4'), scene.width, scene.height, fps)
    last_key, last = None, None
    try:
        for index in range(total):
            clock = index / fps
            moving = any(0 <= clock - m['at'] < 0.25 or (m.get('typing') is not None and m['typing'] <= clock < m['at'])
                         for m in scene.messages)
            key = None if moving else sum(m['at'] <= clock for m in scene.messages)
            if key is None or key != last_key:
                last, last_key = scene.frame(clock), key
            writer.write(last)
            if index % 15 == 0:
                job.step(index / total)
        writer.close()
    except BaseException:
        writer.abort()
        raise
