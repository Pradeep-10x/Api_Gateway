const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const { randomUUID } = require("node:crypto");
const bcrypt = require("bcryptjs");

assert.equal(process.env.NODE_ENV, "test", "Use isolated, migrated test databases");
for (const name of ["DATABASE_URL", "REDIS_URL", "QUEUE_REDIS_URL"]) assert.ok(process.env[name], name);

const { createApp } = require("../dist/app");
const { prisma } = require("../dist/config/prisma");
const { redis } = require("../dist/config/redis");
const { check } = require("../dist/modules/ratelimit/limiter");
const { block, unblock } = require("../dist/modules/abuse/blocklist");
const { queueConnection, requestLogQueue, maintenanceQueue } = require("../dist/queues");
const { Worker } = require("bullmq");
const { writeRequestLog, rollupRequestStats } = require("../dist/modules/analytics/tasks");


const id = randomUUID();
const prefix = "/" + id;
const email = id + "@example.org";
const password = randomUUID();
const upstream = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify({ headers: req.headers, url: req.url, body: Buffer.concat(chunks).toString("hex") }));
});
const gateway = http.createServer(createApp());
let base, user, service, route, jwt, worker;

async function listen(server) {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
}

function post(path, data, headers = {}) {
  return fetch(base + path, {
    method: "POST", headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(data), redirect: "manual",
  });
}

before(async () => {
  const baseUrl = await listen(upstream);
  base = await listen(gateway);
  user = await prisma.user.create({ data: { email, password: await bcrypt.hash(password, 4), isStaff: true } });
  service = await prisma.service.create({ data: { name: id, slug: id, baseUrl } });
  route = await prisma.route.create({ data: { serviceId: service.id, pathPrefix: prefix, methods: ["GET", "POST"] } });
  await prisma.route.create({ data: { serviceId: service.id, pathPrefix: prefix + "/open", authRequired: false } });
  await prisma.rateLimitPolicy.create({ data: {
    name: id, scope: "consumer", limit: 2, windowSeconds: 120, routeId: route.id,
  } });
  worker = new Worker(requestLogQueue.name, job => writeRequestLog(job.data), { connection: queueConnection });
  const login = await post("/api/auth/token/", { email, password });
  assert.equal(login.status, 200);
  jwt = await login.json();
});

after(async () => {
  await redis.del("login:127.0.0.1");
  gateway.close();
  upstream.close();
  await worker?.close();
  await Promise.all([requestLogQueue.close(), maintenanceQueue.close()]);
  if (service) await prisma.service.delete({ where: { id: service.id } });
  if (user) await prisma.user.delete({ where: { id: user.id } });
  await prisma.$disconnect();
  queueConnection.disconnect();
  redis.disconnect();
});

test("refresh can be used once under contention", async () => {
  const refresh = () => post("/api/auth/token/refresh/", { refresh: jwt.refresh });
  const responses = await Promise.all([refresh(), refresh()]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 401]);
  const used = await post("/api/auth/token/verify/", { token: jwt.refresh });
  assert.equal(used.status, 401);
});

test("invalid input returns a client error", async () => {
  assert.equal((await post("/api/auth/token/", { email: [], password })).status, 400);
  assert.equal((await fetch(base + "/api/auth/token/", {
    method: "POST", headers: { "content-type": "application/json" }, body: "{",
  })).status, 400);
});

test("longest prefix, anonymous identity and method restrictions", async () => {
  assert.equal((await fetch(base + "/gw" + prefix)).status, 401);
  assert.equal((await fetch(base + "/gw" + prefix, { method: "DELETE" })).status, 405);
  assert.equal((await fetch(base + "/gw" + prefix + "x")).status, 404);
  const r = await fetch(base + "/gw" + prefix + "/open/test", {
    headers: { "x-gateway-consumer": "fake", "x-forwarded-for": "192.0.2.1" },
  });
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(data.url, "/test");
  assert.equal(data.headers["x-gateway-consumer"], undefined);
  assert.equal(data.headers["x-forwarded-for"], "127.0.0.1");
});

