FROM node:24-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    ffmpeg \
    ca-certificates \
    curl \
    && curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
    && chmod a+rx /usr/local/bin/yt-dlp \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm install

COPY server ./server
COPY public-web ./public-web
COPY client/dist ./client/dist

RUN npx tsc -p server/tsconfig.json && npm prune --omit=dev && chmod -R 777 /app

ENV PORT=7860
ENV HOST=0.0.0.0
EXPOSE 7860

CMD ["node", "dist/server/src/index.js"]
