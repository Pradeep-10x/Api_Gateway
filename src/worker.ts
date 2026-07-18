/**
 * Background worker: the Celery + Beat analog.
 *
 * - Consumes the `request-logs` queue to persist RequestLog rows off the hot path.
 * - Runs repeatable maintenance jobs: hourly-stats rollup (every 5m) and the
 *   abuse sweep (every 2m).
 */
import { Worker } from "bullmq";
import { makeQueueConnection } from "./config/redis";
import { logger } from "./config/logger";
import { prisma } from "./config/prisma";
import {
  REQUEST_LOG_QUEUE,
  MAINTENANCE_QUEUE,
  RequestLogPayload,
  maintenanceQueue,
} from "./queues";
import { writeRequestLog, rollupRequestStats } from "./modules/analytics/tasks";
import { sweepForAbuse } from "./modules/abuse/tasks";

async function registerSchedules() {
  // Repeatable jobs (Celery Beat). Re-adding with the same name/opts is a no-op.
  await maintenanceQueue.add(
    "rollup",
    {},
    { repeat: { every: 300_000 }, jobId: "rollup-request-stats", removeOnComplete: true, removeOnFail: 100 }
  );
  await maintenanceQueue.add(
    "sweep",
    {},
    { repeat: { every: 120_000 }, jobId: "abuse-sweep", removeOnComplete: true, removeOnFail: 100 }
  );
  logger.info("Repeatable maintenance jobs registered (rollup 5m, sweep 2m)");
}

function start() {
  const connection = makeQueueConnection();

  const logWorker = new Worker<RequestLogPayload>(
    REQUEST_LOG_QUEUE,
    async (job) => writeRequestLog(job.data),
    { connection, concurrency: 8 }
  );
  logWorker.on("failed", (job, err) => logger.error({ err, jobId: job?.id }, "request-log job failed"));

  const maintenanceWorker = new Worker(
    MAINTENANCE_QUEUE,
    async (job) => {
      if (job.name === "rollup") return rollupRequestStats(2);
      if (job.name === "sweep") return sweepForAbuse();
    },
    { connection: makeQueueConnection() }
  );
  maintenanceWorker.on("completed", (job, result) =>
    logger.info({ job: job.name, result }, "maintenance job done")
  );
  maintenanceWorker.on("failed", (job, err) =>
    logger.error({ err, job: job?.name }, "maintenance job failed")
  );

  const shutdown = async () => {
    await Promise.all([logWorker.close(), maintenanceWorker.close()]);
    await prisma.$disconnect();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown());
  process.on("SIGINT", () => void shutdown());

  logger.info("Worker started");
}

registerSchedules()
  .then(start)
  .catch((err) => {
    logger.error({ err }, "Worker failed to start");
    process.exit(1);
  });
