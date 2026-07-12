import type { User, ApiKey } from "@prisma/client";

declare global {
  namespace Express {
    interface Request {
      /** The authenticated consumer (via API key or JWT), or null. */
      authUser?: User | null;
      /** Alias mirroring Django's ``request.consumer``. */
      consumer?: User | null;
      /** The API key used to authenticate, if any. */
      apiKey?: ApiKey | null;
      /** How the request authenticated. */
      authVia?: "api_key" | "jwt" | null;
      /** Raw request body bytes (populated for the proxy path). */
      rawBody?: Buffer;
    }
  }
}

declare module "express-session" {
  interface SessionData {
    userId?: number;
    isStaff?: boolean;
    email?: string;
  }
}

export {};
