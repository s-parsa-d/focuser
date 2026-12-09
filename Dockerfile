FROM node:24-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY server.mjs ./
COPY lib ./lib
COPY scripts ./scripts
COPY migrations ./migrations
COPY public ./public
USER node
EXPOSE 3000
CMD ["node", "server.mjs"]

FROM runtime AS test
COPY test ./test
CMD ["npm", "test"]

FROM runtime AS production
