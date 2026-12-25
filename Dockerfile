FROM node:24-bookworm-slim AS builder
WORKDIR /app
COPY package.json ./
RUN npm install --no-audit --no-fund
COPY . .
RUN npm run build
FROM node:24-bookworm-slim
WORKDIR /app
COPY --from=builder /app/dist ./dist
COPY server ./server
ENV DATA_DIR=/app/data PORT=3000
EXPOSE 3000
VOLUME ["/app/data"]
CMD ["node","server/index.mjs"]
