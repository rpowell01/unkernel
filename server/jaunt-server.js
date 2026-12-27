// Jaunt Server for unkernel Integration
// =====================================
// This module starts the jaunt server alongside the unkernel web front-end.
// 
// Environment variables (from .env or Coolify):
// - JAUNT_SQLITE_PATH: Path to SQLite database (default: ./ .jaunt/jaunt.sqlite)
// - JAUNT_OWNER_TOKENS: JSON mapping of owner names to API tokens
// - JAUNT_BUCKET: S3 bucket for checkpoint storage
// - JAUNT_S3_REGION: S3 region (use "auto" for R2)
// - JAUNT_S3_ENDPOINT: Custom S3 endpoint
// - JAUNT_S3_ACCESS_KEY: S3 access key
// - JAUNT_S3_SECRET_KEY: S3 secret key
// - JAUNT_CORS_ORIGINS: Comma-separated CORS origins
// - JAUNT_WEB_DIR: Set to "off" for API-only mode
// - JAUNT_HOST_TOKENS: JSON list of host tokens
// - JAUNT_PORT: Jaunt server port (default: 8787)
// - JAUNT_API: Jaunt API URL (optional, for CLI)
// - JAUNT_TOKEN: Jaunt owner token (optional, for CLI)
//
// The server will start on the port specified by JAUNT_PORT (default 8787)
// The unkernel web front-end runs on port 3000 (from .output/server/index.mjs)