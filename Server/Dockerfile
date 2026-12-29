# Dockerfile für ReadLater Server
FROM node:26-alpine

WORKDIR /app
ENV NODE_ENV=production PORT=3003

COPY package*.json ./
RUN npm ci --omit=dev

COPY . .

# Version und Bauzeit für den HTML-Quelltext
ARG APP_VERSION=dev
ARG APP_REVISION=
RUN printf '{"version":"%s","revision":"%s","built":"%s"}\n' \
  "$APP_VERSION" "$APP_REVISION" "$(date -u +%Y-%m-%dT%H:%M:%SZ)" > build-info.json

# Datenverzeichnisse gehören dem vorhandenen nicht-root User "node"
RUN mkdir -p uploads data/content && chown node:node uploads data data/content
USER node

EXPOSE 3003
HEALTHCHECK CMD wget -qO- "http://127.0.0.1:${PORT}/health" || exit 1
CMD ["node", "server.js"]
