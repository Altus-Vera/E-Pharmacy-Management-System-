import { Router, type Request } from "express";
import path from "node:path";
import { db, type Tx } from "../db/knex.js";
import { config } from "../config.js";
import { G, isManager, requireRoles } from "../lib/auth.js";
import { badRequest, body, conflict, forbidden, h, idParam, int, notFound, num, qDate, str, uid } from "../lib/http.js";
import { ensureDir, exists, sniff, upload, readProtected, writeProtected } from "../lib/files.js";
import { logAccess } from "../lib/privacy.js";
import { compute, fromFrozen, frozenColumns, openFor, topItems } from "../domain/shiftTotals.js";

// ── POS shifts ──
export const shiftsRouter = Router();
shiftsRouter.use(requireRoles(G.Pos));

async function view(tx: Tx, s: any, withDetail: boolean) {
  const live = s.status === "Open";
  const t = live ? await compute(tx, s) : fromFrozen(s);
  const u = await tx("users").where({ id: s.user_id }).first();
  const closedBy = s.closed_by_user_id && s.closed_by_user_id !== s.user_id ? (await tx("users").where({ id: s.closed_by_user_id }).first())?.name ?? null : null;
  return {
    id: s.id, shift_number: s.shift_number, user_id: s.user_id, cashier_name: u?.name ?? null, cashier_username: u?.username ?? null, terminal: s.terminal,
    status: String(s.status).toLowerCase(), live, opened_at: s.opened_at, closed_at: s.closed_at, closed_by_name: closedBy,
    duration_minutes: Math.floor(((s.closed_at ? +s.closed_at : Date.now()) - +s.opened_at) / 60000),
    opening_cash: s.opening_cash, opening_notes: s.opening_notes, counted_cash: s.counted_cash, closing_notes: s.closing_notes,
    totals: t, cash_difference: live ? null : s.cash_difference, top_items: withDetail ? await topItems(tx, s.id) : null,
  };
}
const canSee = (req: Request, s: any) => s.user_id === uid(req) || isManager(req);

/** The signed-in user's open shift with live figures (shift = null when none is open). */
shiftsRouter.get("/current", h(async (req, res) => {
  const s = await openFor(db, uid(req)!);
  res.json({ shift: s ? await view(db, s, false) : null });
}));
shiftsRouter.post("/start", h(async (req, res) => {
  const b = body(req), userId = uid(req)!;
  const opening = num(b, "opening_cash") ?? 0;
  if (opening < 0) throw badRequest("Opening cash cannot be negative.");
  const open = await openFor(db, userId);
  if (open) throw conflict(`You already have shift ${open.shift_number} open. End it before starting a new one.`);
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString();
  const number = `SH-${local.slice(0, 10).replace(/-/g, "")}-${local.slice(11, 19).replace(/:/g, "")}-${userId}`;
  try {
    const [s] = await db("shifts").insert({ shift_number: number, user_id: userId, terminal: str(b, "terminal")?.trim() || null, status: "Open",
      opened_at: now, opening_cash: opening, opening_notes: str(b, "notes")?.trim() || null }).returning("*");
    res.json(await view(db, s, false));
  } catch (e) {
    if ((e as { code?: string }).code === "23505") throw conflict("You already have a shift open. End it before starting a new one.");
    throw e;
  }
}));
/** End a shift: the drawer is counted, the figures are frozen and the report is returned. */
shiftsRouter.post("/:id/end", h(async (req, res) => {
  const id = idParam(req), b = body(req);
  const counted = num(b, "counted_cash") ?? 0;
  const out = await db.transaction(async (tx) => {
    const s = await tx("shifts").where({ id }).forUpdate().first();
    if (!s) throw notFound();
    if (!canSee(req, s)) throw forbidden();
    if (s.status === "Closed") throw badRequest("This shift is already ended.");
    if (counted < 0) throw badRequest("Counted cash cannot be negative.");
    const t = await compute(tx, s);
    const [u] = await tx("shifts").where({ id }).update({ ...frozenColumns(t, counted), counted_cash: counted, closing_notes: str(b, "notes")?.trim() || null,
      closed_at: new Date(), closed_by_user_id: uid(req), status: "Closed" }).returning("*");
    return view(tx, u, true);
  });
  res.json(out);
}));
shiftsRouter.get("/:id", h(async (req, res) => {
  const s = await db("shifts").where({ id: idParam(req) }).first();
  if (!s) throw notFound();
  if (!canSee(req, s)) throw forbidden();
  res.json(await view(db, s, true));
}));
/** Shifts list for managers. Open shifts carry live figures. */
shiftsRouter.get("/", requireRoles(G.Manager), h(async (req, res) => {
  const q = db("shifts");
  const from = qDate(req.query.from), to = qDate(req.query.to);
  if (from) q.where("opened_at", ">=", from);
  if (to) q.where("opened_at", "<", to);
  const userId = Number(req.query.userId);
  if (req.query.userId !== undefined && Number.isInteger(userId)) q.where({ user_id: userId });
  if (typeof req.query.status === "string") { const st = req.query.status.toLowerCase(); if (st === "open" || st === "closed") q.where({ status: st === "open" ? "Open" : "Closed" }); }
  const list = await q.orderByRaw("(status = 'Open') DESC").orderBy("opened_at", "desc").limit(300);
  res.json(await Promise.all(list.map((s) => view(db, s, false))));
}));

// ── prescription copies kept with bills (daily queue) ──
export const billRxRouter = Router();
const RX_TYPES: Record<string, string> = { "image/jpeg": ".jpg", "image/png": ".png", "image/webp": ".webp", "application/pdf": ".pdf" };
const rxDir = () => path.join(config.privateUploadsDir, "bill-rx");

