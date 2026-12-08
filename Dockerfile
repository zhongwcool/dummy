# Stage 1: Install dependencies & build browser auth/passkey SDK bundle
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY src ./src
RUN npm run build:client && npm prune --omit=dev

# Stage 2: Production runtime
FROM node:22-alpine

# git: 供 utils/serviceVersion.js 读取只读挂载的 .git 版本信息
# nginx: 供 utils/ipHttps.js 在容器内执行 nginx -p /app/deploy/nginx -t 配置校验
# tzdata: 保证日志与客户端统计自然日按东八区 Asia/Shanghai 计算
RUN apk add --no-cache git nginx tzdata \
    && mkdir -p /var/lib/nginx/tmp /run/nginx /var/log/nginx \
    && git config --system --add safe.directory /app

ENV NODE_ENV=production \
    TZ=Asia/Shanghai \
    PORT=5000

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY package.json app.js ./
COPY lib ./lib
COPY middleware ./middleware
COPY routes ./routes
COPY utils ./utils
COPY scripts ./scripts
COPY docs ./docs
COPY public ./public
COPY --from=builder /app/public/js/auth-client.js ./public/js/auth-client.js

RUN mkdir -p /app/data /app/logs /app/public/files /app/public/images /app/public/markdowns /app/public/app-assets /app/deploy/nginx

EXPOSE 5000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
    CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 5000) + '/api/version').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

CMD ["node", "app.js"]
