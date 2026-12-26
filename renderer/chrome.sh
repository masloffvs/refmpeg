#!/bin/sh
# Remotion takes no extra browser flags, so they are added here. "<-loopback>" removes the built-in
# exceptions of Chrome: only the server that serves the bundle is reached without the proxy.
exec /usr/bin/chromium-headless-shell \
  --proxy-server=http://127.0.0.1:3301 \
  "--proxy-bypass-list=<-loopback>;localhost:3100;127.0.0.1:3100" \
  --force-webrtc-ip-handling-policy=disable_non_proxied_udp \
  "$@"
