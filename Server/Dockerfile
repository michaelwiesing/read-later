# Dockerfile für ReadLater Server
FROM node:26-alpine

WORKDIR /app
ENV NODE_ENV=production PORT=3003

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

# Datenverzeichnisse gehören dem vorhandenen nicht-root User "node"
RUN mkdir -p uploads content data && chown node:node uploads content data
USER node

EXPOSE 3003
HEALTHCHECK CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1
CMD ["node", "server.js"]