async function viewRx(tx: Tx, id: number) {
  const b = await tx("bill_prescriptions").where({ id }).first();
  const inv = await tx("invoices").where({ id: b.invoice_id }).first();
  const [cust, doc, by] = await Promise.all([
    inv.customer_id ? tx("customers").where({ id: inv.customer_id }).first() : null,
    inv.doctor_id ? tx("doctors").where({ id: inv.doctor_id }).first() : null,
    b.uploaded_by_user_id ? tx("users").where({ id: b.uploaded_by_user_id }).first() : null,
  ]);
  const files = String(b.files).split("|").filter(Boolean);
  return { id: b.id, queue_date: b.queue_date, queue_number: b.queue_number, note: b.note, shift_id: b.shift_id, created_at: b.created_at, uploaded_by: by?.name ?? null,
    invoice_id: b.invoice_id, invoice_number: inv.invoice_number, invoice_total: inv.total_amount, invoice_status: String(inv.status).toLowerCase(), invoice_at: inv.created_at,
    customer_name: cust?.name ?? null, doctor_name: doc?.name ?? null, files: files.map((f, i) => ({ index: i, kind: f.endsWith(".pdf") ? "pdf" : "image" })) };
}

/** Attach 1–4 photos / PDF pages to a bill; adds pages if the bill already has a copy. */
billRxRouter.post("/invoices/:invoiceId/rx-copy", requireRoles(G.Pos), upload(8_000_000).array("files", 4), h(async (req, res) => {
  const invoiceId = idParam(req, "invoiceId");
  const inv = await db("invoices").where({ id: invoiceId }).first();
  if (!inv) throw notFound("Bill not found.");
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0 || files.length > 4) throw badRequest("Attach 1 to 4 pages of the prescription.");
  const pages = files.map((f) => { const t = sniff(f.buffer); if (!t || !RX_TYPES[t]) throw badRequest(`${f.originalname}: use a JPG, PNG or WebP photo, or a PDF.`); return { buf: f.buffer, ext: RX_TYPES[t] }; });
  await ensureDir(rxDir());
  const saved: string[] = [];
  for (const p of pages) { const name = `${crypto.randomUUID().replace(/-/g, "")}${p.ext}`; await writeProtected(path.join(rxDir(), name), p.buf); saved.push(name); }
  const note = str(body(req), "note")?.trim() || null;
  const existing = await db("bill_prescriptions").where({ invoice_id: invoiceId }).first();
  if (existing) {
    await db("bill_prescriptions").where({ id: existing.id }).update({ files: [...String(existing.files).split("|").filter(Boolean), ...saved].join("|"), ...(note ? { note } : {}) });
    return res.json(await viewRx(db, existing.id));
  }
  const shift = await openFor(db, uid(req)!);
  // the bill's own (local) day, so a copy attached later still files with that day's bills
  const c = new Date(inv.created_at);
  const day = new Date(c.getTime() - c.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  for (let attempt = 0; ; attempt++) {
    try {
      const id = await db.transaction(async (tx) => {
        const max = await tx("bill_prescriptions").where({ queue_date: day }).max<{ m: number | null }[]>({ m: "queue_number" }).first();
        const [row] = await tx("bill_prescriptions").insert({ invoice_id: invoiceId, queue_date: day, queue_number: (max?.m ?? 0) + 1, files: saved.join("|"), note,
          uploaded_by_user_id: uid(req), shift_id: shift?.id ?? null, created_at: new Date() }).returning("id");
        return row.id as number;
      });
      return res.json(await viewRx(db, id));
    } catch (e) {   // two tills saving at the same moment: take the next number
      if ((e as { code?: string }).code !== "23505" || attempt >= 4) throw e;
    }
  }
}));
/** The prescription queue for one day (default today), in queue order. */
billRxRouter.get("/bill-rx", requireRoles(G.Pos), h(async (req, res) => {
  const now = new Date();
  const day = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date
    : new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  const q = db("bill_prescriptions as b").join("invoices as i", "i.id", "b.invoice_id").leftJoin("customers as c", "c.id", "i.customer_id").where("b.queue_date", day);
  const s = typeof req.query.search === "string" ? req.query.search.trim() : "";
  if (s) q.where((w) => w.whereILike("i.invoice_number", `%${s}%`).orWhereILike("c.name", `%${s}%`).orWhereILike("b.note", `%${s}%`));
  const ids = (await q.orderBy("b.queue_number").select("b.id")).map((r) => r.id);
  res.json(await Promise.all(ids.map((id) => viewRx(db, id))));
}));
billRxRouter.get("/invoices/:invoiceId/rx-copy", requireRoles(G.Pos), h(async (req, res) => {
  const b = await db("bill_prescriptions").where({ invoice_id: idParam(req, "invoiceId") }).first();
  res.json({ rx_copy: b ? await viewRx(db, b.id) : null });
}));
billRxRouter.get("/bill-rx/:id/files/:n", requireRoles(G.Pos), h(async (req, res) => {
  const b = await db("bill_prescriptions").where({ id: idParam(req) }).first();
  if (!b) throw notFound();
  const files = String(b.files).split("|").filter(Boolean);
  const n = idParam(req, "n");
  if (n >= files.length) throw notFound();
  const full = path.join(rxDir(), path.basename(files[n]));
  if (!(await exists(full))) throw notFound();
  const type = Object.entries(RX_TYPES).find(([, e]) => full.toLowerCase().endsWith(e))?.[0] ?? "application/octet-stream";
  logAccess(req, "bill_prescriptions", b.id, `bill prescription copy #${b.id} page ${n}`);
  res.type(type).send(await readProtected(full));
}));

export { int };
