import { redis } from "./config/redis";
import { queueConnection, requestLogQueue, maintenanceQueue } from "./queues";
import { createApp } from "./app";
import { env } from "./config/env";
import { logger } from "./config/logger";
import { prisma } from "./config/prisma";

async function main() {
  const app = createApp();
  const server = app.listen(env.port, () => {
    logger.info(`API Gateway listening on http://0.0.0.0:${env.port}`);
  });

  const shutdown = async (signal: string) => {
    logger.info(`${signal} received, shutting down`);
    const deadline = setTimeout(() => process.exit(1), 30_000);
    deadline.unref();
    await new Promise<void>(resolve => server.close(() => resolve()));
    await Promise.all([requestLogQueue.close(), maintenanceQueue.close()]);
    queueConnection.disconnect();
    redis.disconnect();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  logger.error({ err }, "Fatal startup error");
  process.exit(1);
});
