import type { Request, Response, RequestHandler } from "express";

// Express 4 only catches synchronous exceptions.
export function asyncHandler(handler: (req: Request, res: Response) => Promise<void>): RequestHandler {
  return (req, res, next) => {
    handler(req, res).catch(next);
  };
}
