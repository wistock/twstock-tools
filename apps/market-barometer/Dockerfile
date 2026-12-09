# 從 repo 根目錄建置：docker compose -f apps/market-barometer/docker-compose.yml up -d --build
FROM node:22-alpine
ENV NODE_ENV=production STOCKTOOLS_DOCKER=1 HOST=0.0.0.0 TZ=Asia/Taipei STOCKTOOLS_HOME=/home/stocktools/.stocktools
WORKDIR /repo
COPY package.json package-lock.json ./
COPY packages ./packages
COPY apps/market-barometer ./apps/market-barometer
RUN npm ci --omit=dev --no-audit --no-fund -w market-barometer
RUN addgroup -S stocktools && adduser -S stocktools -G stocktools && mkdir -p apps/market-barometer/data /home/stocktools/.stocktools && chown -R stocktools:stocktools apps/market-barometer/data /home/stocktools
USER stocktools
WORKDIR /repo/apps/market-barometer
EXPOSE 8787 8788
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:8787/api/status >/dev/null || exit 1
CMD ["node","server.mjs"]
