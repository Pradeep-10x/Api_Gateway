# Distributed Rate Limiter + API Gateway (Node/Express)

An API gateway built with **Node.js + Express + TypeScript**. It sits in front of
upstream services and, for every request, **authenticates** (JWT for humans, API keys for
machines), **rate-limits** each consumer using atomic Redis Lua scripts (token bucket + sliding
window), **proxies** the request upstream, **logs** it asynchronously, and feeds an **analytics
dashboard** and an **abuse-detection** engine.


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
([`src/modules/ratelimit/lua/`](src/modules/ratelimit/lua/)) — byte-for-byte, so each limit check is a single round-trip and the read-modify-write can't race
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

## Notes

- **Admin UI**: Prisma Studio for CRUD on services, routes, policies and
  rules. The read-only dashboards (overview, live logs, active blocks) are ported to EJS.
- **Sessions**: the dashboard uses an in-memory session store by default — fine for a single
  process/dev. For multi-instance production, back `express-session` with Redis.
- **OpenAPI/Swagger**: the drf-spectacular schema endpoints were not ported; see the API table above.
- **Passwords** are hashed with bcrypt (not Django's PBKDF2), so re-seed users rather than importing
  the old password hashes.

## Integration tests

Use Node 22, an empty disposable PostgreSQL database and two dedicated Redis 7 databases.
Export `DATABASE_URL`, `REDIS_URL` and `QUEUE_REDIS_URL` in the shell before running these
commands. Tests start a gateway, an HTTP upstream and a BullMQ consumer. They write analytics,
consume queued jobs and clear the loopback login quota. Keep them isolated from real traffic.

```bash
npm ci
npm run prisma:migrate
npm run build
NODE_ENV=test npm test
```

## Deployment behavior

- Use `/healthz` for process liveness. `/readyz` checks the route table and both Redis connections
  with a two-second deadline. Monitor the worker separately for queue backlog and failed jobs.
- Set `POSTGRES_WAIT_SECONDS` to bound the entrypoint's TCP wait (default 60 seconds).
  With `RUN_MIGRATIONS=1`, migration failure stops startup.
- In production set distinct random `SECRET_KEY` and `SESSION_SECRET` values of at least
  32 characters. Serve the dashboard over HTTPS. Use the demo seed only in development.
- Direct clients use their socket IP. Set `TRUST_PROXY` to the trusted reverse proxy addresses
  or CIDRs behind your ingress. The gateway rebuilds forwarding and consumer identity headers.
  It strips Authorization, X-API-Key and cookies before contacting upstreams.
- API and staff sign-ins share 20 attempts per IP per rolling minute. A 429 includes
  `Retry-After`. Failed password checks feed the credential-stuffing sweep.
- Save the new refresh token after each exchange. Redis tracks consumed token IDs until expiry.
  Losing these keys permits previously consumed tokens to be reused until they expire.
- Proxy bodies are buffered up to 25 MiB in each direction. Compressed uploads return 415.
  Encoded separators and dot segments return 400. Upstream responses exceeding the limit return 502.
