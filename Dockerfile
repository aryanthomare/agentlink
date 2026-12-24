# The hub only. Agents and the setup command run on each device, outside Docker.
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY hub.mjs cli.mjs ./
COPY lib ./lib
# HOME is fixed because compose.yaml may run this as a user the image doesn't know.
ENV HOME=/home/node AGENTLINK_PORT=7777
USER node
EXPOSE 7777
# A WebSocket server answers a plain web request with 426.
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --start-interval=2s \
  CMD ["node", "-e", "fetch('http://127.0.0.1:7777').then(r => process.exit(r.status === 426 ? 0 : 1), () => process.exit(1))"]
CMD ["node", "cli.mjs", "hub"]
