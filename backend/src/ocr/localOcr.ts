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

export type LocalRead = { text: string; confidence: number; letters: number };

/** Reads every image locally and joins the text. confidence = mean word confidence 0..100. */
export async function readLocally(images: Buffer[]): Promise<LocalRead> {
  const w = await getWorker();
  const texts: string[] = []; let conf = 0;
  for (const img of images) {
    try {
      const { data } = await w.recognize(img);
      texts.push(data.text ?? ""); conf += data.confidence ?? 0;
    } catch (e) { logger.warn({ err: (e as Error).message }, "Local OCR could not read an image"); }   // counts as unreadable

  }
  const text = texts.join("\n---\n").replace(/[ \t]+/g, " ").trim();
  const read = { text, confidence: images.length ? Math.round(conf / images.length) : 0, letters: (text.match(/[A-Za-z]/g) ?? []).length };
  logger.info({ confidence: read.confidence, letters: read.letters }, "Local OCR read");
  return read;
}

/** Good enough to send as text? Below this the cashier is offered photo mode (with consent) or manual entry. */
export const MIN_CONFIDENCE = 55, MIN_LETTERS = 15;
export const readable = (r: LocalRead) => r.confidence >= MIN_CONFIDENCE && r.letters >= MIN_LETTERS;

export async function stopLocalOcr() { if (worker) { const w = await worker; worker = null; await w.terminate(); } }
