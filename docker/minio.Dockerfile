# MinIO no longer publishes images to Docker Hub or quay.io, so the server and its client
# come from the Alpine repository, which still packages the last community release.
FROM alpine:3.24
RUN apk add --no-cache minio minio-client curl \
 && adduser -D -u 1000 storage && mkdir /data && chown storage /data
USER storage
VOLUME /data
EXPOSE 9000 9001
CMD ["minio", "server", "/data", "--address", ":9000", "--console-address", ":9001"]
