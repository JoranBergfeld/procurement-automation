# Build stage: fetch the pinned eForms SDK and SchXslt from Maven Central, verify their SHA-256 against
# src/eforms/eforms-sdk.lock.json and compile the SDK's own rules for the notice validator.
FROM node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS eforms
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY scripts/prepare-eforms-sdk.mjs ./scripts/prepare-eforms-sdk.mjs
COPY src/eforms/eforms-sdk.lock.json ./src/eforms/eforms-sdk.lock.json
RUN node scripts/prepare-eforms-sdk.mjs && rm -rf .eforms-sdk/.cache

FROM node:26-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY --from=eforms /app/.eforms-sdk ./.eforms-sdk
ENV PORT=3000
ENV CASE_DB=/data/cases.sqlite
EXPOSE 3000
USER node
CMD ["node", "src/officer-workspace/server.ts"]
