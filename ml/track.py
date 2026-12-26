"""Two things to do with what was found: draw on it (or hide it), and keep the camera on it."""
import json

import cv2
import numpy as np

from detect import Detector, Tracker
from frames import TaskError, Writer, even, probe, read, read_image

COLORS = [(170, 199, 255), (125, 219, 163), (245, 189, 111), (211, 187, 255), (255, 177, 197)]


def _region(box, width, height, grow):
    x, y, w, h = box
    x0, y0 = int(max(0, x - w * grow)), int(max(0, y - h * grow))
    x1, y1 = int(min(width, x + w * (1 + grow))), int(min(height, y + h * (1 + grow)))
    return x0, y0, x1, y1


def draw(frame, found, effect, links, layer, scale, place):
    height, width = frame.shape[:2]
    out = frame.copy()
    line = max(2, min(width, height) // 300)
    for item in found:
        color = COLORS[item['id'] % len(COLORS)]
        x0, y0, x1, y1 = _region(item['box'], width, height, 0.12 if effect in ('blur', 'pixelate') else 0)
        if x1 - x0 < 2 or y1 - y0 < 2:
            continue
        if effect in ('blur', 'pixelate'):
            patch = out[y0:y1, x0:x1]
            if effect == 'blur':
                hidden = cv2.GaussianBlur(patch, (0, 0), max(3, (x1 - x0) / 8))
            else:
                small = cv2.resize(patch, (max(1, (x1 - x0) // max(8, (x1 - x0) // 10)),
                                           max(1, (y1 - y0) // max(8, (x1 - x0) // 10))))
                hidden = cv2.resize(small, (x1 - x0, y1 - y0), interpolation=cv2.INTER_NEAREST)
            round_ = np.zeros(patch.shape[:2], np.float32)
            cv2.ellipse(round_, ((x1 - x0) // 2, (y1 - y0) // 2), ((x1 - x0) // 2, (y1 - y0) // 2), 0, 0, 360, 1, -1)
            round_ = cv2.GaussianBlur(round_, (0, 0), max(1, (x1 - x0) / 40))[..., None]
            out[y0:y1, x0:x1] = (hidden * round_ + patch * (1 - round_)).astype(np.uint8)
        elif effect == 'boxes':
            cv2.rectangle(out, (x0, y0), (x1, y1), color, line)
            for a, b in links:
                points = item['points']
                cv2.line(out, tuple(map(int, points[a])), tuple(map(int, points[b])), color, line, cv2.LINE_AA)
            for point in item.get('points', []):
                cv2.circle(out, tuple(map(int, point)), line + 1, (255, 255, 255), -1, cv2.LINE_AA)
            size = max(0.5, width / 1600)
            cv2.putText(out, f'{item["label"]} {item["id"]}', (x0, max(int(24 * size), y0 - 8)),
                        cv2.FONT_HERSHEY_SIMPLEX, size, color, line, cv2.LINE_AA)
        elif effect == 'sticker':
            _paste(out, layer, item['box'], scale, place)
    return out


def _paste(frame, layer, box, scale, place):
    """Puts a picture with transparency on the thing and keeps it there."""
    x, y, w, h = box
    new_w = max(2, int(w * scale))
    new_h = max(2, int(layer.shape[0] * new_w / layer.shape[1]))
    sticker = cv2.resize(layer, (new_w, new_h), interpolation=cv2.INTER_AREA)
    left = int(x + w / 2 - new_w / 2)
    top = int(y - new_h if place == 'above' else y + h if place == 'below' else y + h / 2 - new_h / 2)
    x0, y0 = max(0, left), max(0, top)
    x1, y1 = min(frame.shape[1], left + new_w), min(frame.shape[0], top + new_h)
    if x1 <= x0 or y1 <= y0:
        return
    part = sticker[y0 - top:y1 - top, x0 - left:x1 - left]
    alpha = part[..., 3:4] / 255.0
    frame[y0:y1, x0:x1] = (part[..., :3] * alpha + frame[y0:y1, x0:x1] * (1 - alpha)).astype(np.uint8)


def track(job):
    source = job.inputs['video']
    info = probe(source)
    options = job.options
    effect = options.get('effect', 'boxes')
    layer = None
    if effect == 'sticker':
        if 'layer' not in job.inputs:
            raise TaskError('Для эффекта «Sticker» подключите Layer')
        layer = read_image(job.inputs['layer'], channels=4)
    width, height = even(info['width']), even(info['height'])
    detector = Detector(options.get('target', 'face'), options.get('label'))
    tracker = Tracker(float(options.get('smoothing', 0.5)))
    writer = Writer(job.output('video', '.mp4'), width, height, info['fps'], sound=source)
    seen = []
    try:
        for index, frame in enumerate(read(source, width, height, fps=info['fps'])):
            job.step(index / info['frames'])
            found = tracker.update(detector.find(frame, int(index * 1000 / info['fps'])))
            seen.append({'t': round(index / info['fps'], 3), 'objects': [{
                'id': item['id'], 'label': item['label'], 'score': item['score'],
                'box': [round(float(v), 1) for v in item['box']],
                **({'points': item['points']} if 'points' in item else {}),
            } for item in found]})
            writer.write(draw(frame, found, effect, detector.links, layer,
                              float(options.get('scale', 1.2)), options.get('place', 'center')))
        writer.close()
    except BaseException:
        writer.abort()
        raise
    finally:
        detector.close()
    with open(job.output('data', '.json'), 'w', encoding='utf8') as file:
        json.dump({'width': width, 'height': height, 'fps': info['fps'], 'frames': seen}, file)


def reframe(job):
    """Crops to another shape, following the subject. Knowing the whole path first, the camera never lags."""
    source = job.inputs['video']
    info = probe(source)
    options = job.options
    width, height = even(info['width']), even(info['height'])
    a, b = (int(v) for v in options.get('aspect', '9:16').split(':'))
    if width / height > a / b:
        crop_w, crop_h = even(height * a / b), height
    else:
        crop_w, crop_h = width, even(width * b / a)
    crop_w, crop_h = min(crop_w, width), min(crop_h, height)

    detector = Detector(options.get('target', 'face'), options.get('label'))
    tracker = Tracker(0)
    step = max(1, round(info['fps'] / 8))
    times, centers, followed = [], [], None
    total = 0
    try:
        for index, frame in enumerate(read(source, width, height, fps=info['fps'])):
            total = index + 1
            if index % step:
                continue
            job.step(0.5 * index / info['frames'])
            found = tracker.update(detector.find(frame, int(index * 1000 / info['fps'])))
            if not found:
                continue
            # The same one as before; when it is gone, the biggest there is.
            main = next((i for i in found if i['id'] == followed), None) or max(found, key=lambda i: i['box'][2] * i['box'][3])
            followed = main['id']
            x, y, w, h = main['box']
            times.append(index)
            centers.append((x + w / 2, y + h / 2))
    finally:
        detector.close()
    if not centers:
        raise TaskError('В кадре не нашлось, за чем следить: выберите другой Target')

    every = np.arange(total)
    path = np.stack([np.interp(every, times, [c[axis] for c in centers]) for axis in (0, 1)], axis=1)
    window = max(1, int(info['fps'] * float(options.get('smoothing', 1.0))))
    if window > 1:
        kernel = np.hanning(window + 2)[1:-1]
        kernel /= kernel.sum()
        for axis in (0, 1):
            padded = np.pad(path[:, axis], (window, window), mode='edge')
            path[:, axis] = np.convolve(padded, kernel, mode='same')[window:-window]

    out_h = even(float(options.get('height') or crop_h))
    out_w = even(out_h * crop_w / crop_h)
    writer = Writer(job.output('video', '.mp4'), out_w, out_h, info['fps'], sound=source)
    try:
        for index, frame in enumerate(read(source, width, height, fps=info['fps'])):
            job.step(0.5 + 0.5 * index / info['frames'])
            cx, cy = path[min(index, total - 1)]
            x = int(np.clip(cx - crop_w / 2, 0, width - crop_w))
            # A face belongs in the upper part of a vertical frame.
            y = int(np.clip(cy - crop_h * 0.4, 0, height - crop_h))
            part = frame[y:y + crop_h, x:x + crop_w]
            if (out_w, out_h) != (crop_w, crop_h):
                part = cv2.resize(part, (out_w, out_h), interpolation=cv2.INTER_LANCZOS4)
            writer.write(part)
        writer.close()
    except BaseException:
        writer.abort()
        raise
