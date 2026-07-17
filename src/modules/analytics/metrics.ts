/** Aggregation helpers for the dashboard. */
import { prisma } from "../../config/prisma";
import { percentile } from "./tasks";

function windowStart(hours: number): Date {
  return new Date(Date.now() - hours * 3600_000);
}

export interface OverviewMetrics {
  total: number;
  errors: number;
  error_rate: number;
  rate_limited: number;
  avg_latency_ms: number;
  p95_latency_ms: number;
}

export async function overviewMetrics(hours = 24): Promise<OverviewMetrics> {
  const since = windowStart(hours);
  const where = { createdAt: { gte: since } };

  const [total, errors, rateLimited, avg, latencies] = await Promise.all([
    prisma.requestLog.count({ where }),
    prisma.requestLog.count({ where: { ...where, statusCode: { gte: 400 } } }),
    prisma.requestLog.count({ where: { ...where, rateLimited: true } }),
    prisma.requestLog.aggregate({ where, _avg: { latencyMs: true } }),
    prisma.requestLog.findMany({ where, select: { latencyMs: true } }),
  ]);

  return {
    total,
    errors,
    error_rate: total ? Math.round((errors / total) * 100 * 10) / 10 : 0,
    rate_limited: rateLimited,
    avg_latency_ms: Math.round((avg._avg.latencyMs ?? 0) * 10) / 10,
    p95_latency_ms: percentile(latencies.map((l) => l.latencyMs), 95),
  };
}

export interface HourPoint {
  hour: string;
  total: number;
  errors: number;
}

/** Requests + errors per hour from the RequestStat rollup, filling gaps. */
export async function hourlySeries(hours = 24): Promise<HourPoint[]> {
  const since = windowStart(hours);
  since.setMinutes(0, 0, 0);

  const stats = await prisma.requestStat.findMany({ where: { bucket: { gte: since } } });
  const perBucket = new Map<number, { total: number; errors: number }>();
  for (const stat of stats) {
    const k = stat.bucket.getTime();
    const agg = perBucket.get(k) ?? { total: 0, errors: 0 };
    agg.total += stat.total;
    agg.errors += stat.errorCount;
    perBucket.set(k, agg);
  }

  const series: HourPoint[] = [];
  const now = Date.now();
  for (let cursor = since.getTime(); cursor <= now; cursor += 3600_000) {
    const agg = perBucket.get(cursor) ?? { total: 0, errors: 0 };
    const d = new Date(cursor);
    const hour = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
    series.push({ hour, total: agg.total, errors: agg.errors });
  }
  return series;
}

interface ConsumerRow {
  email: string;
  total: bigint;
  errors: bigint;
}

export async function topConsumers(hours = 24, n = 10) {
  const since = windowStart(hours);
  const rows = await prisma.$queryRaw<ConsumerRow[]>`
    SELECT u.email AS email,
           count(*) AS total,
           count(*) FILTER (WHERE l.status_code >= 400) AS errors
    FROM analytics_requestlog l
    JOIN accounts_user u ON u.id = l.consumer_id
    WHERE l.created_at >= ${since} AND l.consumer_id IS NOT NULL
    GROUP BY u.email
    ORDER BY total DESC
    LIMIT ${n}
  `;
  return rows.map((r) => ({ email: r.email, total: Number(r.total), errors: Number(r.errors) }));
}

interface RouteRow {
  path_prefix: string;
  total: bigint;
  errors: bigint;
  avg_latency: number | null;
}

export async function topRoutes(hours = 24, n = 10) {
  const since = windowStart(hours);
  const rows = await prisma.$queryRaw<RouteRow[]>`
    SELECT r.path_prefix AS path_prefix,
           count(*) AS total,
           count(*) FILTER (WHERE l.status_code >= 400) AS errors,
           avg(l.latency_ms) AS avg_latency
    FROM analytics_requestlog l
    JOIN gateway_route r ON r.id = l.route_id
    WHERE l.created_at >= ${since} AND l.route_id IS NOT NULL
    GROUP BY r.path_prefix
    ORDER BY total DESC
    LIMIT ${n}
  `;
  return rows.map((r) => ({
    path_prefix: r.path_prefix,
    total: Number(r.total),
    errors: Number(r.errors),
    avg_latency: Math.round(r.avg_latency ?? 0),
  }));
}
