FROM node:26-bookworm

# Set the working directory
WORKDIR /app/hennos

# Install some apt deps
RUN apt update
RUN apt install -y build-essential python3 python3-pip libnss3 libnspr4 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2

# Copy package.json and package-lock.json
COPY package.json package.json
COPY package-lock.json package-lock.json
COPY .npmrc .npmrc
COPY tsconfig.json tsconfig.json
COPY eslint.config.mjs eslint.config.mjs
COPY prisma/schema.prisma prisma/schema.prisma
COPY prisma/migrations prisma/migrations

# Install dependencies
RUN npm ci

# Copy the rest of the application code
COPY src src

# Run the typescript build
RUN npm run build

# /healthz is served by the API client (HENNOS_API_ENABLED). HENNOS_API_PORT is normally set in the mounted .env, which
# this shell cannot see, so the port defaults to the one docker-compose.yml publishes.
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:${HENNOS_API_PORT:-16006}/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

# Start the application
CMD [ "npm", "start" ]
