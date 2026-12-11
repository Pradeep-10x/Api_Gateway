import { prisma } from "../config/prisma";
import type { Request, Response, NextFunction } from "express";

/**
 * Session-based staff gate for the dashboard (the analog of Django's
 * StaffRequiredMixin + admin login). Redirects browsers to the login page.
 */
export async function requireStaff(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.session?.userId && req.session.isStaff) {
      const user = await prisma.user.findUnique({
        where: { id: req.session.userId },
        select: { isStaff: true, isActive: true },
      });
      if (user?.isActive && user.isStaff) {
        next();
        return;
      }
      req.session.destroy(() => res.redirect("/dashboard/login"));
      return;
    }
    res.redirect("/dashboard/login?next=" + encodeURIComponent(req.originalUrl));
  } catch (error) {
    next(error);
  }
}
