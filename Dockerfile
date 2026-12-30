FROM node:24-alpine AS builder

WORKDIR /app

# Install pnpm and curl (Alpine doesn't include curl by default)
RUN npm install -g pnpm@12.14.0 && \
    apk add --no-cache curl

# Accept snapshot build-time env vars (Coolify passes these as build args)
ARG VITE_SNAPSHOT_API
ARG VITE_SNAPSHOT_TOKEN

# Copy workspace files and source code (web subpackage)
COPY . ./

# Install dependencies (root + web subpackage)
RUN pnpm install --frozen-lockfile

# Download kernel release assets for local serving (avoids CORS origin restrictions
# on the release mirror which blocks non-unkernel.dev origins)
RUN mkdir -p web/vendor/build/bundle web/vendor/build/distro web/vendor/build/gl-wasm web/vendor/build/vk && \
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
        "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/debian.erofs" && \
    curl -fsSL -o web/vendor/build/gl-wasm/virgl.mjs \
        "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/virgl.mjs" && \
    curl -fsSL -o web/vendor/build/gl-wasm/virgl.wasm \
        "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/virgl.wasm" && \
    curl -fsSL -o web/vendor/build/vk/kwvk-naga.wasm \
        "https://github.com/pithings/unkernel/releases/download/v0.3.0-261211-8c60aa6/kwvk-naga.wasm"

# Build the web app using local kernel (KW_LOCAL=1 avoids the CORS-blocked mirror)
ENV KW_SKIP_ABI_CHECK=1
ENV KW_LOCAL=1
ENV KW_KERNEL=vendor/build/bundle/unkernel.wasm
ENV KW_DISTROS=vendor/build/distro
ENV KW_GL=vendor/build/gl-wasm
ENV KW_VK=vendor/build/vk
# Pass snapshot env vars to Vite build (define plugin reads process.env)
ENV VITE_SNAPSHOT_API=${VITE_SNAPSHOT_API}
ENV VITE_SNAPSHOT_TOKEN=${VITE_SNAPSHOT_TOKEN}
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
COPY --from=builder /app/web/vendor/build/gl-wasm ./vendor/build/gl-wasm
COPY --from=builder /app/web/vendor/build/vk ./vendor/build/vk


# Force local kernel serving (avoids CORS origin restrictions on release mirror)
ENV KW_LOCAL=1
ENV KW_KERNEL=vendor/build/bundle/unkernel.wasm
ENV KW_DISTROS=vendor/build/distro

# Expose ports
EXPOSE 3000

# Start the unkernel web front-end
CMD ["node", ".output/server/index.mjs"]
