/**
 * Private mode, step 1: read the photo on our own server (tesseract.js, English model shipped in node_modules).
 * No network access: the language data is loaded from disk and the worker never contacts a CDN.
 */
import { createRequire } from "node:module";
import { createWorker, type Worker } from "tesseract.js";
import { logger } from "../lib/logger.js";

const require = createRequire(import.meta.url);
const ENG_PATH: string = require("@tesseract.js-data/eng").langPath.replace(/4\.0\.0$/, "4.0.0_best_int");

let worker: Promise<Worker> | null = null;
function getWorker(): Promise<Worker> {
  if (!worker) worker = createWorker("eng", 1, { langPath: ENG_PATH, gzip: true, cacheMethod: "none", logger: () => {} })
    .catch((e) => { worker = null; throw e; });
  return worker;
}

export type LocalLine = { text: string; confidence: number };
export type LocalRead = { text: string; confidence: number; letters: number; lines: LocalLine[] };

/** Reads every image locally and joins the text. confidence = mean word confidence 0..100. */
export async function readLocally(images: Buffer[]): Promise<LocalRead> {
  const w = await getWorker();
  const texts: string[] = []; let conf = 0;
  const lines: LocalLine[] = [];
  for (const img of images) {
    try {
      const { data } = await w.recognize(img, {}, { text: true, blocks: true });
      texts.push(data.text ?? ""); conf += data.confidence ?? 0;
      for (const b of data.blocks ?? []) for (const p of b.paragraphs ?? []) for (const l of p.lines ?? [])
        if (l.text?.trim()) lines.push({ text: l.text.trim(), confidence: l.confidence ?? 0 });
    } catch (e) { logger.warn({ err: (e as Error).message }, "Local OCR could not read an image"); }   // counts as unreadable

  }
  const text = texts.join("\n---\n").replace(/[ \t]+/g, " ").trim();
  const read = { text, confidence: images.length ? Math.round(conf / images.length) : 0, letters: (text.match(/[A-Za-z]/g) ?? []).length, lines };
  logger.info({ confidence: read.confidence, letters: read.letters }, "Local OCR read");
  return read;
}

/** Good enough to send as text? Below this the cashier is offered photo mode (with consent) or manual entry. */
export const MIN_CONFIDENCE = 55, MIN_LETTERS = 15, MIN_MEDICINE_LINE_CONFIDENCE = 55;
export const readable = (r: LocalRead) => r.confidence >= MIN_CONFIDENCE && r.letters >= MIN_LETTERS;

/**
 * Judges the medicine lines only: a clearly printed letterhead must not make handwritten medicines look readable.
 * Readable = at least one line names a catalogue product, and the medicine lines are read with good confidence.
 */
export function medicineReadability(r: LocalRead, isClinical: (line: string) => boolean, hasDrug: (line: string) => boolean) {
  const med = r.lines.filter((l) => isClinical(l.text));
  const named = med.filter((l) => hasDrug(l.text));
  const conf = med.length ? Math.round(med.reduce((a, l) => a + l.confidence, 0) / med.length) : 0;
  return { ok: readable(r) && named.length > 0 && conf >= MIN_MEDICINE_LINE_CONFIDENCE, medicine_lines: med.length, named_products: named.length, medicine_confidence: conf };
}

export async function stopLocalOcr() { if (worker) { const w = await worker; worker = null; await w.terminate(); } }
