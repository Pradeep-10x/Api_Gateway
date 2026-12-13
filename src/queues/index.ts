import { Queue } from "bullmq";
import { makeQueueConnection } from "../config/redis";

// A dedicated connection for producers (the web process).
export const queueConnection = makeQueueConnection();

export interface RequestLogPayload {
  consumerId: number | null;
  apiKeyId: number | null;
  routeId: number | null;
  method: string;
  path: string;
  statusCode: number;
  latencyMs: number;
  ip: string | null;
  userAgent: string;
  responseBytes: number;
  rateLimited: boolean;
  createdAt: string; // ISO
}

export const REQUEST_LOG_QUEUE = "request-logs";
export const MAINTENANCE_QUEUE = "maintenance";

export const requestLogQueue = new Queue<RequestLogPayload>(REQUEST_LOG_QUEUE, { connection: queueConnection });

// Periodic jobs (the Celery Beat analog) are enqueued as repeatable jobs.
export const maintenanceQueue = new Queue(MAINTENANCE_QUEUE, { connection: queueConnection });
