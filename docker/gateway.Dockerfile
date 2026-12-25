# The config is a part of the image, so an update that changes it also replaces the container.
FROM openresty/openresty:1.31.9.1-2-alpine
COPY nginx.conf /usr/local/openresty/nginx/conf/nginx.conf
