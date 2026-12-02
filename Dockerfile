FROM node:22-bookworm-slim

ENV DEBIAN_FRONTEND=noninteractive \
    NODE_ENV=production \
    PORT=7860 \
    DATA_DIR=/app/data

# Install Calibre CLI (ebook-convert & ebook-meta) for MOBI/AZW3 -> EPUB conversion & cover embedding
RUN apt-get update && \
    apt-get install -y --no-install-recommends calibre ca-certificates && \
    apt-get clean && \
    rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

RUN mkdir -p /app/data/tmp /app/data/books /app/data/covers && \
    chown -R node:node /app

USER node

EXPOSE 7860

CMD ["node", "src/server.js"]
