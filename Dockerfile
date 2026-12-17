# syntax=docker/dockerfile:1
FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund

FROM node:22-alpine
ARG APP_VERSION=1.0.0
ARG IMAGE_NAME=ghcr.io/cnmeeko/phone-car-control:latest
ARG BUILD_REVISION=
ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    DATA_DIR=/data \
    PORT=9988 \
    APP_VERSION=${APP_VERSION} \
    IMAGE_NAME=${IMAGE_NAME} \
    BUILD_REVISION=${BUILD_REVISION}

RUN apk add --no-cache tini wget && addgroup -S app 2>/dev/null; adduser -S app -G app 2>/dev/null; true

WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY package.json ./
COPY server ./server
COPY public ./public

RUN mkdir -p /data && chown -R app:app /app /data
USER app

EXPOSE 9988 11883 18083 18084
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:9988/api/auth >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "server/index.js"]
