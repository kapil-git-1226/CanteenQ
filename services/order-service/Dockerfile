# syntax=docker/dockerfile:1
# Build context: repository root (compose sets `context: .`).
FROM node:22.11.0-alpine3.20 AS build
WORKDIR /app
COPY package.json package-lock.json .npmrc tsconfig.base.json ./
COPY apps ./apps
COPY packages ./packages
COPY services ./services
RUN npm ci --no-audit --no-fund -w @canteenq/order-service --include-workspace-root
RUN npm run build -w @canteenq/contracts -w @canteenq/logger -w @canteenq/http-common -w @canteenq/messaging -w @canteenq/order-service

FROM node:22.11.0-alpine3.20 AS prod-deps
WORKDIR /app
COPY package.json package-lock.json .npmrc ./
COPY apps ./apps
COPY packages ./packages
COPY services ./services
RUN npm ci --omit=dev --no-audit --no-fund -w @canteenq/order-service

FROM node:22.11.0-alpine3.20 AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/packages/contracts/package.json ./packages/contracts/package.json
COPY --from=build --chown=node:node /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build --chown=node:node /app/packages/logger/package.json ./packages/logger/package.json
COPY --from=build --chown=node:node /app/packages/logger/dist ./packages/logger/dist
COPY --from=build --chown=node:node /app/packages/http-common/package.json ./packages/http-common/package.json
COPY --from=build --chown=node:node /app/packages/http-common/dist ./packages/http-common/dist
COPY --from=build --chown=node:node /app/packages/messaging/package.json ./packages/messaging/package.json
COPY --from=build --chown=node:node /app/packages/messaging/dist ./packages/messaging/dist
COPY --from=build --chown=node:node /app/services/order-service/package.json ./services/order-service/package.json
COPY --from=build --chown=node:node /app/services/order-service/dist ./services/order-service/dist
COPY --chown=node:node package.json ./package.json
USER node
WORKDIR /app/services/order-service
EXPOSE 4004
CMD ["node", "dist/server.js"]
