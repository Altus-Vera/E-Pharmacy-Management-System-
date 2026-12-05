/**
 * WhatsApp Business Platform (Cloud API) — prescription intake.
 * Incoming photos are downloaded from Meta, stored encrypted, grouped per customer into an inbox item,
 * and acknowledged with a short privacy notice (PDPA s.11 / Sch. V). Everything in and out is recorded.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import path from "node:path";
import { config } from "../config.js";
import { db } from "../db/knex.js";
import { ensureDir, extFor, shred, sniff, writeProtected } from "./files.js";
import { logger } from "./logger.js";
import { getSettings } from "./privacy.js";

export const waDir = () => path.join(config.uploadsDir, "whatsapp");
export const waConfigured = () => !!(config.whatsapp.token && config.whatsapp.phoneNumberId);
const GROUP_MINUTES = 10;                       // photos + text from one customer within this window form one prescription
const MAX_MEDIA_BYTES = 10_000_000;

/** Only Meta's own hosts may be contacted, over HTTPS. */
const ALLOWED = new Set(["graph.facebook.com", "lookaside.fbsbx.com"]);
function assertMetaHost(url: string) {
  const u = new URL(url);
  if (u.protocol !== "https:" || !(ALLOWED.has(u.hostname) || u.hostname.endsWith(".fbsbx.com") || u.hostname.endsWith(".whatsapp.net")))
    throw new Error(`Blocked: ${u.hostname} is not a WhatsApp endpoint`);
}
const graph = (p: string) => `https://graph.facebook.com/${config.whatsapp.graphVersion}/${p}`;

/** Meta signs every webhook with the app secret (X-Hub-Signature-256). Unsigned or wrongly signed calls are rejected. */
export function validSignature(raw: Buffer, header: string | undefined): boolean {
  if (!config.whatsapp.appSecret || !header?.startsWith("sha256=")) return false;
  const expected = createHmac("sha256", config.whatsapp.appSecret).update(raw).digest();
  const got = Buffer.from(header.slice(7), "hex");
  return got.length === expected.length && timingSafeEqual(got, expected);
}

async function downloadMedia(mediaId: string): Promise<Buffer> {
  const meta = graph(encodeURIComponent(mediaId));
  assertMetaHost(meta);
  const r1 = await fetch(meta, { headers: { Authorization: `Bearer ${config.whatsapp.token}` }, signal: AbortSignal.timeout(20_000) });
  if (!r1.ok) throw new Error(`media lookup ${r1.status}`);
  const info = (await r1.json()) as { url?: string; file_size?: number };
  if (!info.url) throw new Error("media lookup: no url");
  if (info.file_size && info.file_size > MAX_MEDIA_BYTES) throw new Error("media too large");
  assertMetaHost(info.url);
  const r2 = await fetch(info.url, { headers: { Authorization: `Bearer ${config.whatsapp.token}` }, signal: AbortSignal.timeout(30_000) });
  if (!r2.ok) throw new Error(`media download ${r2.status}`);
  const buf = Buffer.from(await r2.arrayBuffer());
  if (buf.length > MAX_MEDIA_BYTES) throw new Error("media too large");
  return buf;
}

