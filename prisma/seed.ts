/**
 * Seed a fully working demo: a staff user, a consumer + API key, an upstream
 * service with routes, rate-limit policies, and abuse rules.
 *
 *   npm run seed
 */
import bcrypt from "bcryptjs";
import { prisma } from "../src/config/prisma";
import { createKey } from "../src/modules/apikeys/apikey.service";

async function getOrCreatePolicy(name: string, data: Parameters<typeof prisma.rateLimitPolicy.create>[0]["data"]) {
  const existing = await prisma.rateLimitPolicy.findFirst({ where: { name } });
  if (!existing) await prisma.rateLimitPolicy.create({ data });
}

async function getOrCreateRule(name: string, data: Parameters<typeof prisma.abuseRule.create>[0]["data"]) {
  const existing = await prisma.abuseRule.findFirst({ where: { name } });
  if (!existing) await prisma.abuseRule.create({ data });
}

async function main() {
  const admin = await prisma.user.upsert({
    where: { email: "admin@example.com" },
    update: {},
    create: {
      email: "admin@example.com",
      password: await bcrypt.hash("admin12345", 10),
      isStaff: true,
      isSuperuser: true,
      organization: "Gateway Inc",
    },
  });

  const consumer = await prisma.user.upsert({
    where: { email: "consumer@example.com" },
    update: {},
    create: {
      email: "consumer@example.com",
      password: await bcrypt.hash("consumer12345", 10),
      organization: "Acme API Consumer",
    },
  });

  const service = await prisma.service.upsert({
    where: { slug: "httpbin" },
    update: {},
    create: { slug: "httpbin", name: "Httpbin", baseUrl: "https://httpbin.org" },
  });

  const secureRoute = await prisma.route.upsert({
    where: { pathPrefix: "/httpbin" },
    update: {},
    create: { pathPrefix: "/httpbin", serviceId: service.id, authRequired: true, stripPrefix: true },
  });
  await prisma.route.upsert({
    where: { pathPrefix: "/public" },
    update: {},
    create: { pathPrefix: "/public", serviceId: service.id, authRequired: false, stripPrefix: true },
  });

  await getOrCreatePolicy("Per-consumer 5/min", {
    name: "Per-consumer 5/min",
    scope: "consumer",
    algorithm: "token_bucket",
    limit: 5,
    windowSeconds: 60,
    burst: 5,
    routeId: secureRoute.id,
  });
  await getOrCreatePolicy("Per-IP 100/min", {
    name: "Per-IP 100/min",
    scope: "ip",
    algorithm: "sliding_window",
    limit: 100,
    windowSeconds: 60,
  });

  await getOrCreateRule("IP burst", {
    name: "IP burst",
    ruleType: "ip_burst",
    threshold: 200,
    windowMinutes: 5,
    blockMinutes: 15,
  });
  await getOrCreateRule("Credential stuffing", {
    name: "Credential stuffing",
    ruleType: "credential_stuffing",
    threshold: 10,
    windowMinutes: 5,
    blockMinutes: 30,
  });

  // Fresh API key each run so the demo always prints a usable secret.
  await prisma.apiKey.deleteMany({ where: { ownerId: consumer.id } });
  const { raw } = await createKey({ ownerId: consumer.id, name: "demo-key" });

  console.log("\nDemo data ready.\n");
  console.log("Dashboard login:  admin@example.com / admin12345");
  console.log(`Consumer:          ${consumer.email}`);
  console.log(`API key (save it!): ${raw}\n`);
  console.log("Try it:");
  console.log(`  curl -H "X-API-Key: ${raw}" http://localhost:8000/gw/httpbin/get`);
  console.log("  # 6th call within a minute -> HTTP 429");

  void admin;
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
