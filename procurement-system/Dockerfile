FROM node:24-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
ENV PORT=3000
ENV CASE_DB=/data/cases.sqlite
EXPOSE 3000
USER node
CMD ["node", "src/officer-workspace/server.ts"]
