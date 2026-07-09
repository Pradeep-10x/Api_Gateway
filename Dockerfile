FROM node:22-slim

ENV NODE_ENV=production

WORKDIR /app

# OpenSSL is required by Prisma's query engine; curl for healthchecks.
RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl curl \
    && rm -rf /var/lib/apt/lists/*

# Install deps (dev deps included — needed to compile TypeScript).
COPY package.json package-lock.json* ./
RUN npm install

COPY . .

RUN npx prisma generate && npm run build

EXPOSE 8000

# Default command; overridden per-service in docker-compose.
CMD ["node", "dist/server.js"]
