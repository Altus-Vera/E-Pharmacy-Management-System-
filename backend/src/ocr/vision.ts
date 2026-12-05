import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";
import { logger } from "../lib/logger.js";
import { aiContext, assertAllowedHost, recordTransmission } from "../lib/aiLedger.js";
import { leftoverIdentifiers } from "./deidentify.js";
import { stripMetadata } from "./stripMetadata.js";

/** A reading-service failure with the HTTP status to return and a user-safe message. */
export class OcrServiceError extends Error { constructor(public status: number, message: string) { super(message); } }
/** The document could not be read (refused, cut short, empty) — returned as 422. */
export class OcrReadError extends Error {}

export const CLAUDE_MODEL = "claude-opus-5-5";
export const provider = () => {
  const p = config.ocr.provider;
  if (p === "anthropic" || p === "gemini") return p;
  return !config.ocr.geminiKey && config.ocr.anthropicKey ? "anthropic" : "gemini";
};
export const model = () => (provider() === "gemini" ? config.ocr.geminiModel : CLAUDE_MODEL);
export const enabled = () => !!(provider() === "gemini" ? config.ocr.geminiKey : config.ocr.anthropicKey);
export type Image = { bytes: Buffer; type: string };

/** Sends images + instructions to the configured vision model and returns its JSON text. */
export async function call(system: string, images: Image[], ask: string, claudeSchema: object, geminiSchema: object, what: string): Promise<string> {
  const mode = aiContext.getStore()?.mode;
  if (mode === "private") {
    // private mode must never carry a photo or a direct identifier: refuse rather than send
    if (images.length) throw new OcrServiceError(500, "Private mode refused to send a photo.");
    const left = leftoverIdentifiers(ask);
    if (left.length) throw new OcrReadError(`Private mode stopped: the text still contained a possible ${left.join(", ")}. Enter the lines by hand.`);
  }
  const clean = images.map((i) => ({ ...i, bytes: stripMetadata(i.bytes, i.type) }));   // no GPS / camera / time metadata leaves the server
  return provider() === "gemini" ? gemini(system, clean, ask, geminiSchema, what) : claude(system, clean, ask, claudeSchema, what);
}
const sentText = (ask: string) => (aiContext.getStore()?.mode === "private" ? ask : null);

async function claude(system: string, images: Image[], ask: string, schema: object, what: string): Promise<string> {
  const baseURL = "https://api.anthropic.com";
  assertAllowedHost(baseURL);
  const client = new Anthropic({ apiKey: config.ocr.anthropicKey, baseURL, timeout: 150_000, maxRetries: 0 });
  const content: any[] = images.map((i) => i.type === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: i.bytes.toString("base64") } }
    : { type: "image", source: { type: "base64", media_type: i.type, data: i.bytes.toString("base64") } });
  content.push({ type: "text", text: ask });
  let resp: any;
  const params = {
    model: CLAUDE_MODEL, max_tokens: 16000,
    system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
    messages: [{ role: "user", content }],
    output_config: { effort: "high", format: { type: "json_schema", schema } },
  };
  const payload = JSON.stringify(params);
  const rec = (outcome: string, response?: string) => recordTransmission({ provider: "anthropic", model: CLAUDE_MODEL, endpoint: `${baseURL}/v1/messages`,
    payload, imageCount: images.length, sentText: sentText(ask), outcome, response });
  try {
    resp = await client.messages.create(params as any);
    await rec("ok", JSON.stringify(resp.content ?? null));
  } catch (e) {
    await rec(`error ${(e as any)?.status ?? (e as Error).name}`);
    if (e instanceof Anthropic.RateLimitError) throw new OcrServiceError(429, "The reading service is busy. Try again in a minute.");
    logger.error({ err: (e as Error).message }, "Claude reading failed");
    throw new OcrServiceError(502, "The reading service could not be reached. Enter the lines by hand or try again.");
  }
  if (resp.stop_reason === "refusal") throw new OcrReadError(`The ${what} could not be read automatically. Enter the lines by hand.`);
  const json = (resp.content as any[]).filter((b) => b.type === "text").map((b) => b.text).join("");
  if (resp.stop_reason === "max_tokens" || !json.trim()) throw new OcrReadError(`The ${what} reading was cut short. Try a clearer or cropped photo.`);
  logger.info({ in: resp.usage?.input_tokens, out: resp.usage?.output_tokens }, "OCR (Claude) tokens");
  return json;
}

