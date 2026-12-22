FROM node:24-bookworm-slim AS base

# Bootstrap Debian HTTPS with Node's bundled CA roots in the slim image.
RUN node -p "require('node:tls').rootCertificates.join('\\n')" > /tmp/node-ca.crt \
    && sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources \
    && apt-get -o Acquire::https::CaInfo=/tmp/node-ca.crt update \
    && apt-get -o Acquire::https::CaInfo=/tmp/node-ca.crt install --yes --no-install-recommends ca-certificates git util-linux \
    && rm -rf /tmp/node-ca.crt /var/lib/apt/lists/*

FROM base AS build

RUN apt-get update \
    && apt-get install --yes --no-install-recommends g++ make python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsconfig.base.json ./
COPY apps/chat-ui/package.json apps/chat-ui/package.json
COPY packages/protocol/package.json packages/protocol/package.json
COPY packages/kernel/package.json packages/kernel/package.json
COPY packages/plugins/package.json packages/plugins/package.json
COPY packages/client/package.json packages/client/package.json
COPY packages/server/package.json packages/server/package.json
COPY packages/vscode-client/package.json packages/vscode-client/package.json
RUN npm ci --workspace @scrapyard/server --workspace @scrapyard/vscode-client --include-workspace-root

COPY packages packages
COPY plugins plugins
RUN npm run build:core \
    && npm prune --omit=dev --workspace @scrapyard/server

FROM base

WORKDIR /app
COPY --from=build --chown=node:node /app/package.json /app/package-lock.json ./
COPY --from=build --chown=node:node /app/node_modules node_modules
COPY --from=build --chown=node:node /app/packages packages
COPY --from=build --chown=node:node /app/plugins plugins

ENV PATH="/app/node_modules/.bin:$PATH" \
    NODE_ENV=production \
    NPM_CONFIG_UPDATE_NOTIFIER=false \
    SCRAPYARD_HOST=0.0.0.0 \
    SCRAPYARD_PORT=8080

RUN mkdir -p /data /repos \
    && chown node:node /data /repos

USER node

EXPOSE 8080
CMD ["node", "packages/server/dist/server.js"]
