FROM node:24-bookworm-slim AS build

RUN apt-get update \
    && apt-get install --yes --no-install-recommends g++ git make python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json tsconfig.json tsconfig.base.json ./
COPY packages/protocol/package.json packages/protocol/package.json
COPY packages/kernel/package.json packages/kernel/package.json
COPY packages/plugins/package.json packages/plugins/package.json
COPY packages/client/package.json packages/client/package.json
COPY packages/server/package.json packages/server/package.json
COPY packages/vscode-client/package.json packages/vscode-client/package.json
RUN npm ci

COPY packages packages
COPY plugins plugins
RUN npm run build \
    && npm prune --omit=dev

FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install --yes --no-install-recommends ca-certificates git \
    && rm -rf /var/lib/apt/lists/*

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
