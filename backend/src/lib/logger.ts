import pino from "pino";
import { config } from "../config.js";

/** Structured JSON logs (one line per event) — ready for journald / any log collector on Linux. */
export const logger = pino({
  level: config.isTest ? "silent" : config.logLevel,
  redact: { paths: ["req.headers.authorization", "req.headers.cookie", "res.headers['set-cookie']", "*.password", "*.hashed_password"], censor: "***" },
});
