FROM node:24-alpine AS builder

WORKDIR /app

# Install pnpm
RUN npm install -g pnpm@10

# Copy package files (from web/ subdirectory)
COPY web/package.json web/pnpm-lock.yaml ./

# Install dependencies
RUN pnpm install --frozen-lockfile

# Copy source code from web/
COPY web/. .

# Build the app
RUN pnpm build

# Production stage
FROM node:24-alpine

WORKDIR /app

# Copy built output from builder
COPY --from=builder /app/.output ./.output
COPY --from=builder /app/public ./public
COPY --from=builder /app/.vercel/output ./.vercel/output 2>/dev/null || true
COPY --from=builder /app/node_modules ./node_modules

# Copy jaunt server files from server/ subdirectory
COPY server/package.json server/dist/ ./server/

# Create jaunt data directory
RUN mkdir -p .jaunt .jaunt/bucket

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
    JAUNT_API="http://localhost:8787"

# Expose both ports
EXPOSE 3000
EXPOSE 8787

# Start script that runs both services
# - Jaunt server on port 8787 (background, using system-installed @jauntsh/server)
# - Unkernel web front-end on port 3000 (foreground)
#   The web front-end is the main process; jaunt runs as a background service
COPY server/entrypoint.sh /app/entrypoint.sh
RUN chmod +x /app/entrypoint.sh

CMD ["/app/entrypoint.sh"]