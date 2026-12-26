# syntax=docker/dockerfile:1
# Remotion projects are rendered apart from the workers: this image runs code people upload.
FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates chromium-headless-shell fontconfig fonts-inter fonts-roboto-unhinted fonts-dejavu-core \
      fonts-noto-core fonts-noto-cjk fonts-noto-color-emoji \
 && rm -rf /var/lib/apt/lists/* \
 && fc-cache -f \
 && test -x /usr/bin/chromium-headless-shell
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY *.mjs ./
COPY --chmod=755 chrome.sh ./
RUN install -d -o node -g node /cache
USER node
ENV BROWSER=/app/chrome.sh
EXPOSE 3300
CMD ["node", "server.mjs"]
