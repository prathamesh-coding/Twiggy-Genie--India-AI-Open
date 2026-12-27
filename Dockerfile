FROM node:24-slim AS builder

RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

FROM node:24-slim

WORKDIR /app

COPY --from=builder /app/node_modules ./node_modules
COPY . .

ENV NODE_ENV=production
ENV PORT=3000
ENV SQLITE_PATH=/data/twiggy.db

RUN mkdir -p /data

EXPOSE 3000

CMD ["sh", "-c", "npm run migrate && npm run seed && npm start"]
