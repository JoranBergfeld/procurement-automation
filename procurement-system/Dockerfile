# Build stage: fetch the pinned eForms SDK and SchXslt from Maven Central, verify their SHA-256 against
# src/eforms/eforms-sdk.lock.json and compile the SDK's own rules for the notice validator.
FROM node:25-bookworm-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370 AS eforms
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY scripts/prepare-eforms-sdk.mjs ./scripts/prepare-eforms-sdk.mjs
COPY src/eforms/eforms-sdk.lock.json ./src/eforms/eforms-sdk.lock.json
RUN node scripts/prepare-eforms-sdk.mjs && rm -rf .eforms-sdk/.cache

FROM node:25-bookworm-slim@sha256:81db02c4b671288a03915da9534dbd54f96d0e7c24d80ccc54f5b36b2e684370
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
