import type { NextFunction, Request, RequestHandler, Response } from "express";

/** An error with an HTTP status and a user-safe message ({ detail } in the response body). */
export class HttpError extends Error {
  constructor(public status: number, message: string, public extra: Record<string, unknown> = {}) { super(message); }
}
export const badRequest = (m: string, extra?: Record<string, unknown>) => new HttpError(400, m, extra);
export const notFound = (m = "Not found") => new HttpError(404, m);
export const forbidden = (m = "Forbidden") => new HttpError(403, m);
export const conflict = (m: string, extra?: Record<string, unknown>) => new HttpError(409, m, extra);

/** Wraps async route handlers so rejected promises reach the error handler. */
export const h = (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => { fn(req, res, next).catch(next); };

/** The signed-in user's id (set by requireAuth). */
export const uid = (req: Request): number | null => req.user?.id ?? null;

/** Route parameter as a positive integer, or a 404 (mirrors {id:int} route constraints). */
export function idParam(req: Request, name = "id"): number {
  const v = Number(req.params[name]);
  if (!Number.isInteger(v) || v < 0 || String(v) !== req.params[name]) throw notFound();
  return v;
}

// ── lenient body readers (missing values behave like the former API: null / 0 / false) ──
type Body = Record<string, unknown>;
export const body = (req: Request): Body => (req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {});
export const str = (b: Body, k: string): string | null => (b[k] === undefined || b[k] === null ? null : String(b[k]));
export const num = (b: Body, k: string): number | null => {
  const v = b[k];
  if (v === undefined || v === null || v === "") return null;
  const n = Number(v);
  if (!Number.isFinite(n)) throw badRequest(`${k} must be a number`);
  return n;
};
export const int = (b: Body, k: string): number | null => {
  const n = num(b, k);
  if (n === null) return null;
  if (!Number.isInteger(n)) throw badRequest(`${k} must be a whole number`);
  return n;
};
export const bool = (b: Body, k: string): boolean | null => (b[k] === undefined || b[k] === null ? null : b[k] === true || b[k] === "true");
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** "YYYY-MM-DD" (time part, if sent, is dropped). */
export const date = (b: Body, k: string): string | null => {
  const v = b[k];
  if (v === undefined || v === null || v === "") return null;
  const s = String(v).slice(0, 10);
  if (!DATE.test(s) || Number.isNaN(Date.parse(s))) throw badRequest(`${k} must be a date (YYYY-MM-DD)`);
  return s;
};
export const money = (n: number) => Math.round(n * 100) / 100;

/** Query string value as a Date (accepts YYYY-MM-DD or full ISO). */
export function qDate(v: unknown): Date | null {
  if (typeof v !== "string" || !v) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2}$/.test(v) ? v + "T00:00:00Z" : v);
  return Number.isNaN(d.getTime()) ? null : d;
}
export const qInt = (v: unknown, dflt: number) => { const n = Number(v); return v === undefined || v === "" || !Number.isFinite(n) ? dflt : Math.trunc(n); };
export const qBool = (v: unknown) => v === "true" || v === "1" || v === "True";

export const nowUtc = () => new Date();
/** Today's date in UTC, "YYYY-MM-DD" (stock expiry is compared in UTC, as before). */
/** Staff password rule (PDPA s.10 access control): 8+ characters with letters and digits. */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 8) return "The password must be at least 8 characters.";
  if (!/[A-Za-z]/.test(pw) || !/\d/.test(pw)) return "The password must contain both letters and numbers.";
  return null;
}
export const todayUtc = () => new Date().toISOString().slice(0, 10);
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);
export const startOfUtcDay = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
export const ymd = (d: Date) => d.toISOString().slice(0, 10);
