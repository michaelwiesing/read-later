FROM node:26-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY LICENSE ./
RUN mkdir data && chown node:node data
USER node
EXPOSE 3003
VOLUME /app/data
HEALTHCHECK CMD wget -qO- "http://127.0.0.1:${PORT:-3003}/health" || exit 1
CMD ["node", "src/server.js"]
