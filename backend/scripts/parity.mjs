// Side-by-side check: calls the same GET endpoints on the old .NET API and the new Node API and diffs the JSON.
// Usage: node scripts/parity.mjs http://localhost:8000 http://localhost:8001
const [OLD, NEW] = process.argv.slice(2);
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})?$/;

async function login(base, user, pw) {
  const r = await fetch(base + "/api/auth/login", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ username: user, password: pw }) });
  const c = r.headers.get("set-cookie"); if (!c) throw new Error(`login failed on ${base}: ${r.status}`);
  return c.split(";")[0];
}
const get = async (base, cookie, path) => {
  const r = await fetch(base + path, { headers: { cookie } });
  const t = await r.text();
  let j = null; try { j = t ? JSON.parse(t) : null; } catch { j = t; }
  return { status: r.status, body: j };
};
function norm(v) {
  if (typeof v === "string" && ISO.test(v)) { const ms = Date.parse(/Z|[+-]\d{2}:\d{2}$/.test(v) ? v : v + "Z"); return `@${Math.round(ms / 1000)}`; }
  if (Array.isArray(v)) return v.map(norm);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, norm(x)]));
  return v;
}
function diff(a, b, path, out) {
  if (out.length > 12) return;
  if (typeof a === "number" && typeof b === "number") { if (Math.abs(a - b) > 1e-6) out.push(`${path}: ${a} → ${b}`); return; }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) out.push(`${path}: length ${a.length} → ${b.length}`);
    for (let i = 0; i < Math.min(a.length, b.length); i++) diff(a[i], b[i], `${path}[${i}]`, out);
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    for (const k of Object.keys(a)) if (!(k in b)) out.push(`${path}.${k}: missing in Node`);
    for (const k of Object.keys(b)) if (!(k in a)) out.push(`${path}.${k}: extra in Node`);
    for (const k of Object.keys(a)) if (k in b) diff(a[k], b[k], `${path}.${k}`, out);
    return;
  }
  if (a !== b) out.push(`${path}: ${JSON.stringify(a)?.slice(0, 80)} → ${JSON.stringify(b)?.slice(0, 80)}`);
}

const co = await login(OLD, "admin", "Admin@123"), cn = await login(NEW, "admin", "Admin@123");
const first = async (p) => (await get(OLD, co, p)).body;
const drugs = await first("/api/drugs"), invs = await first("/api/invoices"), rxs = await first("/api/prescriptions"), shifts = await first("/api/shifts");
const queue = await first("/api/bill-rx?date=2026-11-19"), scans = await first("/api/prescriptions/ocr/history");
const listings = (await first("/api/reports/listings")).map((l) => l.key);
const busyDrug = drugs.find((d) => d.batches?.length) ?? drugs[0];
const paths = [
  "/api/users", "/api/users/1", "/api/customers", "/api/customers/1", "/api/customers?search=an", "/api/doctors", "/api/doctors?search=sil", "/api/suppliers", "/api/drug-categories",
  "/api/drugs", `/api/drugs/${busyDrug.id}`, "/api/drugs?search=pan", "/api/drugs?lowStock=true", "/api/drugs?expiringSoon=true",
  `/api/drugs/${busyDrug.id}/batches`, `/api/drugs/${busyDrug.id}/batches?includeEmpty=true`, `/api/drugs/${drugs[0].id}/price-history`,
  "/api/invoices", `/api/invoices/${invs[0].id}`, `/api/invoices/${invs.at(-1).id}`, "/api/invoices?status=cancelled",
  "/api/prescriptions", `/api/prescriptions/${rxs[0]?.id}`, "/api/frequency-codes", "/api/frequency-codes?all=true",
  "/api/purchase-orders", "/api/grn", "/api/purchase-invoices", "/api/purchase-requisitions", "/api/sales-returns", "/api/supplier-returns",
  "/api/outlets", "/api/stock-transfers", "/api/stock-adjustments", "/api/stock-locations", "/api/uom", "/api/stock-movements", `/api/stock-movements?drugId=${busyDrug.id}`,
  "/api/reports/dashboard", "/api/reports/sales?from=2026-01-01", "/api/reports/stock", "/api/reports/purchase", "/api/reports/near-expiry", "/api/reports/near-expiry?days=400",
  "/api/reports/low-stock", "/api/reports/fast-moving?days=365", "/api/reports/slow-moving?days=365", "/api/reports/stock-valuation", "/api/reports/stock-taking",
  "/api/reports/sales-summary?date_from=2026-11-01&date_to=2026-12-04", "/api/reports/stock-movement?period=monthly&date=2026-11-19", "/api/reports/stock-movement?period=weekly&date=2026-11-19",
  "/api/reports/listings", ...listings.map((k) => `/api/reports/listings/${k}?from=2026-01-01&to=2026-12-31${k === "bin-card" ? `&drugId=${busyDrug.id}` : ""}`),
  "/api/shifts", `/api/shifts/${shifts.at(-1).id}`, "/api/shifts/current", "/api/bill-rx?date=2026-11-19", queue[0] ? `/api/invoices/${queue[0].invoice_id}/rx-copy` : null,
  `/api/invoices/${invs[0].id}/rx-copy`, "/api/prescriptions/ocr/status", "/api/grn/ocr/status", "/api/prescriptions/ocr/history", scans[0] ? `/api/prescriptions/ocr/${scans[0].scan_id}` : null,
  "/api/drugs/999999", "/api/reports/listings/nope",
].filter(Boolean);

let same = 0;
for (const p of paths) {
  const [a, b] = await Promise.all([get(OLD, co, p), get(NEW, cn, p)]);
  const out = [];
  if (a.status !== b.status) out.push(`status ${a.status} → ${b.status}`);
  else diff(norm(a.body), norm(b.body), "$", out);
  if (out.length) console.log(`\n✗ ${p}\n   ` + out.slice(0, 12).join("\n   "));
  else same++;
}
console.log(`\n${same}/${paths.length} endpoints identical`);
