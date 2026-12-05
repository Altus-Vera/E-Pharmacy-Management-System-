/**
 * Tamper-evident ledger of everything sent to an outside AI service.
 * Each entry stores a SHA-256 of the exact bytes sent and is chained to the previous entry's hash,
 * so editing or deleting any past entry breaks verification from that point on.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { db } from "../db/knex.js";

export type AiContext = {
  userId: number | null; username: string | null; purpose: "prescription" | "invoice";
  mode: "private" | "photo" | "document"; basis: string | null; redactions?: Record<string, number>; ids?: number[];
};
export const aiContext = new AsyncLocalStorage<AiContext>();

/** Only these hosts may ever receive data from the AI readers. */
export const ALLOWED_AI_HOSTS = new Set(["generativelanguage.googleapis.com", "api.anthropic.com"]);
export function assertAllowedHost(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:" || !ALLOWED_AI_HOSTS.has(u.hostname)) throw new Error(`Blocked: ${u.hostname} is not an approved AI endpoint (HTTPS only).`);
}

export const sha256 = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const GENESIS = "0".repeat(64);
const FIELDS = ["created_iso", "user_id", "username", "purpose", "mode", "provider", "model", "endpoint", "legal_basis", "image_count", "payload_bytes", "payload_sha256", "sent_text", "redactions", "outcome", "response_sha256"] as const;
const canonical = (r: Record<string, unknown>) => JSON.stringify(FIELDS.map((f) => {
  const v = r[f];
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v as object).sort(([a], [b]) => a.localeCompare(b)));
  return v ?? null;
}));
const entryHash = (prev: string, r: Record<string, unknown>) => sha256(prev + "|" + canonical(r));

export type Transmission = { provider: string; model: string; endpoint: string; payload: string | Buffer; imageCount: number; sentText?: string | null; outcome: string; response?: string | null };

/** Records one outbound request. Uses an advisory lock so concurrent requests cannot fork the chain. */
export async function recordTransmission(t: Transmission): Promise<number> {
  const ctx = aiContext.getStore();
  return db.transaction(async (tx) => {
    await tx.raw("select pg_advisory_xact_lock(727501)");
    const last = await tx("ai_transmissions").orderBy("id", "desc").first("entry_hash");
    const prev = last?.entry_hash ?? GENESIS;
    const row: Record<string, unknown> = {
      created_iso: new Date().toISOString(), user_id: ctx?.userId ?? null, username: ctx?.username ?? null,
      purpose: ctx?.purpose ?? "prescription", mode: ctx?.mode ?? "photo", provider: t.provider, model: t.model, endpoint: t.endpoint,
      legal_basis: ctx?.basis ?? null, image_count: t.imageCount, payload_bytes: Buffer.byteLength(t.payload), payload_sha256: sha256(t.payload),
      sent_text: t.sentText ?? null, redactions: ctx?.redactions ?? null, outcome: t.outcome, response_sha256: t.response ? sha256(t.response) : null,
    };
    const [{ id }] = await tx("ai_transmissions").insert({ ...row, redactions: row.redactions ? JSON.stringify(row.redactions) : null, prev_hash: prev, entry_hash: entryHash(prev, row) }).returning("id");
    ctx?.ids?.push(id);
    return id;
  });
}

/** Re-computes every hash in order. Returns the first broken entry, if any. */
export async function verifyLedger(): Promise<{ ok: boolean; checked: number; broken_at: number | null; reason: string | null; head: string }> {
  const rows = await db("ai_transmissions").orderBy("id", "asc");
  let prev = GENESIS;
  for (const r of rows) {
    if (r.prev_hash !== prev) return { ok: false, checked: rows.length, broken_at: r.id, reason: "An earlier entry was deleted or changed (chain link does not match).", head: prev };
    if (entryHash(prev, r) !== r.entry_hash) return { ok: false, checked: rows.length, broken_at: r.id, reason: "This entry was changed after it was written.", head: prev };
    prev = r.entry_hash;
  }
  return { ok: true, checked: rows.length, broken_at: null, reason: null, head: prev };
}