/** Google Gemini generateContent with a JSON response schema; a busy or silent main model falls back to the backup model. */
async function gemini(system: string, images: Image[], ask: string, schema: object, what: string): Promise<string> {
  const parts: object[] = images.map((i) => ({ inline_data: { mime_type: i.type, data: i.bytes.toString("base64") } }));
  parts.push({ text: ask });
  const payload = JSON.stringify({
    system_instruction: { parts: [{ text: system }] },
    contents: [{ role: "user", parts }],
    generationConfig: { temperature: 0, responseMimeType: "application/json", responseSchema: schema, thinkingConfig: { thinkingLevel: "low" } },
  });
  const models = [model()];
  const fb = config.ocr.geminiFallbackModel;
  if (fb && fb !== "none" && fb !== models[0]) models.push(fb);
  let raw = "", code = 0, endpoint = "";
  const rec = (m: string, outcome: string, response?: string) => recordTransmission({ provider: "gemini", model: m, endpoint, payload,
    imageCount: images.length, sentText: sentText(ask), outcome, response });
  for (const m of models) {
    const isLast = m === models.at(-1);
    const started = Date.now();
    try {
      // when a backup exists, don't let a struggling main model hold the cashier for long
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(m)}:generateContent`;
      assertAllowedHost(url);
      endpoint = url;
      const r = await fetch(url, {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": config.ocr.geminiKey! }, body: payload,
        signal: AbortSignal.timeout(isLast ? 150_000 : 30_000),
      });
      raw = await r.text(); code = r.status;
      await rec(m, code >= 200 && code < 300 ? "ok" : `http ${code}`, raw);
    } catch (e) {
      if ((e as Error).message?.startsWith("Blocked:")) throw e;
      await rec(m, `no answer (${(e as Error).name})`);
      logger.warn({ model: m, secs: Math.round((Date.now() - started) / 1000), err: (e as Error).name }, "OCR (Gemini) no answer");
      if (isLast) throw new OcrServiceError(504, "Google took too long to answer. Try again, or enter the lines by hand.");
      code = 504; continue;
    }
    logger.info({ model: m, code, secs: (Date.now() - started) / 1000 }, "OCR (Gemini) response");
    if (code >= 200 && code < 300) return parseGemini(raw, what);
    logger.warn({ model: m, code, body: raw.slice(0, 500) }, "OCR (Gemini) error");
    if (![500, 502, 503, 504].includes(code)) break;   // not a temporary error: don't retry
  }
  throw new OcrServiceError(code, code === 429 ? "The free Google reading limit was reached. Wait a minute (or until tomorrow) and try again."
    : [400, 401, 403].includes(code) ? "Google rejected the request (check GEMINI_API_KEY on the server)."
      : [500, 502, 503, 504].includes(code) ? "Google's reading service is busy right now. Wait a minute and press Read again, or enter the lines by hand."
        : "The reading service could not be reached. Enter the lines by hand or try again.");
}

function parseGemini(raw: string, what: string): string {
  let doc: any;
  try { doc = JSON.parse(raw); } catch { throw new OcrReadError(`The ${what} could not be read automatically. Enter the lines by hand.`); }
  const cand = doc?.candidates?.[0];
  if (!cand) throw new OcrReadError(`The ${what} could not be read automatically. Enter the lines by hand.`);
  if (["SAFETY", "RECITATION", "PROHIBITED_CONTENT"].includes(cand.finishReason)) throw new OcrReadError(`The ${what} could not be read automatically. Enter the lines by hand.`);
  if (cand.finishReason === "MAX_TOKENS") throw new OcrReadError(`The ${what} reading was cut short. Try a clearer or cropped photo.`);
  const text = (cand.content?.parts ?? []).filter((p: any) => typeof p.text === "string").map((p: any) => p.text).join("");
  if (!text.trim()) throw new OcrReadError("No text came back from the reading. Try a clearer photo.");
  return text;
}

// ── helpers shared by the readers ──
export const S = (o: any, k: string): string | null => (typeof o?.[k] === "string" && o[k].trim() ? o[k].trim() : null);
export const I = (o: any, k: string): number | null => (typeof o?.[k] === "number" ? Math.round(o[k]) : null);
export const D = (o: any, k: string): number | null => (typeof o?.[k] === "number" ? o[k] : null);
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
function levenshtein(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
/** Best of first-word edit similarity and token overlap against the given names (0..1). */
export function similarity(query: string, ...names: (string | null | undefined)[]): number {
  const q = norm(query);
  if (!q) return 0;
  let best = 0;
  for (const raw of names) {
    if (!raw?.trim()) continue;
    const n = norm(raw), words = q.split(" "), first = words[0], nFirst = n.split(" ")[0];
    const lev = 1 - levenshtein(first, nFirst) / Math.max(first.length, nFirst.length, 1);
    const overlap = words.filter((w) => n.includes(w)).length / words.length;
    best = Math.max(best, 0.7 * lev + 0.3 * overlap);
  }
  return best;
}
export const nullable = (type: string) => ({ type, nullable: true });
export const typeOrNull = (type: string) => ({ type: [type, "null"] });
