"""Removes or replaces what is behind the subject, with MediaPipe's Image Segmenter."""
import os
import queue
from collections import deque
from concurrent.futures import ThreadPoolExecutor

import cv2
import mediapipe as mp
import numpy as np

from frames import TaskError, Writer, even, probe, read, read_image, write_image

MODELS = {
    # Best edges of the three for people; hair, skin, clothes are told apart from the background.
    'person': '/models/selfie_multiclass_256x256.tflite',
    # Twenty times smaller and faster; made for a person close to the camera.
    'fast': '/models/selfie_segmenter_landscape.tflite',
    # People, pets, cars, furniture and other everyday things, coarsely.
    'objects': '/models/deeplab_v3.tflite',
}


# Frames are independent, and one copy of a model keeps one core busy: a few of them work side by side.
COPIES = max(1, min(3, int(os.environ.get('ML_THREADS', '4')), os.cpu_count() or 1))
# The models look at 256 pixels, so the frame they get may as well be small.
LOOK = 640


class Segmenter:
    def __init__(self, options, video):
        self.model = options.get('model', 'person')
        self.threshold = float(options.get('threshold', 0.5))
        self.feather = float(options.get('feather', 0))
        self.shrink = int(options.get('shrink', 0))
        self.smoothing = float(options.get('smoothing', 0.3)) if video else 0
        self.previous = None
        self.copies = COPIES if video else 1
        self.free = queue.Queue()
        for _ in range(self.copies):
            self.free.put(mp.tasks.vision.ImageSegmenter.create_from_options(mp.tasks.vision.ImageSegmenterOptions(
                base_options=mp.tasks.BaseOptions(model_asset_path=MODELS[self.model]),
                running_mode=mp.tasks.vision.RunningMode.IMAGE,
                output_confidence_masks=True, output_category_mask=False,
            )))

    def look(self, frame):
        """How much of every pixel belongs to the subject, 0…1, at the size the model is shown."""
        scale = min(1, LOOK / max(frame.shape[:2]))
        small = frame if scale == 1 else cv2.resize(frame, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        segmenter = self.free.get()
        try:
            image = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(small))
            masks = segmenter.segment(image).confidence_masks
            # One mask is the subject itself; several start with the background.
            first = np.squeeze(masks[0].numpy_view()).astype(np.float32)
        finally:
            self.free.put(segmenter)
        alpha = first.copy() if len(masks) == 1 else 1.0 - first
        # The picture itself says where the edge really is.
        radius = max(2, min(small.shape[:2]) // 120)
        return cv2.ximgproc.guidedFilter(small, alpha, radius, 1e-4 * 255 * 255)

    def finish(self, alpha, frame):
        """In the order of the frames: steadies the mask, brings it to the frame and shapes its edge."""
        if self.smoothing > 0 and self.previous is not None:
            alpha = alpha * (1 - self.smoothing) + self.previous * self.smoothing
        self.previous = alpha
        height, width = frame.shape[:2]
        alpha = cv2.resize(alpha, (width, height), interpolation=cv2.INTER_LINEAR)
        softness = 0.25
        alpha = np.clip((alpha - self.threshold + softness) / (2 * softness), 0, 1)
        if self.shrink:
            kernel = np.ones((abs(self.shrink) * 2 + 1,) * 2, np.uint8)
            alpha = (cv2.erode if self.shrink > 0 else cv2.dilate)(alpha, kernel)
        if self.feather > 0:
            alpha = cv2.GaussianBlur(alpha, (0, 0), self.feather)
        return alpha

    def mask(self, frame):
        return self.finish(self.look(frame), frame)

    def masks(self, frames):
        """Yields (frame, mask) in order, with several frames being looked at at once."""
        with ThreadPoolExecutor(self.copies) as pool:
            waiting = deque()
            for frame in frames:
                waiting.append((frame, pool.submit(self.look, frame)))
                if len(waiting) > self.copies:
                    first, found = waiting.popleft()
                    yield first, self.finish(found.result(), first)
            for first, found in waiting:
                yield first, self.finish(found.result(), first)

    def close(self):
        while not self.free.empty():
            self.free.get().close()


def subject_box(path, info, options, is_video):
    """Where the subject ever is, looked at twice a second."""
    segmenter = Segmenter({**options, 'smoothing': 0, 'feather': 0}, is_video)
    fps = min(2, info['fps']) if is_video else None
    union = None
    try:
        for _, alpha in segmenter.masks(read(path, info['width'], info['height'], fps=fps)):
            ys, xs = np.nonzero(alpha > 0.4)
            if len(xs) < 50:
                continue
            box = [xs.min(), ys.min(), xs.max() + 1, ys.max() + 1]
            union = box if union is None else [
                min(union[0], box[0]), min(union[1], box[1]), max(union[2], box[2]), max(union[3], box[3]),
            ]
    finally:
        segmenter.close()
    if union is None:
        raise TaskError('Человека или предмета в кадре не нашлось')
    pad = int(0.02 * max(info['width'], info['height']))
    # The bottom edge stays where the subject ends, so that a cut-out person can stand on the frame.
    x0, y0 = max(0, union[0] - pad), max(0, union[1] - pad)
    x1, y1 = min(info['width'], union[2] + pad), min(info['height'], union[3])
    return x0, y0, even(x1 - x0 - 1), even(y1 - y0 - 1)


class Backdrop:
    """What goes behind the subject, frame by frame."""

    def __init__(self, inputs, options, width, height, fps):
        self.kind = options.get('background', 'transparent')
        self.blur = float(options.get('blur', 20))
        color = options.get('color', '#00b140').lstrip('#')
        self.color = np.full((height, width, 3), [int(color[i:i + 2], 16) for i in (0, 2, 4)], np.uint8)
        self.still = self.frames = None
        if self.kind == 'media':
            path = inputs.get('backdrop')
            if not path:
                raise TaskError('Для фона «Из входа» подключите Background')
            if probe(path)['duration'] > 0.2:
                self.frames = read(path, width, height, fps=fps, loop=True, fit='cover')
            else:
                self.still = next(read(path, width, height, fit='cover'))

    def behind(self, frame, alpha):
        if self.kind == 'color':
            return self.color
        if self.kind == 'blur':
            small = cv2.resize(frame, None, fx=0.25, fy=0.25, interpolation=cv2.INTER_AREA).astype(np.float32)
            # Only the background is blurred: otherwise the subject leaves a halo of its own colours.
            keep = 1.0 - cv2.resize(alpha, (small.shape[1], small.shape[0]))
            sigma = max(0.5, self.blur / 4)
            top = cv2.GaussianBlur(small * keep[..., None], (0, 0), sigma)
            bottom = cv2.GaussianBlur(keep, (0, 0), sigma)[..., None]
            blurred = top / np.maximum(bottom, 1e-3)
            return cv2.resize(blurred, (frame.shape[1], frame.shape[0])).clip(0, 255).astype(np.uint8)
        if self.frames is not None:
            return next(self.frames)
        return self.still


def compose(frame, alpha, backdrop):
    if backdrop.kind == 'transparent':
        return np.dstack([frame, (alpha * 255).astype(np.uint8)])
    a = alpha[..., None]
    return (frame * a + backdrop.behind(frame, alpha) * (1 - a)).astype(np.uint8)


def run(job):
    source = job.inputs.get('video') or job.inputs.get('image')
    is_video = 'video' in job.inputs
    info = probe(source)
    options = job.options
    crop = subject_box(source, info, options, is_video) if options.get('crop') else None
    x, y, width, height = crop or (0, 0, even(info['width']), even(info['height']))
    backdrop = Backdrop(job.inputs, options, width, height, info['fps'] or 30)
    segmenter = Segmenter(options, is_video)
    transparent = backdrop.kind == 'transparent'
    try:
        if not is_video:
            frame = read_image(source)
            alpha = segmenter.mask(frame)[y:y + height, x:x + width]
            picture = frame[y:y + height, x:x + width]
            write_image(job.output('result', '.png'), compose(picture, alpha, backdrop))
            write_image(job.output('matte', '.png'), (alpha * 255).astype(np.uint8))
            return
        result = Writer(job.output('result', '.mov' if transparent else '.mp4'), width, height, info['fps'],
                        channels=4 if transparent else 3, sound=source)
        matte = Writer(job.output('matte', '.mp4'), width, height, info['fps'], channels=1)
        try:
            frames = read(source, info['width'], info['height'], fps=info['fps'])
            for index, (frame, alpha) in enumerate(segmenter.masks(frames)):
                job.step(index / info['frames'])
                alpha = alpha[y:y + height, x:x + width]
                picture = frame[y:y + height, x:x + width]
                result.write(compose(picture, alpha, backdrop))
                matte.write((alpha * 255).astype(np.uint8))
            result.close()
            matte.close()
        except BaseException:
            result.abort()
            matte.abort()
            raise
    finally:
        segmenter.close()
