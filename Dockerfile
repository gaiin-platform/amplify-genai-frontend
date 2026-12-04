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
    ARG NEXT_PUBLIC_SUPPORT_EMAIL
    ARG NEXT_PUBLIC_RESOURCES_URL
    ARG NEXT_PUBLIC_DATA_POLICY_URL
    
    # Set as environment variables for Next.js build
    ENV NEXT_PUBLIC_CUSTOM_LOGO=${NEXT_PUBLIC_CUSTOM_LOGO}
    ENV NEXT_PUBLIC_DEFAULT_THEME=${NEXT_PUBLIC_DEFAULT_THEME}
    ENV NEXT_PUBLIC_BRAND_NAME=${NEXT_PUBLIC_BRAND_NAME}
    ENV NEXT_PUBLIC_ORGANIZATION_NAME=${NEXT_PUBLIC_ORGANIZATION_NAME}
    ENV NEXT_PUBLIC_SUPPORT_EMAIL=${NEXT_PUBLIC_SUPPORT_EMAIL}
    ENV NEXT_PUBLIC_RESOURCES_URL=${NEXT_PUBLIC_RESOURCES_URL}
    ENV NEXT_PUBLIC_DATA_POLICY_URL=${NEXT_PUBLIC_DATA_POLICY_URL}
    
    COPY --chown=appuser:appgroup . .
    RUN npm run build
    
# ---- Production ----
FROM --platform=linux/amd64 alpine:3.24 AS production

# Use the same musl-based Node binary as the build stage and install its runtime libraries.
RUN apk upgrade --no-cache && \
    apk add --no-cache ca-certificates libstdc++ \
        'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0' && \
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
