#!/bin/sh
# Entrypoint script for combined unkernel + jaunt server
# ======================================================
# This script starts both the jaunt server and the unkernel web front-end.
# 
# The jaunt server runs on port JAUNT_PORT (default: 8787)
# The unkernel web front-end runs on port 3000
#
# For Coolify/NPM proxy:
# - unkernel.sslip.mywire.org -> port 3000 (web front-end)
# - jaunt API -> port 8787 (optional, for direct API access)

set -e

echo "=== Starting unkernel + jaunt server ==="
echo "JAUNT_PORT: $JAUNT_PORT"
echo "JAUNT_CORS_ORIGINS: $JAUNT_CORS_ORIGINS"

# Ensure jaunt data directory exists
mkdir -p .jaunt .jaunt/bucket

# Start jaunt server in the background using the system-installed package
# We assume @jauntsh/server is available via global install or pnpm
echo "Starting jaunt server on port $JAUNT_PORT..."

# Find the jaunt server - try global install first, then local
JAUNT_SERVER_PATH=""
if command -v jaunt >/dev/null 2>&1; then
  JAUNT_SERVER_PATH="jaunt"
elif [ -d "node_modules/.bin/jaunt" ]; then
  JAUNT_SERVER_PATH="node_modules/.bin/jaunt"
elif [ -f "/home/russ/code/jaunt/packages/server/dist/main.js" ]; then
  JAUNT_SERVER_PATH="/home/russ/code/jaunt/packages/server/dist/main.js"
fi

if [ -z "$JAUNT_SERVER_PATH" ]; then
  echo "WARNING: Jaunt server not found, trying pnpm install..."
  cd /app && pnpm --filter @jauntsh/server build >/dev/null 2>&1 || true
  JAUNT_SERVER_PATH="/app/node_modules/.bin/jaunt" || true
fi

if [ -n "$JAUNT_SERVER_PATH" ]; then
  echo "Starting jaunt server using: $JAUNT_SERVER_PATH"
  JAUNT_SQLITE_PATH="$JAUNT_SQLITE_PATH" \
  JAUNT_OWNER_TOKENS="$JAUNT_OWNER_TOKENS" \
  JAUNT_BUCKET="$JAUNT_BUCKET" \
  JAUNT_S3_REGION="$JAUNT_S3_REGION" \
  JAUNT_S3_ENDPOINT="$JAUNT_S3_ENDPOINT" \
  JAUNT_S3_ACCESS_KEY="$JAUNT_S3_ACCESS_KEY" \
  JAUNT_S3_SECRET_KEY="$JAUNT_S3_SECRET_KEY" \
  JAUNT_CORS_ORIGINS="$JAUNT_CORS_ORIGINS" \
  JAUNT_WEB_DIR="$JAUNT_WEB_DIR" \
  JAUNT_HOST_TOKENS="$JAUNT_HOST_TOKENS" \
  JAUNT_PORT="$JAUNT_PORT" \
  JAUNT_API="$JAUNT_API" \
  $JAUNT_SERVER_PATH &
  
  JAUNT_PID=$!
  echo "Jaunt server started with PID $JAUNT_PID"
  
  # Wait a moment for jaunt server to start
  sleep 2
  
  # Check if jaunt server started successfully
  if ! kill -0 $JAUNT_PID >/dev/null 2>&1; then
    echo "WARNING: Jaunt server may have failed to start, continuing anyway..."
  else
    echo "Jaunt server is running"
  fi
else
  echo "WARNING: Could not start jaunt server, continuing with web front-end only"
fi

# Start the unkernel web front-end (this is the main process)
echo "Starting unkernel web front-end on port 3000..."
echo "The web interface will be available at http://localhost:3000"

# Start the web server (this will block/foreground)
exec node .output/server/index.mjs