"""Finds faces, people, objects, hands and poses with MediaPipe, and follows them through a clip."""
import mediapipe as mp
import numpy as np

vision = mp.tasks.vision
HAND_LINKS = [(0, 1), (1, 2), (2, 3), (3, 4), (0, 5), (5, 6), (6, 7), (7, 8), (5, 9), (9, 10), (10, 11), (11, 12),
              (9, 13), (13, 14), (14, 15), (15, 16), (13, 17), (17, 18), (18, 19), (19, 20), (0, 17)]
POSE_LINKS = [(11, 12), (11, 13), (13, 15), (12, 14), (14, 16), (11, 23), (12, 24), (23, 24), (23, 25),
              (25, 27), (24, 26), (26, 28), (27, 31), (28, 32)]


def _around(points):
    xs, ys = points[:, 0], points[:, 1]
    return [float(xs.min()), float(ys.min()), float(xs.max() - xs.min()), float(ys.max() - ys.min())]


class Detector:
    """`find(frame, ms)` → a list of {label, score, box: [x, y, w, h], points?} in pixels."""

    def __init__(self, target, label=None, video=True, score=0.4):
        self.target = target
        self.video = video
        self.links = HAND_LINKS if target == 'hand' else POSE_LINKS if target == 'pose' else []
        common = {'running_mode': vision.RunningMode.VIDEO if video else vision.RunningMode.IMAGE}
        base = lambda path: mp.tasks.BaseOptions(model_asset_path=f'/models/{path}')
        if target == 'face':
            self.task = vision.FaceDetector.create_from_options(vision.FaceDetectorOptions(
                base_options=base('blaze_face_short_range.tflite'), min_detection_confidence=score, **common))
        elif target == 'hand':
            self.task = vision.HandLandmarker.create_from_options(vision.HandLandmarkerOptions(
                base_options=base('hand_landmarker.task'), num_hands=4, **common))
        elif target == 'pose':
            self.task = vision.PoseLandmarker.create_from_options(vision.PoseLandmarkerOptions(
                base_options=base('pose_landmarker_lite.task'), num_poses=4, **common))
        else:
            allowed = ['person'] if target == 'person' else [label or 'person']
            self.task = vision.ObjectDetector.create_from_options(vision.ObjectDetectorOptions(
                base_options=base('efficientdet_lite0.tflite'), score_threshold=score, max_results=10,
                category_allowlist=allowed, **common))

    def find(self, frame, ms=0):
        image = mp.Image(image_format=mp.ImageFormat.SRGB, data=np.ascontiguousarray(frame))
        detect = self.target not in ('hand', 'pose')
        name = 'detect_for_video' if self.video else 'detect'
        result = getattr(self.task, name)(image, ms) if self.video else getattr(self.task, name)(image)
        height, width = frame.shape[:2]
        if detect:
            found = []
            for item in result.detections:
                box, category = item.bounding_box, item.categories[0]
                found.append({
                    'label': category.category_name or self.target, 'score': round(float(category.score), 3),
                    'box': [box.origin_x, box.origin_y, box.width, box.height],
                })
            return found
        sets = result.hand_landmarks if self.target == 'hand' else result.pose_landmarks
        found = []
        for landmarks in sets:
            points = np.array([[p.x * width, p.y * height] for p in landmarks])
            found.append({
                'label': self.target, 'score': 1.0, 'box': _around(points),
                'points': [[round(float(x), 1), round(float(y), 1)] for x, y in points],
            })
        return found

    def close(self):
        self.task.close()


def _overlap(a, b):
    x = max(0, min(a[0] + a[2], b[0] + b[2]) - max(a[0], b[0]))
    y = max(0, min(a[1] + a[3], b[1] + b[3]) - max(a[1], b[1]))
    both = x * y
    return both / (a[2] * a[3] + b[2] * b[3] - both + 1e-6)


class Tracker:
    """Gives the same number to the same thing from frame to frame, and steadies its box."""

    def __init__(self, smoothing=0.5, patience=8):
        self.smoothing, self.patience = smoothing, patience
        self.tracks, self.next = [], 1

    def update(self, found):
        free = list(self.tracks)
        for item in sorted(found, key=lambda d: -d['score']):
            best = max(free, key=lambda t: _overlap(t['box'], item['box']), default=None)
            if best is not None and _overlap(best['box'], item['box']) > 0.2:
                free.remove(best)
                old = best['box']
                item['box'] = [o * self.smoothing + n * (1 - self.smoothing) for o, n in zip(old, item['box'])]
                best.update(item, missed=0)
            else:
                self.tracks.append({**item, 'id': self.next, 'missed': 0})
                self.next += 1
        for lost in free:
            lost['missed'] += 1
        self.tracks = [t for t in self.tracks if t['missed'] <= self.patience]
        # A thing that blinks out for a few frames stays where it was.
        return [t for t in self.tracks if t['missed'] <= 3]
