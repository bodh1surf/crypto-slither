# Build from the repo root:  docker build -f apps/server/Dockerfile -t arena-server .
# Long-lived process. Do not run this on serverless platforms.
# Debian slim, not Alpine: uWebSockets.js ships glibc binaries.
FROM node:22-bookworm-slim AS build
WORKDIR /repo
RUN corepack enable
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml ./
COPY packages/shared/package.json packages/shared/
COPY apps/server/package.json apps/server/
COPY apps/client/package.json apps/client/
RUN pnpm install --frozen-lockfile
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/server apps/server
RUN pnpm --filter @arena/server build && pnpm --filter @arena/server deploy --prod --legacy /out

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /repo/apps/server/dist ./dist
COPY apps/server/migrations ./migrations
COPY apps/server/terms ./terms
USER node
EXPOSE 8080 8081
# SIGTERM triggers graceful shutdown (refund, persist, exit).
STOPSIGNAL SIGTERM
CMD ["node", "dist/index.js"]
