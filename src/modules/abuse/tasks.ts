import type { Prisma } from "@prisma/client";
import { prisma } from "../../config/prisma";
import { block, Subject, SubjectType } from "./blocklist";

export const RuleType = {
  CONSUMER_BURST: "consumer_burst",
  IP_BURST: "ip_burst",
  ERROR_SPIKE: "error_spike",
  CREDENTIAL_STUFFING: "credential_stuffing",
  RATE_LIMIT_ABUSE: "rate_limit_abuse",
} as const;

// rule_type -> (extra log filter, group-by field, block subject_type)
interface Spec {
  extra: Prisma.RequestLogWhereInput;
  groupField: "consumerId" | "ip";
  subjectType: SubjectType;
}

function ruleSpec(ruleType: string): Spec | null {
  switch (ruleType) {
    case RuleType.CONSUMER_BURST:
      return { extra: {}, groupField: "consumerId", subjectType: Subject.CONSUMER };
    case RuleType.IP_BURST:
      return { extra: {}, groupField: "ip", subjectType: Subject.IP };
    case RuleType.ERROR_SPIKE:
      return { extra: { statusCode: { gte: 400 } }, groupField: "consumerId", subjectType: Subject.CONSUMER };
    case RuleType.CREDENTIAL_STUFFING:
      return { extra: { statusCode: 401, path: { in: ["/api/auth/token", "/api/auth/token/", "/dashboard/login", "/dashboard/login/"] } }, groupField: "ip", subjectType: Subject.IP };
    case RuleType.RATE_LIMIT_ABUSE:
      return { extra: { rateLimited: true }, groupField: "consumerId", subjectType: Subject.CONSUMER };
    default:
      return null;
  }
}

/**
 * Evaluate every active rule against recent logs and block offenders.
 * Returns the number of blocks created/refreshed.
 */
export async function sweepForAbuse(): Promise<number> {
  const rules = await prisma.abuseRule.findMany({ where: { isActive: true } });
  let blocked = 0;

  for (const rule of rules) {
    const spec = ruleSpec(rule.ruleType);
    if (spec === null) continue;

    const since = new Date(Date.now() - rule.windowMinutes * 60_000);
    const where: Prisma.RequestLogWhereInput = {
      createdAt: { gte: since },
      ...spec.extra,
      [spec.groupField]: { not: null },
    };

    // Dynamic group-by column: bypass Prisma's literal-tuple typing.
    const delegate = prisma.requestLog as unknown as {
      groupBy(args: unknown): Promise<Array<Record<string, unknown> & { _count: { _all: number } }>>;
    };
    const groups = await delegate.groupBy({
      by: [spec.groupField],
      where,
      _count: { _all: true },
    });

    for (const row of groups) {
      const n = row._count._all;
      if (n <= rule.threshold) continue;
      const subjectValue = row[spec.groupField] as string | number;
      await block(spec.subjectType, subjectValue, {
        reason: `${rule.name}: ${n} in ${rule.windowMinutes}m (>${rule.threshold})`,
        minutes: rule.blockMinutes,
        ruleId: rule.id,
      });
      blocked += 1;
    }
  }
  return blocked;
}
