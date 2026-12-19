# Build context must be the repository root.
# This image serves the API and the built frontend, which is the lowest-cost Railway layout.

FROM node:22-bookworm-slim AS frontend
WORKDIR /frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
ARG VITE_API_URL=
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

FROM node:22-bookworm-slim
WORKDIR /app
RUN apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*

COPY backend/package.json backend/package-lock.json ./
RUN npm ci

COPY backend/tsconfig.json ./
COPY backend/src ./src
COPY supabase /supabase
RUN npm run build && npm prune --omit=dev

COPY quant-engine/data /quant-data
COPY --from=frontend /frontend/dist /app/public

ENV NODE_ENV=production
ENV QUANT_DATA_DIR=/quant-data
ENV FRONTEND_DIST=/app/public
ENV POSTGRES_MIGRATION_PATH=/supabase/migrations/001_initial_schema.sql
EXPOSE 4000
CMD ["node", "dist/index.js"]
