FROM node:24-slim

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

ENV NODE_ENV=production
ENV PORT=3000
ENV SQLITE_PATH=/data/twiggy.db

RUN mkdir -p /data

EXPOSE 3000

CMD ["sh", "-c", "npm run migrate && npm run seed && npm start"]
