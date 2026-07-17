import { prisma } from "../../config/prisma";
import type { RequestLogPayload } from "../../queues";

export function percentile(values: number[], pct: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const k = Math.ceil((pct / 100) * sorted.length) - 1;
  return Math.trunc(sorted[Math.max(0, Math.min(k, sorted.length - 1))]);
}

/** Persist one request log. Runs on the worker so the hot path only enqueues. */
export async function writeRequestLog(payload: RequestLogPayload): Promise<void> {
  await prisma.requestLog.create({
    data: {
      consumerId: payload.consumerId ?? null,
      apiKeyId: payload.apiKeyId ?? null,
      routeId: payload.routeId ?? null,
      method: payload.method ?? "",
      path: (payload.path ?? "").slice(0, 500),
      statusCode: payload.statusCode ?? 0,
      latencyMs: payload.latencyMs ?? 0,
      ip: payload.ip || null,
      userAgent: (payload.userAgent ?? "").slice(0, 300),
      responseBytes: payload.responseBytes ?? 0,
      rateLimited: payload.rateLimited ?? false,
      createdAt: payload.createdAt ? new Date(payload.createdAt) : new Date(),
    },
  });
}

interface GroupRow {
  bucket: Date;
  route_id: number | null;
  total: bigint;
  error_count: bigint;
  rate_limited_count: bigint;
  avg_latency: number | null;
}

/**
 * Recompute hourly RequestStat rows for the last `hours` hours (idempotent
 * upsert). Scheduled as a repeatable job.
 */
export async function rollupRequestStats(hours = 2): Promise<number> {
  const since = new Date(Date.now() - hours * 3600_000);

  const groups = await prisma.$queryRaw<GroupRow[]>`
    SELECT date_trunc('hour', created_at) AS bucket,
           route_id,
           count(*) AS total,
           count(*) FILTER (WHERE status_code >= 400) AS error_count,
           count(*) FILTER (WHERE rate_limited) AS rate_limited_count,
           avg(latency_ms) AS avg_latency
    FROM analytics_requestlog
    WHERE created_at >= ${since}
    GROUP BY 1, 2
  `;

  let written = 0;
  for (const row of groups) {
    const bucketEnd = new Date(row.bucket.getTime() + 3600_000);
    const latencyRows = await prisma.requestLog.findMany({
      where: { createdAt: { gte: row.bucket, lt: bucketEnd }, routeId: row.route_id },
      select: { latencyMs: true },
    });
    const p95 = percentile(latencyRows.map((r) => r.latencyMs), 95);

    const existing = await prisma.requestStat.findFirst({
      where: { bucket: row.bucket, routeId: row.route_id },
    });
    const data = {
      total: Number(row.total),
      errorCount: Number(row.error_count),
      rateLimitedCount: Number(row.rate_limited_count),
      avgLatencyMs: row.avg_latency ?? 0,
      p95LatencyMs: p95,
    };
    if (existing) {
      await prisma.requestStat.update({ where: { id: existing.id }, data });
    } else {
      await prisma.requestStat.create({ data: { bucket: row.bucket, routeId: row.route_id, ...data } });
    }
    written += 1;
  }
  return written;
}
