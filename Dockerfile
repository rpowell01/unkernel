FROM node:24-alpine AS builder

WORKDIR /app

# Install pnpm and curl (Alpine doesn't include curl by default)
RUN npm install -g pnpm@12.14.0 && \
    apk add --no-cache curl

# Accept jaunt build-time env vars (Coolify passes these as build args)
ARG VITE_JAUNT_API
ARG VITE_JAUNT_TOKEN

# Copy workspace files and source code (web subpackage)
COPY . ./

# Install dependencies (root + web subpackage)
RUN pnpm install --frozen-lockfile

# Download kernel release assets for local serving (avoids CORS origin restrictions
# on the release mirror which blocks non-unkernel.dev origins)
RUN mkdir -p web/vendor/build/bundle web/vendor/build/distro && \
    curl -fsSL -o web/vendor/build/bundle/unkernel.wasm \
        "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/unkernel.wasm" && \
    curl -fsSL -o web/vendor/build/bundle/unkernel-smp.wasm \
        "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/unkernel-smp.wasm" && \
    curl -fsSL -o web/vendor/build/bundle/unkernel-up.wasm \
        "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/unkernel-up.wasm" && \
    curl -fsSL -o web/vendor/build/distro/distros.json \
        "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/distros.json" && \
    curl -fsSL -o web/vendor/build/distro/alpine.erofs \
        "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/alpine.erofs" && \
    curl -fsSL -o web/vendor/build/distro/debian.erofs \
        "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/debian.erofs"

# Build the web app using local kernel (KW_LOCAL=1 avoids the CORS-blocked mirror)
ENV KW_SKIP_ABI_CHECK=1
ENV KW_LOCAL=1
ENV KW_KERNEL=vendor/build/bundle/unkernel.wasm
ENV KW_DISTROS=vendor/build/distro
# Pass jaunt env vars to Vite build (define plugin reads process.env)
ENV VITE_JAUNT_API=${VITE_JAUNT_API}
ENV VITE_JAUNT_TOKEN=${VITE_JAUNT_TOKEN}
RUN pnpm --filter unkernel-web build

# Production stage
FROM node:24-alpine

WORKDIR /app

# Copy built output from builder
COPY --from=builder /app/web/.output ./.output
COPY --from=builder /app/web/public ./public
COPY --from=builder /app/node_modules ./node_modules

# Copy local kernel assets for serving from our own origin
COPY --from=builder /app/web/vendor/build/bundle ./vendor/build/bundle
COPY --from=builder /app/web/vendor/build/distro ./vendor/build/distro

# Copy jaunt server dist files
COPY --from=builder /app/server/dist ./server/dist

# Set up environment defaults for jaunt server
# These will be overridden by Coolify or docker run -e flags
ENV JAUNT_SQLITE_PATH=/app/.jaunt/jaunt.sqlite \
    JAUNT_OWNER_TOKENS='{"default": "change-this-to-a-secure-random-token"}' \
    JAUNT_BUCKET="/app/.jaunt/bucket" \
    JAUNT_S3_REGION=auto \
    JAUNT_S3_ENDPOINT="" \
    JAUNT_S3_ACCESS_KEY="" \
    JAUNT_S3_SECRET_KEY="" \
    JAUNT_CORS_ORIGINS="http://localhost:3000" \
    JAUNT_WEB_DIR="off" \
    JAUNT_HOST_TOKENS='[]' \
    JAUNT_PORT=8787 \
    JAUNT_BIND=0.0.0.0 \
    JAUNT_API="http://localhost:8787"

# Force local kernel serving (avoids CORS origin restrictions on release mirror)
ENV KW_LOCAL=1
ENV KW_KERNEL=vendor/build/bundle/unkernel.wasm
ENV KW_DISTROS=vendor/build/distro

# Expose ports
EXPOSE 3000
EXPOSE 8787

# Start script that runs both services
# - Jaunt server on port 8787 (background, using system-installed @jauntsh/server)
# - Unkernel web front-end on port 3000 (foreground)
#   The web front-end is the main process; jaunt runs as a background service
COPY server/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

CMD ["/app/entrypoint.sh"]