test("atomic key rotation, block enforcement, raw proxy and shared quota", async () => {
  const auth = { authorization: "Bearer " + jwt.access };
  const key = await (await post("/api/keys/", { name: "integration" }, auth)).json();
  const rotate = () => post("/api/keys/" + key.id + "/rotate/", {}, auth);
  const responses = await Promise.all([rotate(), rotate()]);
  assert.deepEqual(responses.map(r => r.status).sort(), [201, 409]);
  const fresh = await responses.find(r => r.status === 201).json();
  const url = base + "/gw" + prefix;
  assert.equal((await fetch(url, { headers: { "x-api-key": key.key } })).status, 401);
  await block("consumer", user.id, { reason: "test", minutes: 1 });
  assert.equal((await fetch(url, { headers: auth })).status, 403);
  await unblock("consumer", user.id);
  const r = await fetch(url + "/a%3Fb?q=1&q=2", {
    method: "POST", headers: { "x-api-key": fresh.key, cookie: "connect.sid=private" },
    body: Buffer.from([0, 255, 1]),
  });
  assert.equal(r.status, 200);
  const data = await r.json();
  assert.equal(data.body, "00ff01");
  assert.equal(data.url, "/a%3Fb?q=1&q=2");
  assert.equal(data.headers.cookie, undefined);
  assert.equal(data.headers["x-api-key"], undefined);
  assert.equal(data.headers["x-gateway-consumer"], String(user.id));
  const second = await fetch(url, { headers: auth });
  assert.equal(second.status, 200);
  assert.equal((await second.json()).headers.authorization, undefined);
  const denied = await fetch(url, { headers: auth });
  assert.equal(denied.status, 429);
  assert.ok(Number(denied.headers.get("retry-after")) > 0);
});

test("both Lua algorithms admit exactly the configured concurrent budget", async () => {
  for (const algorithm of ["sliding_window", "token_bucket"]) {
    const key = id + algorithm;
    const results = await Promise.all(Array.from({ length: 20 }, () =>
      check({ key, algorithm, limit: 4, windowSeconds: 60 })));
    assert.equal(results.filter(r => r.allowed).length, 4);
    await redis.del(key);
  }
});

test("queued logs, hourly rollup and staff dashboard", async () => {
  const where = { routeId: route.id, rateLimited: true };
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 5000;
    async function poll() {
      if (await prisma.requestLog.count({ where })) return resolve();
      if (Date.now() > deadline) return reject(new Error("Missing rate limit log"));
      setTimeout(() => poll().catch(reject), 50);
    }
    poll().catch(reject);
  });
  await rollupRequestStats();
  assert.ok(await prisma.requestStat.count({ where: { routeId: route.id, rateLimitedCount: 1 } }));
  const login = await fetch(base + "/dashboard/login", {
    method: "POST", redirect: "manual", body: new URLSearchParams({ email, password, next: "https://example.org" }),
  });
  assert.equal(login.headers.get("location"), "/dashboard/");
  const cookie = login.headers.get("set-cookie").split(";")[0];
  for (const page of ["", "logs/", "abuse/"]) {
    const response = await fetch(base + "/dashboard/" + page, { headers: { cookie } });
    assert.equal(response.status, 200, page);
  }
});

test("readiness, failed login records and shared login budget", async () => {
  assert.equal((await fetch(base + "/healthz")).status, 200);
  assert.equal((await fetch(base + "/readyz")).status, 200);
  const bad = () => post("/api/auth/token/", { email, password: "wrong" });
  assert.equal((await bad()).status, 401);
  const deadline = Date.now() + 5000;
  const where = { statusCode: 401, path: "/api/auth/token/" };
  while (!await prisma.requestLog.count({ where })) {
    assert.ok(Date.now() < deadline, "Missing failed login log");
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  const attempts = await Promise.all(Array.from({ length: 20 }, bad));
  assert.ok(attempts.some(r => r.status === 429 && Number(r.headers.get("retry-after")) > 0));
  const denied = await fetch(base + "/dashboard/login", {
    method: "POST", redirect: "manual", body: new URLSearchParams({ email, password }),
  });
  assert.equal(denied.status, 429);
});

test("upstream outage returns 502 and liveness stays healthy", async () => {
  await new Promise(resolve => upstream.close(resolve));
  const result = await fetch(base + "/gw" + prefix + "/open/unavailable");
  assert.equal(result.status, 502);
  assert.equal((await fetch(base + "/healthz")).status, 200);
});
