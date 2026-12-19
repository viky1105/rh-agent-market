FROM node:22-bookworm-slim

WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*

COPY backend/package.json backend/package-lock.json ./
RUN npm ci

COPY backend/tsconfig.json ./
COPY backend/src ./src
COPY supabase /supabase
RUN npm run build && npm prune --omit=dev

ENV NODE_ENV=production
ENV PORT=4000
ENV QUANT_DATA_DIR=/quant-data
COPY quant-engine/data /quant-data
EXPOSE 4000
CMD ["node", "dist/index.js"]
