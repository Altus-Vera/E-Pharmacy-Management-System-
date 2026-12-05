import express, { Router, type Request, type Response } from "express";
import path from "node:path";
import { config } from "../config.js";
import { db } from "../db/knex.js";
import { G, requireRoles } from "../lib/auth.js";
import { readProtected, sniff, typeForExt, upload } from "../lib/files.js";
import { badRequest, body, h, idParam, notFound, str, uid } from "../lib/http.js";
import { logger } from "../lib/logger.js";
import { logAccess } from "../lib/privacy.js";
import { deleteItem, ingest, parseWebhook, sendText, validSignature, waConfigured, waDir } from "../lib/whatsapp.js";

// ── public webhook for Meta (mounted before the JSON parser and before staff login) ──
export const whatsappWebhookRouter = Router();
/** Meta's one-time check when the webhook URL is registered. */
whatsappWebhookRouter.get("/", (req, res) => {
  const q = req.query as Record<string, string>;
  if (config.whatsapp.verifyToken && q["hub.mode"] === "subscribe" && q["hub.verify_token"] === config.whatsapp.verifyToken)
    return res.type("text/plain").send(String(q["hub.challenge"] ?? ""));
  res.status(403).end();
});
whatsappWebhookRouter.post("/", express.raw({ type: "*/*", limit: "2mb" }), async (req: Request, res: Response) => {
  const raw = Buffer.isBuffer(req.body) ? req.body : Buffer.from("");
  if (!validSignature(raw, req.get("x-hub-signature-256"))) return res.status(401).end();
  res.status(200).end();                    // answer at once; Meta retries slow or failed calls
  let msgs;
  try { msgs = parseWebhook(JSON.parse(raw.toString("utf8"))); } catch { return; }
  for (const m of msgs) await ingest(m).catch((e) => logger.error({ err: (e as Error).message }, "WhatsApp message not stored"));
});

// ── inbox for pharmacists (signed in) ──
export const whatsappRouter = Router();
whatsappRouter.use(requireRoles(G.Pos));

whatsappRouter.get("/status", (_req, res) => res.json({ configured: waConfigured(), test_mode: config.whatsapp.testMode, webhook_path: "/api/whatsapp/webhook" }));
whatsappRouter.get("/inbox/count", h(async (_req, res) => {
  const r = await db("whatsapp_inbox").where({ status: "New" }).whereNull("deleted_at").count({ n: "*" }).first();
  res.json({ new: Number(r?.n ?? 0) });
}));
whatsappRouter.get("/inbox", h(async (req, res) => {
  const status = str(req.query as any, "status");
  const q = db("whatsapp_inbox as w").leftJoin("customers as c", "c.id", "w.customer_id").whereNull("w.deleted_at")
    .select("w.*", "c.name as customer_name").orderBy("w.last_at", "desc").limit(100);
  if (status) q.where("w.status", status); else q.whereIn("w.status", ["New", "Opened"]);
  const items = await q;
  const msgs = items.length ? await db("whatsapp_messages").whereIn("inbox_id", items.map((i: any) => i.id)).orderBy("id") : [];
  res.json(items.map((i: any) => {
    const m = msgs.filter((x: any) => x.inbox_id === i.id);
    return { ...i, texts: m.filter((x: any) => x.direction === "in" && x.body).map((x: any) => x.body),
      media: m.filter((x: any) => x.file).map((x: any) => ({ message_id: x.id, mime: x.mime })),
      replies: m.filter((x: any) => x.direction === "out").map((x: any) => ({ body: x.body, status: x.send_status, at: x.created_at })) };
  }));
}));
whatsappRouter.get("/inbox/:id/media/:messageId", h(async (req, res) => {
  const m = await db("whatsapp_messages").where({ id: Number(req.params.messageId), inbox_id: idParam(req) }).first();
  if (!m?.file) throw notFound("Photo not found");
  logAccess(req, "whatsapp_inbox", idParam(req), `WhatsApp photo ${m.id}`);
  res.type(m.mime ?? typeForExt(path.extname(m.file))).send(await readProtected(path.join(waDir(), m.file)));
}));
whatsappRouter.post("/inbox/:id/status", h(async (req, res) => {
  const st = str(body(req), "status") ?? "";
  if (!["New", "Opened", "Done", "Dismissed"].includes(st)) throw badRequest("Unknown status.");
  const n = await db("whatsapp_inbox").where({ id: idParam(req) }).whereNull("deleted_at").update({ status: st, handled_by_user_id: uid(req), handled_at: new Date() });
  if (!n) throw notFound();
  res.json({ ok: true });
}));
whatsappRouter.post("/inbox/:id/link", h(async (req, res) => {
  const cid = Number(body(req).customer_id);
  if (!Number.isInteger(cid) || !(await db("customers").where({ id: cid }).first())) throw badRequest("Choose a patient.");
  await db("whatsapp_inbox").where({ id: idParam(req) }).update({ customer_id: cid });
  res.json({ ok: true });
}));
/** Free-text reply. Only inside WhatsApp's 24-hour customer service window (later messages need approved templates). */
whatsappRouter.post("/inbox/:id/reply", h(async (req, res) => {
  const item = await db("whatsapp_inbox").where({ id: idParam(req) }).whereNull("deleted_at").first();
  if (!item) throw notFound();
  const text = (str(body(req), "text") ?? "").trim();
  if (!text || text.length > 1000) throw badRequest("Write a reply of up to 1000 characters.");
  const lastIn = await db("whatsapp_messages").where({ inbox_id: item.id, direction: "in" }).max({ t: "created_at" }).first();
  if (!lastIn?.t || Date.now() - new Date(lastIn.t).getTime() > 24 * 3_600_000)
    throw badRequest("More than 24 hours since the customer's last message: WhatsApp only allows approved template messages now. Call the customer instead.");
  res.json({ status: await sendText(item.id, item.from_phone, text, uid(req), item.simulated) });
}));
whatsappRouter.delete("/inbox/:id", requireRoles(G.Manager), h(async (req, res) => {
  await deleteItem(idParam(req), `Deleted by staff (user ${uid(req)})`);
  res.json({ ok: true });
}));

/** Test mode: pretend a customer sent photos on WhatsApp, to try the inbox before the Meta account is ready. */
whatsappRouter.post("/simulate", upload(10_000_000, 4).array("files", 4), h(async (req, res) => {
  if (!config.whatsapp.testMode) throw badRequest("Test mode is off on this server.");
  const b = body(req), files = (req.files as Express.Multer.File[] | undefined) ?? [];
  const from = (str(b, "from") ?? "").replace(/\D/g, "");
  if (from.length < 9) throw badRequest("Enter the customer's phone number.");
  const text = str(b, "text");
  if (!files.length && !text) throw badRequest("Attach a photo or write a message.");
  let id: number | null = null;
  for (const f of files) {
    if (!sniff(f.buffer)) throw badRequest(`${f.originalname}: use a JPG, PNG or WebP photo, or a PDF.`);
    id = await ingest({ waMessageId: null, from, profileName: str(b, "name"), kind: "image", text: null, media: { bytes: f.buffer }, simulated: true }) ?? id;
  }
  if (text) id = await ingest({ waMessageId: null, from, profileName: str(b, "name"), kind: "text", text, simulated: true }) ?? id;
  res.json({ inbox_id: id });
}));
