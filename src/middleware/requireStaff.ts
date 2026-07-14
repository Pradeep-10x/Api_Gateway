import type { Request, Response, NextFunction } from "express";

/**
 * Session-based staff gate for the dashboard (the analog of Django's
 * StaffRequiredMixin + admin login). Redirects browsers to the login page.
 */
export function requireStaff(req: Request, res: Response, next: NextFunction): void {
  if (req.session?.userId && req.session.isStaff) {
    next();
    return;
  }
  const next_ = encodeURIComponent(req.originalUrl);
  res.redirect(`/dashboard/login?next=${next_}`);
}
