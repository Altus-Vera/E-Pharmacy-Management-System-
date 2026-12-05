import { Router, type Request, type Response } from "express";
import fs from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { G, requireRoles } from "../lib/auth.js";
import { badRequest, body, h, notFound, bool, qInt, str } from "../lib/http.js";
import { ensureDir, exists, extFor, readProtected, sniff, typeForExt, upload, writeProtected } from "../lib/files.js";
import { getSettings, logAccess, readJsonProtected } from "../lib/privacy.js";
import { logger } from "../lib/logger.js";
import { enabled, model, OcrReadError, OcrServiceError, provider, type Image } from "../ocr/vision.js";
import { readInvoice, readPrescription } from "../ocr/readers.js";
import { medicineReadability, readLocally } from "../ocr/localOcr.js";
import { deidentify, looksClinical, namesProduct } from "../ocr/deidentify.js";
import { aiContext, type AiContext } from "../lib/aiLedger.js";
import { db } from "../db/knex.js";

/** Photo mode sends the photo itself abroad: allowed only on a paid, no-retention account, with the pharmacist's approval and a s.26 basis. */
export function photoModeProblem(s: any, consent: boolean, approved: boolean): { code: string; detail: string } | null {
  if (!s.ai_provider_zdr_confirmed || !String(s.ai_provider_terms_reference ?? "").trim())
    return { code: "photo_mode_not_allowed", detail: "Photo mode is off: an administrator must first record the paid Google account terms (no training on, and no keeping of, our data) in Data Protection > Settings. Enter the lines by hand." };
  if (!approved) return { code: "pharmacist_approval_required", detail: "A pharmacist must approve sending this photo (tick the approval box)." };
  const instrument = s.ai_cross_border_enabled && String(s.ai_cross_border_instrument ?? "").trim();
  if (!instrument && !consent) return { code: "cross_border_consent_required",
    detail: "Photo mode sends the prescription photo outside Sri Lanka. Ask the patient: they must agree after being told the photo is processed abroad by the AI provider. Then tick the consent box and try again." };
  return null;
}
const photoModeAvailable = (s: any) => !!(s.ai_provider_zdr_confirmed && String(s.ai_provider_terms_reference ?? "").trim());

const rxDir = () => path.join(config.uploadsDir, "rx-ocr");
const grnDir = () => path.join(config.uploadsDir, "grn-ocr");
const GUID = /^[0-9a-f]{8}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{4}-?[0-9a-f]{12}$/i;
const scanKey = (s: string) => (GUID.test(s) ? s.replace(/-/g, "").toLowerCase() : null);
const newKey = () => crypto.randomUUID().replace(/-/g, "");
const status = () => ({ enabled: enabled(), provider: provider(), model: model() });
const notSetUp = (what: string) => `${what} reading is not set up. Add the Google key (GEMINI_API_KEY) or Anthropic key (ANTHROPIC_API_KEY) on the server.`;

function sendOcrError(res: Response, e: unknown, scanId?: string) {
  const extra = scanId ? { scan_id: scanId } : {};
  if (e instanceof OcrReadError) return res.status(422).json({ detail: e.message, ...extra });
  if (e instanceof OcrServiceError) return res.status(e.status === 429 || e.status === 504 ? e.status : 502).json({ detail: e.message, ...extra });
  if (e instanceof SyntaxError) return res.status(422).json({ detail: "The reading could not be understood. Try again or enter the lines by hand.", ...extra });
  throw e;
}
const listScanFiles = async (dir: string, id: string) =>
  (await fs.readdir(dir).catch(() => [] as string[])).filter((f) => f.startsWith(`${id}_`) && !f.endsWith(".json")).sort();

// ── prescription photos (Drop & Pick) ──
export const rxOcrRouter = Router();
rxOcrRouter.use(requireRoles(G.Pos));
rxOcrRouter.get("/status", h(async (_req, res) => { const st = await getSettings();
  res.json({ ...status(), private_mode: true, photo_mode_available: photoModeAvailable(st), cross_border_allowed: !!(st.ai_cross_border_enabled && String(st.ai_cross_border_instrument ?? "").trim()) }); }));

