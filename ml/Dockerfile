# Google MediaPipe (segmentation, detection, landmarks) and Whisper (speech to text), with every
# model inside: at run time the service needs no network at all.
FROM python:3.12-slim-bookworm
RUN apt-get update \
  && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg libegl1 libgl1 libgles2 libglib2.0-0 \
    fonts-inter fonts-noto-color-emoji libfribidi0 \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY requirements.txt .
RUN pip install --no-cache-dir --disable-pip-version-check -r requirements.txt

RUN mkdir -p /models && cd /models \
  && base=https://storage.googleapis.com/mediapipe-models \
  && for model in \
    image_segmenter/selfie_multiclass_256x256/float32/latest/selfie_multiclass_256x256.tflite \
    image_segmenter/selfie_segmenter_landscape/float16/latest/selfie_segmenter_landscape.tflite \
    image_segmenter/deeplab_v3/float32/latest/deeplab_v3.tflite \
    object_detector/efficientdet_lite0/float32/latest/efficientdet_lite0.tflite \
    face_detector/blaze_face_short_range/float16/latest/blaze_face_short_range.tflite \
    face_landmarker/face_landmarker/float16/latest/face_landmarker.task \
    pose_landmarker/pose_landmarker_lite/float16/latest/pose_landmarker_lite.task \
    hand_landmarker/hand_landmarker/float16/latest/hand_landmarker.task; \
  do curl -fsSL --retry 3 -O "$base/$model" || exit 1; done
RUN python -c "from huggingface_hub import snapshot_download; snapshot_download('Systran/faster-whisper-small', local_dir='/models/whisper')"

COPY *.py ./
RUN mkdir /work && chown nobody /work
USER nobody
ENV PYTHONUNBUFFERED=1 HOME=/tmp MPLCONFIGDIR=/tmp
EXPOSE 3400
CMD ["python", "server.py"]
