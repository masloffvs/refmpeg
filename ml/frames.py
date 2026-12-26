"""Video in and out as raw frames, through ffmpeg: it reads everything the editor accepts."""
import json
import subprocess

import numpy as np


class TaskError(Exception):
    """Something about the input or the settings; the message is shown to the person."""


def probe(path):
    out = subprocess.run(
        ['ffprobe', '-v', 'error', '-of', 'json', '-show_streams', '-show_format', path],
        capture_output=True, text=True, check=True,
    )
    data = json.loads(out.stdout)
    video = next((s for s in data['streams'] if s['codec_type'] == 'video'), None)
    audio = any(s['codec_type'] == 'audio' for s in data['streams'])
    duration = float(data['format'].get('duration') or 0)
    if not video:
        return {'width': 0, 'height': 0, 'fps': 0, 'duration': duration, 'audio': audio, 'frames': 0}
    top, bottom = (video.get('avg_frame_rate') or '0/1').split('/')
    fps = float(top) / float(bottom) if float(bottom) else 0
    fps = fps if 1 <= fps <= 120 else 30
    width, height = video['width'], video['height']
    # ffmpeg turns the picture the way the file asks before it hands it over.
    turn = next((d.get('rotation', 0) for d in video.get('side_data_list', []) if 'rotation' in d), 0)
    if abs(int(turn)) % 180 == 90:
        width, height = height, width
    return {
        'width': width, 'height': height, 'fps': fps, 'duration': duration, 'audio': audio,
        'frames': max(1, round(duration * fps)),
    }


def even(value):
    return max(2, int(round(value / 2)) * 2)


def read(path, width, height, fps=None, channels=3, loop=False, fit=None):
    """Yields frames as arrays of `height × width × channels`."""
    filters = []
    if fps:
        filters.append(f'fps={fps:.6f}')
    if fit == 'cover':
        filters.append(f'scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height}')
    else:
        filters.append(f'scale={width}:{height}')
    pix = {1: 'gray', 3: 'rgb24', 4: 'rgba'}[channels]
    command = ['ffmpeg', '-v', 'error', *(['-stream_loop', '-1'] if loop else []), '-i', path,
               '-map', '0:v:0', '-vf', ','.join(filters), '-pix_fmt', pix, '-f', 'rawvideo', 'pipe:1']
    process = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    size = width * height * channels
    try:
        while True:
            data = process.stdout.read(size)
            if len(data) < size:
                return
            frame = np.frombuffer(data, np.uint8)
            yield frame.reshape(height, width, channels) if channels > 1 else frame.reshape(height, width)
    finally:
        process.kill()
        process.wait()


class Writer:
    """Encodes frames; the kind of file follows its extension. `sound` lends its audio track."""

    def __init__(self, path, width, height, fps, channels=3, sound=None):
        pix = {1: 'gray', 3: 'rgb24', 4: 'rgba'}[channels]
        command = ['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', pix,
                   '-s', f'{width}x{height}', '-r', f'{fps:.6f}', '-i', 'pipe:0']
        if sound:
            command += ['-i', sound, '-map', '0:v:0', '-map', '1:a:0?', '-c:a', 'aac', '-b:a', '192k', '-shortest']
        if path.endswith('.mov'):
            command += ['-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le']
        else:
            command += ['-c:v', 'libx264', '-preset', 'veryfast', '-crf', '17', '-pix_fmt', 'yuv420p',
                        '-movflags', '+faststart']
        self.process = subprocess.Popen(command + [path], stdin=subprocess.PIPE, stderr=subprocess.PIPE)

    def write(self, frame):
        try:
            self.process.stdin.write(np.ascontiguousarray(frame).tobytes())
        except BrokenPipeError:
            self.close()

    def close(self):
        if self.process.stdin and not self.process.stdin.closed:
            try:
                self.process.stdin.close()
            except BrokenPipeError:
                pass
        error = self.process.stderr.read().decode(errors='replace')
        if self.process.wait() != 0:
            raise RuntimeError(f'ffmpeg: {error[-800:]}')

    def abort(self):
        self.process.kill()
        self.process.wait()


def read_image(path, channels=3):
    info = probe(path)
    if not info['width']:
        raise TaskError('Это не картинка')
    return next(read(path, info['width'], info['height'], channels=channels))


def write_image(path, frame):
    channels = 1 if frame.ndim == 2 else frame.shape[2]
    pix = {1: 'gray', 3: 'rgb24', 4: 'rgba'}[channels]
    subprocess.run(
        ['ffmpeg', '-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', pix,
         '-s', f'{frame.shape[1]}x{frame.shape[0]}', '-i', 'pipe:0', '-frames:v', '1', path],
        input=np.ascontiguousarray(frame).tobytes(), check=True,
    )
