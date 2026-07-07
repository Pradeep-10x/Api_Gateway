# Distributed Rate Limiter + API Gateway (Node/Express)

A production-grade API gateway built with **Node.js + Express + TypeScript**. It sits in front of
upstream services and, for every request, **authenticates** (JWT for humans, API keys for
machines), **rate-limits** each consumer using atomic Redis Lua scripts (token bucket + sliding
window), **proxies** the request upstream, **logs** it asynchronously, and feeds an **analytics
dashboard** and an **abuse-detection** engine.

> This is a Node/Express port of an original Django implementation.

## Architecture

```
                  ┌────────────────────────────────────────────────┐
   client ─────▶  │  Express Gateway (TypeScript)                   │
  (API key / JWT) │                                                 │
                  │  auth ─▶ blocklist ─▶ rate limit ─▶ proxy ──────┼──▶ upstream service
                  │                          │            │         │      (httpbin, etc.)
                  │                          ▼            ▼         │
                  │                    Redis (Lua)   BullMQ enqueue │
                  └───────────────────────────┬─────────────┬──────┘
                                               │             │
                                          Redis           BullMQ worker ─▶ Postgres (Prisma)
                                     (counters/cache)      + repeatable jobs
                                                             (rollups, abuse sweeps)
                                                                  │
                                                                  ▼
                                                     HTMX + Chart.js dashboard (EJS)
```

**Stack:** Node 22 · Express 4 · TypeScript · Prisma + PostgreSQL 16 · Redis 7 · BullMQ · JWT
(jsonwebtoken) · bcryptjs · ioredis · EJS + HTMX + Chart.js · Docker Compose.

### Django → Node mapping

| Django (original)                       | Node port                                             |
|-----------------------------------------|-------------------------------------------------------|
| DRF views / viewsets                    | Express routers (`src/modules/*/**.routes.ts`)        |
| Django ORM + migrations                 | Prisma (`prisma/schema.prisma`, `prisma migrate`)     |
| SimpleJWT                               | `jsonwebtoken` (`src/modules/accounts/jwt.ts`)        |
| API-key auth backend                    | `optionalAuth` middleware + `apikey.service.ts`       |
| Redis Lua limiter                       | Same Lua, run via ioredis (`src/modules/ratelimit`)   |
| Celery task + Beat schedule             | BullMQ queue + repeatable jobs (`src/worker.ts`)      |
| Django templates (HTMX dashboard)       | EJS views (`src/views/dashboard/`)                    |
| Django admin                            | `npx prisma studio` (CRUD for services/routes/etc.)   |

## Quick start (Docker)

```bash
cp .env.example .env
docker compose up --build
# seed a demo: staff user, consumer, API key, service, routes, policies, rules
docker compose exec web npm run seed
```

`npm run seed` prints an API key. Try the gateway:

```bash
curl -H "X-API-Key: gwk_..." http://localhost:8000/gw/httpbin/get
# the 6th call within a minute returns HTTP 429 (per-consumer limit = 5/min)
```

- Dashboard: http://localhost:8000/dashboard/  (login `admin@example.com` / `admin12345`)
- Blocks: http://localhost:8000/dashboard/abuse/
- Data admin (Prisma Studio): `docker compose exec web npx prisma studio`
- Health: http://localhost:8000/healthz

## Local development (no Docker)

```bash
npm install
cp .env.example .env      # point DATABASE_URL/REDIS_URL at localhost
npx prisma migrate dev    # create the schema
npm run seed
npm run dev               # web server (tsx watch)
npm run dev:worker        # in another terminal: BullMQ worker + scheduled jobs
```

## HTTP API

| Method | Path                          | Auth        | Purpose                          |
|--------|-------------------------------|-------------|----------------------------------|
| POST   | `/api/auth/token/`            | none        | email+password → access/refresh  |
| POST   | `/api/auth/token/refresh/`    | none        | rotate refresh, mint access      |
| POST   | `/api/auth/token/verify/`     | none        | validate a token                 |
| GET    | `/api/auth/me/`               | JWT/API key | current consumer                 |
| GET    | `/api/keys/`                  | JWT/API key | list your API keys               |
| POST   | `/api/keys/`                  | JWT/API key | create a key (secret shown once) |
| DELETE | `/api/keys/:id/`              | JWT/API key | delete a key                     |
| POST   | `/api/keys/:id/revoke/`       | JWT/API key | revoke a key                     |
| POST   | `/api/keys/:id/rotate/`       | JWT/API key | revoke + reissue                 |
| *any*  | `/gw/<path>`                  | per-route   | reverse proxy to upstream        |

## Rate limiting (the interesting part)

Both algorithms run as **atomic Lua scripts inside Redis**
([`src/modules/ratelimit/lua/`](src/modules/ratelimit/lua/)) — byte-for-byte the same scripts as the
original Django app, so each limit check is a single round-trip and the read-modify-write can't race
across concurrent gateway workers.

**Token bucket** stores `{tokens, ts}` and refills lazily based on elapsed time — permitting short
bursts up to capacity while holding a steady long-run rate. **Sliding-window log** keeps a sorted set
of request timestamps for an *exact* rolling window with no fixed-window boundary bursts.

Policies (`RateLimitPolicy`) attach limits per **consumer / API key / IP / route**; responses carry
`X-RateLimit-Limit`, `X-RateLimit-Remaining`, and, on a `429`, `Retry-After`.

### Request lifecycle

```
auth (API key / JWT) → blocklist check (Redis) → rate limit (Redis Lua)
     → proxy upstream → async log (BullMQ) → dashboard + abuse sweep
```

Logging is enqueued to BullMQ so the proxy hot path never blocks on a DB write; the worker rolls raw
logs into hourly `RequestStat` rows for the dashboard (every 5m) and runs the abuse sweep (every 2m).

## Notes / caveats vs. the Django original

- **Admin UI**: Django admin is replaced by Prisma Studio for CRUD on services, routes, policies and
  rules. The read-only dashboards (overview, live logs, active blocks) are ported to EJS.
- **Sessions**: the dashboard uses an in-memory session store by default — fine for a single
  process/dev. For multi-instance production, back `express-session` with Redis.
- **OpenAPI/Swagger**: the drf-spectacular schema endpoints were not ported; see the API table above.
- **Passwords** are hashed with bcrypt (not Django's PBKDF2), so re-seed users rather than importing
  the old password hashes.
