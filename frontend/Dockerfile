# Build context must be frontend/.
# Optional Railway service. The lower-cost layout serves this build from the API image instead.

FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
ARG VITE_API_URL=
ENV VITE_API_URL=$VITE_API_URL
RUN npm run build

FROM nginx:1.27-alpine
COPY nginx.conf /etc/nginx/templates/default.conf.template
COPY docker-entrypoint.sh /docker-entrypoint-vireo.sh
RUN chmod +x /docker-entrypoint-vireo.sh
ENV PORT=80
EXPOSE 80
CMD ["/docker-entrypoint-vireo.sh"]
