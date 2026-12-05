import "dotenv/config";
import path from "node:path";
import { z } from "zod";

/** All settings come from the environment and are checked once at startup, so a bad deploy fails fast. */
const schema = z.object({
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
  PORT: z.coerce.number().int().positive().default(8000),
  DATABASE_URL: z.string().url(),
  JWT_SECRET: z.string().min(32, "JWT_SECRET must be at least 32 characters"),
  JWT_EXPIRY_MINUTES: z.coerce.number().int().positive().default(480),
  ALLOWED_ORIGINS: z.string().default("http://localhost:5120,http://localhost:5121"),
  TRUST_PROXY: z.string().optional(),
  UPLOADS_DIR: z.string().default("uploads"),
  PRIVATE_UPLOADS_DIR: z.string().default("private-uploads"),
  PG_DUMP_PATH: z.string().default("pg_dump"),
  BACKUP_DIR: z.string().default("backups"),
  OCR_PROVIDER: z.string().optional(),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().optional(),
  GEMINI_FALLBACK_MODEL: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  LOG_LEVEL: z.string().default("info"),
  // WhatsApp Business Platform (Cloud API, Meta). All optional: without them the inbox works in test mode only.
  WHATSAPP_ACCESS_TOKEN: z.string().optional(),
  WHATSAPP_PHONE_NUMBER_ID: z.string().optional(),
  WHATSAPP_APP_SECRET: z.string().optional(),
  WHATSAPP_VERIFY_TOKEN: z.string().optional(),
  WHATSAPP_GRAPH_VERSION: z.string().default("v23.0"),
  WHATSAPP_TEST_MODE: z.enum(["true", "false"]).optional(),
  // AES-256 key (base64, 32 bytes) for patient files and backups at rest (PDPA s.10). Required in production.
  FILE_ENCRYPTION_KEY: z.string().optional().refine((v) => !v || Buffer.from(v, "base64").length === 32, "FILE_ENCRYPTION_KEY must be 32 bytes, base64-encoded"),
});

const parsed = schema.safeParse(process.env);
if (!parsed.success) {
  // never print values, only which settings are wrong
  console.error("Invalid configuration:", parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
  process.exit(1);
}
const env = parsed.data;
if (env.NODE_ENV === "production" && !env.FILE_ENCRYPTION_KEY) {
  console.error("Invalid configuration: FILE_ENCRYPTION_KEY is required in production (patient files must be encrypted at rest).");
  process.exit(1);
}

export const config = {
  env: env.NODE_ENV,
  isProd: env.NODE_ENV === "production",
  isTest: env.NODE_ENV === "test",
  port: env.PORT,
  databaseUrl: env.DATABASE_URL,
  jwt: { secret: env.JWT_SECRET, expiryMinutes: env.JWT_EXPIRY_MINUTES, issuer: "AltusVera.Pharmacy.API", audience: "AltusVera.Pharmacy.Client" },
  allowedOrigins: env.ALLOWED_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean),
  trustProxy: env.TRUST_PROXY ? (/^\d+$/.test(env.TRUST_PROXY) ? Number(env.TRUST_PROXY) : env.TRUST_PROXY) : false,
  uploadsDir: path.resolve(env.UPLOADS_DIR),
  privateUploadsDir: path.resolve(env.PRIVATE_UPLOADS_DIR),
  pgDumpPath: env.PG_DUMP_PATH,
  backupDir: path.resolve(env.BACKUP_DIR),
  ocr: {
    provider: env.OCR_PROVIDER?.toLowerCase(),
    geminiKey: env.GEMINI_API_KEY || undefined,
    geminiModel: env.GEMINI_MODEL || "gemini-3.5-flash",
    geminiFallbackModel: env.GEMINI_FALLBACK_MODEL || "gemini-flash-latest",
    anthropicKey: env.ANTHROPIC_API_KEY || undefined,
  },
  logLevel: env.LOG_LEVEL,
  whatsapp: {
    token: env.WHATSAPP_ACCESS_TOKEN || undefined,
    phoneNumberId: env.WHATSAPP_PHONE_NUMBER_ID || undefined,
    appSecret: env.WHATSAPP_APP_SECRET || undefined,
    verifyToken: env.WHATSAPP_VERIFY_TOKEN || undefined,
    graphVersion: env.WHATSAPP_GRAPH_VERSION,
    // simulate incoming messages from the POS: on by default outside production
    testMode: env.WHATSAPP_TEST_MODE ? env.WHATSAPP_TEST_MODE === "true" : env.NODE_ENV !== "production",
  },
  fileKey: env.FILE_ENCRYPTION_KEY ? Buffer.from(env.FILE_ENCRYPTION_KEY, "base64") : null,
};
