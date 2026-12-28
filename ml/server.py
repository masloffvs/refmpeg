"""Runs the models for the workers, one task at a time. Holds no secrets and needs no network but theirs."""
import json
import os
import re
import shutil
import threading
import traceback
import uuid
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import background
import chat
import mark
import speech
import track
from frames import TaskError

WORK = os.environ.get('WORK_DIR', '/work')
TASKS = {'background': background.run, 'track': track.track, 'reframe': track.reframe, 'transcribe': speech.transcribe, 'chat': chat.run, 'mark': mark.run}
NAME = re.compile(r'^[a-z][a-z0-9_]*(\.[a-z0-9]{1,8})?$', re.I)

jobs = {}
# The models want every core they can get, so tasks wait their turn.
queue = ThreadPoolExecutor(max_workers=1)


class Cancelled(Exception):
    pass


class Job:
    def __init__(self):
        self.id = str(uuid.uuid4())
        self.dir = os.path.join(WORK, self.id)
        os.makedirs(self.dir)
        self.state, self.progress, self.error = 'new', 0, None
        self.cancelled = threading.Event()
        self.inputs, self.options, self.outputs = {}, {}, {}

    def step(self, done):
        if self.cancelled.is_set():
            raise Cancelled()
        self.progress = round(max(0, min(1, done)) * 100, 1)

    def output(self, name, extension):
        self.outputs[name] = os.path.join(self.dir, f'out-{name}{extension}')
        return self.outputs[name]


def execute(job, task):
    try:
        job.step(0)
        job.state = 'running'
        TASKS[task](job)
        job.progress, job.state = 100, 'done'
    except Cancelled:
        pass
    except TaskError as error:
        job.state, job.error = 'error', str(error)
    except Exception as error:  # the message goes to the person, the trace to the log
        traceback.print_exc()
        job.state, job.error = 'error', f'{type(error).__name__}: {error}'[:600]
    finally:
        if job.cancelled.is_set():
            shutil.rmtree(job.dir, ignore_errors=True)


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'

    def log_message(self, *args):
        pass

    def answer(self, status, body=None):
        data = json.dumps(body if body is not None else {}).encode()
        self.send_response(status)
        self.send_header('content-type', 'application/json')
        self.send_header('content-length', str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def body_to(self, file):
        left = int(self.headers.get('content-length') or 0)
        while left > 0:
            chunk = self.rfile.read(min(left, 1 << 20))
            if not chunk:
                raise ConnectionError('the body ended early')
            file.write(chunk)
            left -= len(chunk)

    def handle_one(self, method):
        parts = self.path.strip('/').split('/')
        if method == 'GET' and parts == ['health']:
            return self.answer(200, {'ok': True})
        # A request made by a web page cannot carry a header of its own without asking first.
        if self.headers.get('x-remppeg') != 'ml':
            self.close_connection = True
            return self.answer(403, {'error': 'forbidden'})
        if method == 'POST' and parts == ['jobs']:
            job = Job()
            jobs[job.id] = job
            return self.answer(201, {'id': job.id})
        job = jobs.get(parts[1]) if len(parts) > 1 and parts[0] == 'jobs' else None
        if not job:
            self.close_connection = True
            return self.answer(404, {'error': 'no such job'})
        if method == 'PUT' and len(parts) == 4 and parts[2] == 'files' and NAME.match(parts[3]):
            with open(os.path.join(job.dir, parts[3]), 'wb') as file:
                self.body_to(file)
            return self.answer(200)
        if method == 'POST' and parts[2:] == ['start']:
            spec = json.loads(self.rfile.read(int(self.headers.get('content-length') or 0)))
            if spec.get('task') not in TASKS or job.state != 'new':
                return self.answer(400, {'error': 'bad task'})
            job.inputs = {key: os.path.join(job.dir, os.path.basename(v)) for key, v in spec.get('inputs', {}).items()}
            job.options = spec.get('options', {})
            job.state = 'queued'
            queue.submit(execute, job, spec['task'])
            return self.answer(202)
        if method == 'GET' and len(parts) == 2:
            return self.answer(200, {'state': job.state, 'progress': job.progress, 'error': job.error,
                                     'outputs': sorted(job.outputs) if job.state == 'done' else []})
        if method == 'GET' and len(parts) == 4 and parts[2] == 'outputs' and parts[3] in job.outputs:
            path = job.outputs[parts[3]]
            self.send_response(200)
            self.send_header('content-type', 'application/octet-stream')
            self.send_header('content-length', str(os.path.getsize(path)))
            self.send_header('x-file', os.path.basename(path))
            self.end_headers()
            with open(path, 'rb') as file:
                shutil.copyfileobj(file, self.wfile)
            return None
        if method == 'DELETE' and len(parts) == 2:
            job.cancelled.set()
            jobs.pop(job.id, None)
            # A running task removes its folder itself, once it has let go of the files.
            if job.state not in ('running', 'queued'):
                shutil.rmtree(job.dir, ignore_errors=True)
            return self.answer(200)
        self.close_connection = True
        return self.answer(404, {'error': 'no such route'})

    def do_GET(self):
        self.handle_one('GET')

    def do_POST(self):
        self.handle_one('POST')

    def do_PUT(self):
        self.handle_one('PUT')

    def do_DELETE(self):
        self.handle_one('DELETE')


if __name__ == '__main__':
    for leftover in os.listdir(WORK):
        shutil.rmtree(os.path.join(WORK, leftover), ignore_errors=True)
    print('ML service is ready')
    ThreadingHTTPServer(('0.0.0.0', 3400), Handler).serve_forever()
