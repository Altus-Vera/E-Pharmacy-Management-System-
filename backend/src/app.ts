import express, { type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import cors from "cors";
import helmet from "helmet";
import multer from "multer";
import path from "node:path";
import { pinoHttp } from "pino-http";
import { config } from "./config.js";
import { HttpError } from "./lib/http.js";
import { logger } from "./lib/logger.js";
import { audit } from "./lib/audit.js";
import { G, requireAuth, requireRoles } from "./lib/auth.js";
import { logAccess } from "./lib/privacy.js";
import { exists, readProtected, safeJoin, typeForExt } from "./lib/files.js";
import { apiRouter } from "./routes/index.js";
import { whatsappWebhookRouter } from "./routes/whatsapp.js";

export function createApp() {
  const app = express();
  app.disable("x-powered-by");
  app.set("trust proxy", config.trustProxy);
  app.set("etag", false);

  if (!config.isTest) app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === "/api/health" },
    serializers: { req: (r) => ({ method: r.method, url: String(r.url).split("?")[0], ip: r.remoteAddress }), res: (r) => ({ status: r.statusCode }) } }));

  // security headers (no technology banner; HSTS only over HTTPS)
  app.use(helmet({
    contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
    frameguard: { action: "deny" },
    referrerPolicy: { policy: "strict-origin-when-cross-origin" },
    strictTransportSecurity: false,
    crossOriginResourcePolicy: { policy: "same-site" },
  }));
  app.use((req, res, next) => {
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    if (req.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
    res.setHeader("Cache-Control", "no-store");
    next();
  });
  app.use(cors({ origin: config.allowedOrigins, credentials: true }));
  // Meta calls this without a staff login; it checks Meta's signature on the raw body, so it sits before the JSON parser
  app.use("/api/whatsapp/webhook", whatsappWebhookRouter);
  app.use(express.json({ limit: "1mb" }));
  app.use(cookieParser());

  app.get("/api/health", (_req, res) => res.json({ status: "ok" }));

  // uploaded files (prescription scans, AI photos): health data, so pharmacists/managers only, never outside the folder, every view logged
  app.get("/uploads/*", requireAuth, requireRoles(G.Pos), async (req, res) => {
    const rel = decodeURIComponent((req.params as Record<string, string>)[0] ?? "");
    const full = safeJoin(config.uploadsDir, rel);
    if (!full) return res.status(400).end();
    if (!(await exists(full))) return res.status(404).end();
    logAccess(req, "uploads", null, `file ${rel}`);
    res.type(typeForExt(path.extname(full))).send(await readProtected(full));
  });

  app.use("/api", audit, apiRouter);

  app.use((_req, res) => res.status(404).json({ detail: "Not found" }));

  // logs the full error; the client only gets a safe message
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) return res.status(err.status).json({ detail: err.message, ...err.extra });
    if (err instanceof multer.MulterError) {
      const msg = err.code === "LIMIT_FILE_SIZE" ? "A file is too large." : err.code === "LIMIT_FILE_COUNT" ? "Too many files." : "The upload could not be read.";
      return res.status(400).json({ detail: msg });
    }
    if ((err as { type?: string }).type === "entity.parse.failed") return res.status(400).json({ detail: "The request body is not valid JSON." });
    if ((err as { type?: string }).type === "entity.too.large") return res.status(413).json({ detail: "The request is too large." });
    logger.error({ err, path: req.originalUrl }, "Unhandled error");
    res.status(500).json({ detail: "Something went wrong on the server. Please try again." });
  });
  return app;
}
