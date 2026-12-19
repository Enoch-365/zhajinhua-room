FROM node:20-alpine

WORKDIR /app

COPY package.json server.js index.html styles.css ./
COPY js ./js

ENV NODE_ENV=production
ENV PORT=8765

EXPOSE 8765

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:${PORT}/health || exit 1

CMD ["node", "server.js"]
