import type { NextFunction, Request, Response } from "express";
import { db } from "../db/knex.js";
import { logger } from "./logger.js";

const PASSWORD = /"([a-z_]*password[a-z_]*)"\s*:\s*"(?:[^"\\]|\\.)*"/gi;
/** Personal / health fields are not copied into the audit log (PDPA s.7 minimisation); the log records that they changed. */
const PERSONAL = new Set(["name", "contact_number", "email", "address", "dob", "gender", "clinical_remarks", "nic", "guardian_name", "guardian_contact", "guardian_relationship", "subject_name", "subject_contact", "requester_name", "complainant", "contact", "details", "drug_details_text", "note", "notes", "hint", "description"]);
const maskPersonal = (o: unknown): unknown => Array.isArray(o) ? o.map(maskPersonal) : o && typeof o === "object" ? Object.fromEntries(Object.entries(o as Record<string, unknown>).map(([k, v]) => [k, PERSONAL.has(k) && v !== null && v !== "" ? "[personal data]" : maskPersonal(v)])) : o;

/**
 * Writes an audit_logs row for every successful create/update/delete request
 * (passwords masked, body capped at 4000 characters). Never blocks or fails the request.
 */
export function audit(req: Request, res: Response, next: NextFunction) {
  if (req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS" || /^\/api\/auth\/login/i.test(req.path)) return next();
  let responseBody: unknown;
  const json = res.json.bind(res);
  res.json = (b: unknown) => { responseBody = b; return json(b); };
  res.on("finish", () => {
    if (res.statusCode >= 400) return;
    const path = req.originalUrl.split("?")[0];
    const segs = path.replace(/^\/+|\/+$/g, "").split("/");
    const entity = (segs.length > 1 ? segs[1] : path).slice(0, 50);
    let entityId: number | null = null;
    const pid = Number(req.params?.id);
    if (Number.isInteger(pid)) entityId = pid;
    else if (responseBody && typeof responseBody === "object" && Number.isInteger((responseBody as { id?: unknown }).id)) entityId = (responseBody as { id: number }).id;
    let bodyText: string | null = null;
    if (req.body && typeof req.body === "object" && Object.keys(req.body).length) {
      bodyText = JSON.stringify(maskPersonal(req.body)).replace(PASSWORD, '"$1":"***"');
      if (bodyText.length > 4000) bodyText = bodyText.slice(0, 4000);
    }
    db("audit_logs").insert({
      user_id: req.user?.id ?? null, action: `${req.method} ${path}`.slice(0, 300), entity_type: entity, entity_id: entityId,
      new_value: bodyText, ip_address: (req.ip ?? "").slice(0, 45) || null, created_at: new Date(),
    }).catch((e: Error) => logger.warn({ err: e.message, path }, "Audit log write failed"));
  });
  next();
}
