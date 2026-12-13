import dotenv from "dotenv";

dotenv.config();

function req(name: string, fallback?: string): string {
  const value = process.env[name] ?? fallback;
  if (value === undefined) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

export const env = {
  nodeEnv: process.env.NODE_ENV ?? "development",
  isProd: process.env.NODE_ENV === "production",
  port: parseInt(process.env.PORT ?? "8000", 10),

  secretKey: req("SECRET_KEY", "dev-insecure-change-me"),
  sessionSecret: process.env.SESSION_SECRET ?? "dev-session-secret-change-me",

  databaseUrl: req("DATABASE_URL"),
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379/0",
  queueRedisUrl: process.env.QUEUE_REDIS_URL ?? "redis://localhost:6379/1",

  accessTokenTtlMin: parseInt(process.env.ACCESS_TOKEN_TTL_MIN ?? "30", 10),
  refreshTokenTtlDays: parseInt(process.env.REFRESH_TOKEN_TTL_DAYS ?? "7", 10),
};

if (env.isProd) {
  for (const secret of [env.secretKey, env.sessionSecret]) {
    if (env.secretKey === env.sessionSecret || secret.length < 32 || secret.startsWith("dev-")) {
      throw new Error("Set SECRET_KEY and SESSION_SECRET to independent secrets of at least 32 characters.");
    }
  }
}
