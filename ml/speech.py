"""Speech to text with the time of every word (faster-whisper): what captions are made of."""
import json
import os
import subprocess

import numpy as np

from frames import TaskError, probe

model = None


def transcribe(job):
    global model
    source = job.inputs.get('audio') or job.inputs['video']
    info = probe(source)
    if not info['audio']:
        raise TaskError('Во входном файле нет звука')
    if model is None:
        from faster_whisper import WhisperModel
        model = WhisperModel('/models/whisper', device='cpu', compute_type='int8',
                             cpu_threads=int(os.environ.get('ML_THREADS', '4')))
    language = job.options.get('language') or 'auto'
    # Decoded by ffmpeg, which reads everything the editor accepts: the decoder that comes with the
    # library breaks with newer versions of its own dependency.
    raw = subprocess.run(['ffmpeg', '-v', 'error', '-i', source, '-map', '0:a:0', '-ac', '1', '-ar', '16000',
                          '-f', 'f32le', 'pipe:1'], capture_output=True, check=True).stdout
    segments, about = model.transcribe(
        np.frombuffer(raw, np.float32), language=None if language == 'auto' else language, word_timestamps=True, vad_filter=True,
        beam_size=5, initial_prompt=job.options.get('hint') or None,
    )
    found = []
    for segment in segments:
        job.step(min(1, segment.end / (info['duration'] or 1)))
        found.append({
            'start': round(segment.start, 3), 'end': round(segment.end, 3), 'text': segment.text.strip(),
            'words': [{'start': round(w.start, 3), 'end': round(w.end, 3), 'word': w.word.strip()}
                      for w in segment.words or []],
        })
    with open(job.output('data', '.json'), 'w', encoding='utf8') as file:
        json.dump({'language': about.language, 'segments': found}, file, ensure_ascii=False)
