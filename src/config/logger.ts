import pino from "pino";
import { env } from "./env";

export const logger = pino(
  env.nodeEnv === "test" ? { level: "silent" } : env.isProd
    ? { level: "info" }
    : {
        level: "debug",
        transport: {
          target: "pino-pretty",
          options: { colorize: true, translateTime: "SYS:HH:MM:ss" },
        },
      }
);