/** Upload 1–4 photos (prescription + any description photo). Optional hint = the WhatsApp message text. scan_id re-reads an earlier scan. */
rxOcrRouter.post("/", upload(5_000_000).array("files", 4), h(async (req: Request, res: Response) => {
  if (!enabled()) return res.status(503).json({ detail: notSetUp("Prescription") });
  await ensureDir(rxDir());
  const b = body(req), files = (req.files as Express.Multer.File[] | undefined) ?? [];
  const hint = str(b, "hint");
  // Private mode (default): the photo is read on our server, personal details are removed, and only that text is sent.
  // Photo mode: the photo itself is sent, only under photoModeProblem()'s conditions (PDPA s.26).
  const mode: "private" | "photo" = str(b, "mode") === "photo" ? "photo" : "private";
  const s = await getSettings();
  const consent = bool(b, "cross_border_consent") === true, approved = bool(b, "pharmacist_approved") === true;
  if (mode === "photo") { const p = photoModeProblem(s, consent, approved); if (p) return res.status(403).json(p); }
  let id = str(b, "scan_id") ? scanKey(str(b, "scan_id")!) : null;
  const images: Image[] = [];
  if (id && files.length === 0) {
    // re-read an earlier scan (e.g. with a corrected hint from the cashier)
    for (const f of await listScanFiles(rxDir(), id)) images.push({ bytes: await readProtected(path.join(rxDir(), f)), type: typeForExt(path.extname(f)) });
    if (!images.length) return res.status(404).json({ detail: "Scan not found" });
  } else {
    if (files.length === 0 || files.length > 4) throw badRequest("Attach 1 to 4 photos of the prescription.");
    const checked = files.map((f) => { const t = sniff(f.buffer); if (!t || t === "application/pdf") throw badRequest(`${f.originalname}: use a JPG, PNG or WebP photo.`); return { f, t }; });
    id = newKey();
    let i = 0;
    for (const { f, t } of checked) { images.push({ bytes: f.buffer, type: t }); await writeProtected(path.join(rxDir(), `${id}_${i++}${extFor(t)}`), f.buffer); }
  }
  const ctx: AiContext = { userId: req.user?.id ?? null, username: req.user?.username ?? null, purpose: "prescription", mode, basis: null, ids: [] };
  try {
    let result: any, redactions: Record<string, number> | null = null, localConfidence: number | null = null;
    if (mode === "private") {
      const drugWords = [...new Set((await db("drugs").where({ is_active: true }).select("brand_name", "generic_name"))
        .flatMap((d: any) => `${d.brand_name ?? ""} ${d.generic_name ?? ""}`.toLowerCase().split(/[^a-z]+/)))];
      const drugSet = new Set(drugWords.filter((w) => w.length >= 4));
      const local = await readLocally(images.map((i) => i.bytes));
      const rd = medicineReadability(local, (l) => looksClinical(l, drugSet), (l) => namesProduct(l, drugSet));
      localConfidence = rd.medicine_confidence;
      if (!rd.ok) return res.status(422).json({ code: "private_unreadable", scan_id: id, photo_mode_available: photoModeAvailable(s), local_confidence: rd.medicine_confidence,
        cross_border_allowed: !!(s.ai_cross_border_enabled && String(s.ai_cross_border_instrument ?? "").trim()),
        detail: "The medicine lines could not be read clearly on our own server (usually handwriting). Nothing was sent. Enter the lines by hand" + (photoModeAvailable(s) ? ", or use photo mode with the patient's consent." : ".") });
      const cid = Number(str(b, "customer_id") ?? NaN);
      const cust = Number.isInteger(cid) ? await db("customers").where({ id: cid }).first("name", "contact_number", "address") : null;
      const doctorNames = (await db("doctors").select("name")).map((d: any) => d.name).filter(Boolean);
      const di = deidentify(local.text, { drugWords, patientName: cust?.name, patientPhone: cust?.contact_number, patientAddress: cust?.address, doctorNames });
      const dh = hint ? deidentify(hint, { drugWords, patientName: cust?.name, patientPhone: cust?.contact_number, patientAddress: cust?.address, doctorNames }) : null;
      redactions = { ...di.redactions };
      for (const [k, v] of Object.entries(dh?.redactions ?? {})) redactions[k] = (redactions[k] ?? 0) + v;
      ctx.basis = "Private mode: de-identified text only, no photo and no direct identifiers sent";
      ctx.redactions = redactions;
      result = await aiContext.run(ctx, () => readPrescription({ text: di.text }, dh?.text ?? null));
      result.patient_name = cust?.name ?? di.found.patient ?? null;     // identity is put back here, on our server
      result.doctor_name = di.found.doctor ?? null;
    } else {
      ctx.basis = s.ai_cross_border_enabled && String(s.ai_cross_border_instrument ?? "").trim() ? `s.26(2) instrument: ${s.ai_cross_border_instrument}` : "s.26(3)(a) explicit consent of the patient";
      ctx.basis += `; pharmacist approved; provider terms: ${s.ai_provider_terms_reference}`;
      result = await aiContext.run(ctx, () => readPrescription({ images }, hint));
    }
    const lines: any[] = result.lines ?? [];
    const weak = lines.filter((l) => l.confidence !== "high" || l.matched_drug_id === null).length;
    const suggestPhoto = mode === "private" && (lines.length === 0 || weak / lines.length >= 0.5);
    if (suggestPhoto) result.warnings = [...(result.warnings ?? []), "Most lines could not be read with confidence from the text alone." + (photoModeAvailable(s) ? " Try photo mode, or enter the lines by hand." : " Enter the lines by hand.")];
    const privacy = { mode, legal_basis: ctx.basis, redactions, local_confidence: localConfidence, ledger_ids: ctx.ids, suggest_photo_mode: suggestPhoto, photo_mode_available: photoModeAvailable(s) };
    await writeProtected(path.join(rxDir(), `${id}.read.json`), JSON.stringify({ at: new Date(), user: req.user?.username, hint, cross_border_basis: mode === "photo" ? ctx.basis : null, privacy, result }, null, 2));
    const urls = (await listScanFiles(rxDir(), id)).map((f) => `/uploads/rx-ocr/${f}`);
    res.json({ scan_id: id, images: urls, result, privacy });
  } catch (e) { sendOcrError(res, e, id); }
}));

