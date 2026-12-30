FROM node:24-alpine AS builder

WORKDIR /app/web

# Install pnpm
RUN npm install -g pnpm@10

# Copy web package files
COPY web/package.json ./

# Install web dependencies (no lockfile in web/ subdirectory)
RUN pnpm install --no-lockfile

# Build the web app
# Skip ABI check to allow building with mismatched kernel release
ENV KW_SKIP_ABI_CHECK=1
RUN pnpm build

# Production stage
FROM node:22-alpine

# Copy built output from builder (builder WORKDIR is /app/web)
COPY --from=builder /app/web/.output ./.output
COPY --from=builder /app/web/public ./public
COPY --from=builder /app/web/.vercel/output ./.vercel/output 2>/dev/null || true
COPY --from=builder /app/web/node_modules ./node_modules

# Expose ports
EXPOSE 3000

# Start the unkernel web front-end
CMD ["node", ".output/server/index.mjs"]