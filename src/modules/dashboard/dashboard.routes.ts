import { loginGuard } from "../../middleware/loginGuard";
import { asyncHandler } from "../../middleware/asyncHandler";
import { Router, urlencoded } from "express";
import bcrypt from "bcryptjs";
import { prisma } from "../../config/prisma";
import { requireStaff } from "../../middleware/requireStaff";
import * as metrics from "../analytics/metrics";
import { unblock } from "../abuse/blocklist";

export const dashboardRouter = Router();
const form = urlencoded({ extended: false });

// --- Auth (session-based staff login, the /admin/login analog) -------------
dashboardRouter.get("/login", (req, res) => {
  res.render("dashboard/login", { next: (req.query.next as string) || "/dashboard/", error: null });
});

dashboardRouter.post("/login", loginGuard, form, asyncHandler(async (req, res) => {
  const { email, password } = req.body ?? {};
  const target = req.body?.next;
  const next = typeof target === "string" && /^\/dashboard\//.test(target) ? target : "/dashboard/";
  if (typeof email !== "string" || typeof password !== "string") {
    res.status(400).render("dashboard/login", { next, error: "Email and password required." });
    return;
  }
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user || !user.isStaff || !user.isActive || !(await bcrypt.compare(password ?? "", user.password))) {
    res.status(401).render("dashboard/login", { next, error: "Invalid staff credentials." });
    return;
  }
  await new Promise<void>((resolve, reject) => {
    req.session.regenerate(err => err ? reject(err) : resolve());
  });
  req.session.userId = user.id;
  req.session.isStaff = user.isStaff;
  req.session.email = user.email;
  res.redirect(next);
}));

dashboardRouter.get("/logout", (req, res) => {
  req.session.destroy(() => res.redirect("/dashboard/login"));
});

// --- Overview --------------------------------------------------------------
dashboardRouter.get("/", requireStaff, asyncHandler(async (req, res) => {
  const hours = Math.min(720, Math.max(1, parseInt(String(req.query.hours), 10) || 24));
  const [m, series, consumers, routes] = await Promise.all([
    metrics.overviewMetrics(hours),
    metrics.hourlySeries(hours),
    metrics.topConsumers(hours),
    metrics.topRoutes(hours),
  ]);
  res.render("dashboard/overview", {
    hours,
    metrics: m,
    top_consumers: consumers,
    top_routes: routes,
    chart_labels: JSON.stringify(series.map((p) => p.hour)),
    chart_totals: JSON.stringify(series.map((p) => p.total)),
    chart_errors: JSON.stringify(series.map((p) => p.errors)),
  });
}));

// HTMX-polled partial: the most recent request logs.
dashboardRouter.get("/logs/", requireStaff, asyncHandler(async (_req, res) => {
  const logs = await prisma.requestLog.findMany({
    orderBy: { createdAt: "desc" },
    take: 50,
    include: { consumer: true, route: true },
  });
  res.render("dashboard/_logs_table", { logs });
}));

// --- Abuse / blocks --------------------------------------------------------
dashboardRouter.get("/abuse/", requireStaff, asyncHandler(async (_req, res) => {
  const blocks = await activeBlocks();
  res.render("dashboard/abuse", { blocks });
}));

dashboardRouter.post("/abuse/:id/unblock/", requireStaff, form, asyncHandler(async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const entry = await prisma.blockEntry.findUnique({ where: { id } });
  if (entry) await unblock(entry.subjectType, entry.subjectValue);
  const blocks = await activeBlocks();
  res.render("dashboard/_blocks_table", { blocks });
}));

function activeBlocks() {
  return prisma.blockEntry.findMany({
    where: { isActive: true, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
    orderBy: { createdAt: "desc" },
    include: { rule: true },
  });
}
