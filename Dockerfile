# Debian rather than Alpine: the ONNX runtime used by the local embeddings needs glibc.
FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci --ignore-scripts
COPY tsconfig*.json ./
COPY src ./src
RUN npm run build

FROM node:22-bookworm-slim
ENV NODE_ENV=production MODEL_CACHE_DIR=/models
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --ignore-scripts && npm cache clean --force
COPY --from=builder /app/dist ./dist
COPY migrations ./migrations
COPY sample-docs ./sample-docs
RUN mkdir /models && chown node:node /models
USER node
EXPOSE 3000
CMD ["node", "dist/server.js"]
