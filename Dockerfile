# Entwine: production container.
# Build:  docker build -t entwine .
# Run:    docker run -p 3000:3000 --env-file .env -v entwine-data:/app/data entwine
FROM node:22-slim

ENV NODE_ENV=production \
    ENTWINE_DATA_DIR=/app/data \
    PORT=3000
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js ./
COPY src ./src
COPY views ./views
COPY public ./public

# The database, encrypted uploads and (if ENTWINE_DATA_KEY is unset) the key file live here.
RUN mkdir -p /app/data && chown node:node /app/data
VOLUME /app/data
USER node

EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "--no-warnings", "server.js"]
