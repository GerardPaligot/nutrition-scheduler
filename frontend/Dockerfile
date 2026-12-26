FROM node:24-alpine AS build
WORKDIR /source
ENV ASTRO_TELEMETRY_DISABLED=1
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build

FROM nginx/nginx-unprivileged:alpine
COPY ops/nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /source/dist/ /usr/share/nginx/html/
