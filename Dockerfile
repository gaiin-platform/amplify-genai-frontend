# ---- Base Node ----
    FROM --platform=linux/amd64 node:22-alpine3.24 AS base
    WORKDIR /app
    COPY package*.json ./
    
    # Update and upgrade packages to ensure patching
    RUN apk update && apk upgrade && \
        addgroup -S appgroup && adduser -S appuser -G appgroup && \
        chown -R appuser:appgroup /app && \
        mkdir -p /home/appuser/.npm && \
        chown -R appuser:appgroup /home/appuser

    # ---- Dependencies ----
    FROM base AS dependencies

    # Install dependencies as root to avoid permission issues
    RUN npm ci --prefer-offline --no-audit

    # Fix ownership after install
    RUN chown -R appuser:appgroup /app/node_modules
    
    # ---- Build ----
    FROM dependencies AS build
    
    # Accept white label build arguments
    ARG NEXT_PUBLIC_CUSTOM_LOGO
    ARG NEXT_PUBLIC_DEFAULT_THEME
    ARG NEXT_PUBLIC_BRAND_NAME
    ARG NEXT_PUBLIC_ORGANIZATION_NAME
    
    # Set as environment variables for Next.js build
    ENV NEXT_PUBLIC_CUSTOM_LOGO=${NEXT_PUBLIC_CUSTOM_LOGO}
    ENV NEXT_PUBLIC_DEFAULT_THEME=${NEXT_PUBLIC_DEFAULT_THEME}
    ENV NEXT_PUBLIC_BRAND_NAME=${NEXT_PUBLIC_BRAND_NAME}
    ENV NEXT_PUBLIC_ORGANIZATION_NAME=${NEXT_PUBLIC_ORGANIZATION_NAME}
    
    COPY --chown=appuser:appgroup . .
    RUN npm run build
    
# ---- Production ----
FROM --platform=linux/amd64 alpine:3.24 AS production

# Use the same musl-based Node binary as the build stage and install its runtime libraries.
# The version floors force a rebuild of this layer when the GHA build cache holds an older one:
# `apk upgrade` alone is replayed from cache, which kept busybox at 1.37.0-r32 (CVE-2026-38754).
RUN apk upgrade --no-cache && \
    apk add --no-cache ca-certificates libstdc++ \
        'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0' \
        'busybox>=1.37.0-r35' 'busybox-binsh>=1.37.0-r35' 'ssl_client>=1.37.0-r35' && \
    addgroup -S appgroup && adduser -S -G appgroup appuser
COPY --from=base /usr/local/bin/node /usr/local/bin/node

WORKDIR /app

# The standalone server includes the dependencies traced by Next.js.
COPY --chown=appuser:appgroup --from=build /app/.next/standalone ./
COPY --chown=appuser:appgroup --from=build /app/.next/static ./.next/static
COPY --chown=appuser:appgroup --from=build /app/public ./public

ENV NODE_ENV=production HOSTNAME=0.0.0.0 PORT=3000
USER appuser
VOLUME /tmp
EXPOSE 3000
CMD ["node", "server.js"]
