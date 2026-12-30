FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --no-audit --no-fund
COPY . .
RUN npm run build && mkdir -p /app/data && chown node:node /app/data
USER node
ENV NODE_ENV=production
VOLUME /app/data
EXPOSE 3000
CMD ["node", "server/index.ts"]