/** Sends a text reply (free inside the 24-hour customer service window). Always recorded, even when not sent. */
export async function sendText(inboxId: number | null, to: string, body: string, userId: number | null, simulated = false): Promise<string> {
  let status = "sent";
  if (simulated) status = "not sent (test mode)";
  else if (!waConfigured()) status = "not sent (WhatsApp not configured)";
  else {
    try {
      const url = graph(`${encodeURIComponent(config.whatsapp.phoneNumberId!)}/messages`);
      assertMetaHost(url);
      const r = await fetch(url, {
        method: "POST", signal: AbortSignal.timeout(20_000),
        headers: { Authorization: `Bearer ${config.whatsapp.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ messaging_product: "whatsapp", recipient_type: "individual", to, type: "text", text: { preview_url: false, body } }),
      });
      if (!r.ok) { status = `failed (${r.status})`; logger.warn({ code: r.status, body: (await r.text()).slice(0, 300) }, "WhatsApp send failed"); }
    } catch (e) { status = `failed (${(e as Error).name})`; }
  }
  await db("whatsapp_messages").insert({ inbox_id: inboxId, direction: "out", kind: "text", body, send_status: status, sent_by_user_id: userId, created_at: new Date() });
  return status;
}

const last9 = (p: string | null | undefined) => (p ?? "").replace(/\D/g, "").slice(-9);
async function findCustomer(phone: string): Promise<number | null> {
  const tail = last9(phone);
  if (tail.length < 9) return null;
  const rows = await db("customers").whereNull("anonymised_at").whereRaw("right(regexp_replace(contact_number, '[^0-9]', '', 'g'), 9) = ?", [tail]).select("id").limit(2);
  return rows.length === 1 ? rows[0].id : null;     // ambiguous (shared phone): let the pharmacist choose
}

async function ackText(): Promise<string> {
  const s = await getSettings();
  const name = s.controller_name || "our pharmacy";
  const abroad = s.ai_cross_border_enabled ? " It may be read by an AI service outside Sri Lanka to help us read it." : "";
  return `Thank you. ${name} has received your prescription. A pharmacist will check it and contact you.\n\n`
    + `Privacy: we use your photo and number only to prepare your medicines. The photo is stored encrypted and deleted after ${s.ocr_image_retention_days ?? 90} days.${abroad} `
    + `Reply PRIVACY for our full privacy notice, or STOP to have your photos deleted.`;
}

/** Deletes everything a sender sent on WhatsApp (they replied STOP): files shredded, text removed. */
export async function eraseSender(phone: string, reason: string): Promise<number> {
  const items = await db("whatsapp_inbox").where({ from_phone: phone }).whereNull("deleted_at").select("id");
  for (const { id } of items) await deleteItem(id, reason);
  return items.length;
}
export async function deleteItem(id: number, reason: string) {
  const msgs = await db("whatsapp_messages").where({ inbox_id: id }).whereNotNull("file").select("file");
  for (const m of msgs) await shred(path.join(waDir(), m.file)).catch(() => {});
  await db("whatsapp_messages").where({ inbox_id: id }).update({ body: null, file: null });
  await db("whatsapp_inbox").where({ id }).update({ status: "Deleted", deleted_at: new Date(), deleted_reason: reason });
}

export type Incoming = { waMessageId: string | null; from: string; profileName: string | null; kind: "text" | "image" | "document" | "other";
  text: string | null; media?: { id?: string; bytes?: Buffer; mime?: string | null } | null; simulated?: boolean };

/** Stores one incoming message. Returns the inbox id, or null when it was a duplicate or a command. */
export async function ingest(m: Incoming): Promise<number | null> {
  if (m.waMessageId && (await db("whatsapp_messages").where({ wa_message_id: m.waMessageId }).first())) return null;   // Meta retries: ignore duplicates
  const now = new Date();
  const cmd = (m.text ?? "").trim().toUpperCase();
  if (m.kind === "text" && ["STOP", "DELETE", "UNSUBSCRIBE"].includes(cmd)) {
    const n = await eraseSender(m.from, "Sender replied STOP (PDPA s.14/s.16)");
    await db("whatsapp_messages").insert({ wa_message_id: m.waMessageId, direction: "in", kind: "text", body: "[STOP]", created_at: now });
    await db("audit_logs").insert({ user_id: null, action: "ERASE WhatsApp sender", entity_type: "whatsapp_inbox", entity_id: null, new_value: JSON.stringify({ items: n }), created_at: now }).catch(() => {});
    await sendText(null, m.from, "Your prescription photos and messages sent to us on WhatsApp have been deleted. Records the law requires for medicines already dispensed are kept.", null, m.simulated);
    return null;
  }
  if (m.kind === "text" && ["PRIVACY", "NOTICE"].includes(cmd)) {
    const { privacyNotice } = await import("./privacy.js");
    const n = await privacyNotice();
    await db("whatsapp_messages").insert({ wa_message_id: m.waMessageId, direction: "in", kind: "text", body: `[${cmd}]`, created_at: now });
    await sendText(null, m.from, n.lines.map((l: { item: string; text: string }) => `${l.item} ${l.text}`).join("\n").slice(0, 4000), null, m.simulated);
    return null;
  }

  // file first (outside the transaction): download from Meta, check it really is an image/PDF, store encrypted
  let file: string | null = null, mime: string | null = null;
  if (m.kind === "image" || m.kind === "document") {
    try {
      const bytes = m.media?.bytes ?? (m.media?.id ? await downloadMedia(m.media.id) : null);
      const type = bytes ? sniff(bytes) : null;
      if (bytes && type) {
        await ensureDir(waDir());
        file = `${crypto.randomUUID().replace(/-/g, "")}${extFor(type)}`;
        await writeProtected(path.join(waDir(), file), bytes);
        mime = type;
      } else logger.warn({ kind: m.kind }, "WhatsApp media skipped: not an image or PDF");
    } catch (e) { logger.warn({ err: (e as Error).message }, "WhatsApp media download failed"); }
  }

  const inboxId = await db.transaction(async (tx) => {
    await tx.raw("select pg_advisory_xact_lock(hashtext(?))", [`wa:${m.from}`]);   // one sender at a time, so photos sent together group into one item
    const open = await tx("whatsapp_inbox").where({ from_phone: m.from, status: "New" }).whereNull("deleted_at")
      .where("last_at", ">", new Date(now.getTime() - GROUP_MINUTES * 60_000)).orderBy("id", "desc").first();
    let id: number;
    if (open) { id = open.id; await tx("whatsapp_inbox").where({ id }).update({ last_at: now, profile_name: m.profileName ?? open.profile_name }); }
    else {
      [{ id }] = await tx("whatsapp_inbox").insert({ from_phone: m.from, profile_name: m.profileName, customer_id: await findCustomer(m.from),
        status: "New", first_at: now, last_at: now, simulated: !!m.simulated }).returning("id");
    }
    await tx("whatsapp_messages").insert({ inbox_id: id, wa_message_id: m.waMessageId, direction: "in", kind: m.kind, body: m.text, file, mime, created_at: now });
    return id;
  });

  // acknowledge once per inbox item, with the short privacy notice (Sch. V at collection)
  // claimed atomically: when several photos arrive at once, only one of them sends the reply
  const claimed = await db("whatsapp_inbox").where({ id: inboxId }).whereNull("acknowledged_at").update({ acknowledged_at: now });
  if (claimed === 1) await sendText(inboxId, m.from, await ackText(), null, m.simulated);
  return inboxId;
}

/** Turns a Cloud API webhook body into messages. Status callbacks (delivered/read) are ignored. */
export function parseWebhook(body: any): Incoming[] {
  const out: Incoming[] = [];
  for (const e of body?.entry ?? []) for (const c of e?.changes ?? []) {
    const v = c?.value;
    if (c?.field !== "messages" || !Array.isArray(v?.messages)) continue;
    if (config.whatsapp.phoneNumberId && v?.metadata?.phone_number_id && v.metadata.phone_number_id !== config.whatsapp.phoneNumberId) continue;
    const names = new Map<string, string>((v.contacts ?? []).map((x: any) => [x.wa_id, x.profile?.name]));
    for (const msg of v.messages) {
      const base = { waMessageId: String(msg.id ?? ""), from: String(msg.from ?? ""), profileName: names.get(msg.from) ?? null };
      if (!base.from) continue;
      if (msg.type === "text") out.push({ ...base, kind: "text", text: msg.text?.body ?? null });
      else if (msg.type === "image") out.push({ ...base, kind: "image", text: msg.image?.caption ?? null, media: { id: msg.image?.id, mime: msg.image?.mime_type } });
      else if (msg.type === "document") out.push({ ...base, kind: "document", text: msg.document?.caption ?? null, media: { id: msg.document?.id, mime: msg.document?.mime_type } });
      else out.push({ ...base, kind: "other", text: `[${msg.type} message: not supported, ask the customer to send a photo]` });
    }
  }
  return out;
}

/** s.9: WhatsApp photos follow the AI-photo retention period; message text is removed with them. */
export async function purgeWhatsapp(days: number): Promise<number> {
  const cutoff = new Date(Date.now() - days * 86_400_000);
  const old = await db("whatsapp_inbox").whereNull("deleted_at").where("last_at", "<", cutoff).select("id");
  for (const { id } of old) await deleteItem(id, `Retention period (${days} days) ended`);
  return old.length;
}