/** What the cashier finally accepted, line by line (kept for audit and to measure reading accuracy). */
rxOcrRouter.post("/:scanId/confirm", h(async (req, res) => {
  const id = scanKey(req.params.scanId);
  if (!id) throw badRequest("Bad scan id");
  if (!(await exists(path.join(rxDir(), `${id}.read.json`)))) throw notFound("Scan not found");
  await writeProtected(path.join(rxDir(), `${id}.confirmed.json`), JSON.stringify({ at: new Date(), user: req.user?.username, confirmed: req.body ?? {} }, null, 2));
  res.json({ ok: true });
}));

/** Scan history for managers: what was read, what the cashier confirmed, and how many lines changed. */
rxOcrRouter.get("/history", requireRoles(G.Manager), h(async (req, res) => {
  const names = (await fs.readdir(rxDir()).catch(() => [] as string[])).filter((f) => f.endsWith(".read.json"));
  const withTime = await Promise.all(names.map(async (n) => ({ n, t: (await fs.stat(path.join(rxDir(), n))).mtimeMs })));
  const take = Math.min(Math.max(qInt(req.query.take, 100), 1), 500);
  const out = [];
  for (const { n } of withTime.sort((a, b) => b.t - a.t).slice(0, take)) {
    const id = n.slice(0, -".read.json".length);
    try {
      const read = await readJsonProtected(path.join(rxDir(), n));
      const lines: any[] = read.result.lines;
      let kept = null, changed = null, confirmedBy = null, confirmedAt = null;
      const cp = path.join(rxDir(), `${id}.confirmed.json`);
      if (await exists(cp)) {
        const c = await readJsonProtected(cp);
        confirmedBy = c.user ?? null; confirmedAt = c.at ?? null;
        const cl: any[] = c.confirmed?.lines ?? [];
        kept = cl.length;
        const suggested = new Set(lines.map((l) => l.matched_drug_id).filter((x) => typeof x === "number"));
        changed = cl.filter((x) => !(typeof x.drug_id === "number" && suggested.has(x.drug_id))).length;
      }
      out.push({ scan_id: id, at: read.at, user: read.user ?? null, model: read.result.model ?? null, patient_name: read.result.patient_name ?? null,
        doctor_name: read.result.doctor_name ?? null, lines_read: lines.length, low_confidence: lines.filter((l) => l.confidence !== "high").length,
        confirmed_at: confirmedAt, confirmed_by: confirmedBy, lines_kept: kept, lines_changed: changed });
    } catch (e) { logger.warn({ id, err: (e as Error).message }, "Skipping a damaged scan record"); }
  }
  res.json(out);
}));

