import { pino, type Logger } from "pino";

export type { Logger };

/** Keys that must never reach logs. */
const REDACT = ["apiKey", "*.apiKey", "authorization", "headers.authorization", "headers.Authorization"];

export function createLogger(level: string = "info", name = "sandkasse"): Logger {
  return pino({
    name,
    level,
    redact: { paths: REDACT, censor: "[REDACTED]" },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
