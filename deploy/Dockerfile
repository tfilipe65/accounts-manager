# Accounts Manager for the web server (accounts.algarvebuilders.net).
# Build from the project folder:   docker compose -f deploy/docker-compose.yml build
# (or:  docker build -f deploy/Dockerfile -t accounts-manager .)
#
# Two stages: the first builds the app on Linux (so the build carries no Windows paths), the second is the small image
# that runs it. The company data is NOT in the image: it lives in the /data volume.

# ---- stage 1: build ----
FROM node:22-bookworm-slim AS build
WORKDIR /src
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci
COPY . .
# The web address people type: the app accepts forms posted from it.
ARG ACCOUNTS_ALLOWED_ORIGINS=accounts.algarvebuilders.net
ENV ACCOUNTS_ALLOWED_ORIGINS=${ACCOUNTS_ALLOWED_ORIGINS}
RUN node scripts/prepare-server.mjs

# ---- stage 2: run ----
FROM node:22-bookworm-slim
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    ACCOUNTS_SERVER=1 \
    NEXT_MANUAL_SIG_HANDLE=true \
    HOSTNAME=0.0.0.0 \
    PORT=3000 \
    ACCOUNTS_DATA_DIR=/data \
    ACCOUNTS_RESOURCES_DIR=/app \
    TZ=Europe/Lisbon
WORKDIR /app
COPY --from=build /src/server-bundle/ /app/
RUN mkdir -p /data && chown -R node:node /data /app
USER node
VOLUME ["/data"]
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
WORKDIR /app/server
CMD ["node", "server.js"]