rxOcrRouter.get("/:scanId", requireRoles(G.Manager), h(async (req, res) => {
  const id = scanKey(req.params.scanId);
  if (!id) throw badRequest("Bad scan id");
  const rp = path.join(rxDir(), `${id}.read.json`), cp = path.join(rxDir(), `${id}.confirmed.json`);
  if (!(await exists(rp))) throw notFound("Scan not found");
  logAccess(req, "rx_ocr", null, `AI scan ${id}`);
  res.json({ scan_id: id, images: (await listScanFiles(rxDir(), id)).length, read: await readJsonProtected(rp),
    confirmed: (await exists(cp)) ? await readJsonProtected(cp) : null });
}));

/** The photo itself, through the API so it stays behind login. */
rxOcrRouter.get("/:scanId/image/:n", requireRoles(G.Manager), h(async (req, res) => {
  const id = scanKey(req.params.scanId), n = Number(req.params.n);
  if (!id || !Number.isInteger(n) || n < 0) return res.status(400).end();
  const f = (await listScanFiles(rxDir(), id)).find((x) => x.startsWith(`${id}_${n}.`));
  if (!f) return res.status(404).end();
  logAccess(req, "rx_ocr", null, `AI scan ${id} image ${n}`);
  res.type(typeForExt(path.extname(f))).send(await readProtected(path.join(rxDir(), f)));
}));

// ── supplier invoices (Auto GRN) ──
export const grnOcrRouter = Router();
grnOcrRouter.use(requireRoles(G.Stock));
grnOcrRouter.get("/status", (_req, res) => res.json(status()));
/** Upload 1–4 photos or PDF pages of the invoice. Nothing touches stock here. */
grnOcrRouter.post("/", upload(10_000_000).array("files", 4), h(async (req, res) => {
  if (!enabled()) return res.status(503).json({ detail: notSetUp("Invoice") });
  const files = (req.files as Express.Multer.File[] | undefined) ?? [];
  if (files.length === 0 || files.length > 4) throw badRequest("Attach 1 to 4 photos or PDF files of the invoice.");
  const checked = files.map((f) => {
    const t = sniff(f.buffer);
    if (!t) throw badRequest(`${f.originalname}: use a JPG, PNG or WebP photo, or a PDF.`);
    if (t !== "application/pdf" && f.buffer.length > 5_000_000) throw badRequest(`${f.originalname} is over 5 MB. Send a smaller file.`);
    return { f, t };
  });
  await ensureDir(grnDir());
  const id = newKey(), images: Image[] = [];
  let i = 0;
  for (const { f, t } of checked) { images.push({ bytes: f.buffer, type: t }); await writeProtected(path.join(grnDir(), `${id}_${i++}${extFor(t)}`), f.buffer); }
  try {
    const result = await aiContext.run({ userId: req.user?.id ?? null, username: req.user?.username ?? null, purpose: "invoice", mode: "document", basis: "Supplier invoice (business document)", ids: [] },
      () => readInvoice(images, str(body(req), "hint")));
    await writeProtected(path.join(grnDir(), `${id}.read.json`), JSON.stringify({ at: new Date(), user: req.user?.username, hint: str(body(req), "hint"), result }, null, 2));
    res.json({ scan_id: id, result });
  } catch (e) { sendOcrError(res, e); }
}));
