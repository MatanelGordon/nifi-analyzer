# syntax=docker/dockerfile:1
# Everything the app needs is inside the image. It never downloads anything while it runs.
FROM node:24-slim AS build
WORKDIR /app
RUN npm install -g pnpm@10.34.10
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY tsconfig.json tsconfig.build.json vite.config.ts ./
COPY scripts ./scripts
COPY src ./src
COPY web ./web
RUN pnpm build && pnpm prune --prod

FROM node:24-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=3000 DATA_DIR=/data
WORKDIR /app
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY package.json llm.md ./
# Lets an AI client that can only start programs use: docker exec -i <container> nifi-mcp
RUN chmod +x dist/app/mcp/stdio.js \
	&& ln -s /app/dist/app/mcp/stdio.js /usr/local/bin/nifi-mcp \
	&& mkdir /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s \
	CMD ["node", "-e", "fetch(`http://127.0.0.1:${process.env.PORT}/health`).then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
CMD ["node", "dist/app/server/index.js"]
