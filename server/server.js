// Minimal Jaunt Server
// ===================
// Based on the jaunt self-hosting documentation
// 
// This server provides:
// - Machine metadata management (PostgreSQL/SQLite)
// - Checkpoint storage (S3-compatible bucket)
// - API for checkpoint/restore operations
//
// Environment variables (from .env):
// - JAUNT_SQLITE_PATH: Path to SQLite database
// - JAUNT_OWNER_TOKENS: JSON mapping of owner names to API tokens
// - JAUNT_BUCKET: S3 bucket for checkpoint storage
// - JAUNT_S3_REGION: S3 region (use "auto" for R2)
// - JAUNT_S3_ENDPOINT: Custom S3 endpoint
// - JAUNT_S3_ACCESS_KEY: S3 access key
// - JAUNT_S3_SECRET_KEY: S3 secret key
// - JAUNT_CORS_ORIGINS: Comma-separated CORS origins
// - JAUNT_WEB_DIR: Browser assets directory (set to "off" for API-only)
// - JAUNT_HOST_TOKENS: JSON list of host tokens
// - JAUNT_PORT: Server port (default: 8787)

// Start the server with: node server/server.js

import { createServer } from "@jauntsh/server";
// The actual server implementation is provided by the @jauntsh/server package
// which is not available on npm registry directly.

// For now, this is a placeholder. The actual server would be started with:
// pnpm --filter @jauntsh/server start
// after setting up the environment variables.