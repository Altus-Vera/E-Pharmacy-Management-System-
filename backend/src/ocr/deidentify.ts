/**
 * Private mode, step 2: remove everything that identifies a person before any text leaves the pharmacy.
 * The removed values stay on our server (the "found" map) and are put back into the result locally.
 */
export type Known = { drugWords?: string[]; patientName?: string | null; patientPhone?: string | null; patientAddress?: string | null; patientNic?: string | null; doctorNames?: string[] };
export type Deidentified = { text: string; redactions: Record<string, number>; found: { patient?: string; doctor?: string } };

const PHONE = /(?:\+?94[\s-]?|\b0)(?:\d[\s-]?){8}\d\b/g;          // Sri Lankan mobile and land lines
const NIC = /\b(?:\d{9}[VvXx]|\d{12})\b/g;                          // old and new NIC
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const LONG_NUMBER = /\b\d{7,}\b/g;                                  // anything else that could be an ID (BHT, clinic, account)
const DATE_OF_BIRTH = /\b(?:d\.?o\.?b\.?|date of birth|born)\b[^\n]*/gi;
const REG_NO = /\b(?:slmc|reg(?:istration)?\.?\s*(?:no|number)?|mbbs[^\n]*?reg)\b[^\n]*/gi;
const DOCTOR = /\b(?:[Dd][Rr]|[Dd]octor|DOCTOR|[Pp]rof|PROF)\.?\s+[A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*){0,2}/g;
const ADDRESS_LINE = /^\s*(?:address|addr|adrs|residence|res)\b[\s.:-]*.*$/gim;
const PATIENT_LINE = /^\s*(?:patient(?:'s)?\s*n?ame|n?ame\s*of\s*patient|patient|pt|n?ame)\b[\s.:-]*(.*)$/gim;
const TITLED_NAME = /\b(?:[MmWwNn][Rr][Ss5]?|[Mm][Ss]|[Mm]iss|MISS|[Mm]aster|MASTER|[Bb]aby|BABY|[Rr]ev|REV|[Vv]en|VEN)\.?\s+[A-Z][A-Za-z.'-]*(?:\s+[A-Z][A-Za-z.'-]*){0,2}/g;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function deidentify(input: string, known: Known = {}): Deidentified {
  const redactions: Record<string, number> = {};
  const found: Deidentified["found"] = {};
  let t = input;
  const sub = (re: RegExp, token: string, keep?: (m: string, ...g: string[]) => void) => {
    t = t.replace(re, (m: string, ...g: any[]) => { keep?.(m, ...g); redactions[token] = (redactions[token] ?? 0) + 1; return `[${token}]`; });
  };
  // 1. values we already know for the linked patient and doctors (exact, case-insensitive, also each name part)
  const knownParts = (v: string | null | undefined, token: string) => {
    if (!v?.trim()) return;
    sub(new RegExp(esc(v.trim()).replace(/\s+/g, "\\s+"), "gi"), token);
    if (token === "PATIENT") for (const part of v.split(/\s+/).filter((p) => p.length >= 3)) sub(new RegExp(`\\b${esc(part)}\\b`, "gi"), token);
  };
  knownParts(known.patientAddress, "ADDRESS");
  knownParts(known.patientName, "PATIENT");
  for (const d of known.doctorNames ?? []) knownParts(d, "DOCTOR");
  if (known.patientPhone) sub(new RegExp(esc(known.patientPhone.replace(/\D/g, "")).split("").join("[\\s-]?"), "g"), "PHONE");
  if (known.patientNic) sub(new RegExp(esc(known.patientNic), "gi"), "NIC");
  // 2. patterns
  sub(EMAIL, "EMAIL");
  sub(NIC, "NIC");
  sub(PHONE, "PHONE");
  sub(DATE_OF_BIRTH, "DOB");
  sub(REG_NO, "REG");
  sub(ADDRESS_LINE, "ADDRESS");
  sub(PATIENT_LINE, "PATIENT", (_m, name) => { if (name?.trim() && !found.patient) found.patient = name.trim(); });
  sub(TITLED_NAME, "PATIENT", (m) => { if (!found.patient) found.patient = m.trim(); });
  sub(DOCTOR, "DOCTOR", (m) => { if (!found.doctor) found.doctor = m.trim(); });
  sub(LONG_NUMBER, "NUMBER");
  // 3. allow-list: OCR garbles names in ways no pattern can predict ("Name: Mrs" -> "ame: Wrs"), so only lines that look like
  //    prescription content are kept. Every other line (names, addresses, clinic headers, stamps) is removed before sending.
  const drug = new Set((known.drugWords ?? []).map((w) => w.toLowerCase()).filter((w) => w.length >= 4));
  t = t.split("\n").map((line) => {
    if (!line.trim() || /^\s*(?:-{3}|\[[A-Z]+\])\s*$/.test(line)) return line.trim();
    if (looksClinical(line, drug)) return line;
    redactions.LINE = (redactions.LINE ?? 0) + 1;
    return "[LINE REMOVED]";
  }).join("\n");
  return { text: t, redactions, found };
}

const DOSE = /\b\d+(?:\.\d+)?\s*(?:mg|mcg|µg|g|ml|iu|units?|%)(?![a-z])/i;
const DIRECTIONS = /\b(?:od|bd|bid|tds|tid|qds|qid|nocte|norte|mane|sos|prn|stat|hs|ac|pc|daily|tab|tabs|tablet|cap|caps|capsule|syr|syp|syrup|susp|inj|cream|oint|gel|drops?|inhaler|puffs?|sachet)\b/i;
const SCHEDULE = /\b\d\s*-\s*\d\s*-\s*\d\b|\bx\s*\d|\d\s*\/\s*(?:7|52|12)\b|^\s*r[xw]\b/i;
export function looksClinical(line: string, drug: Set<string>): boolean {
  if (DOSE.test(line) || DIRECTIONS.test(line) || SCHEDULE.test(line)) return true;
  return line.toLowerCase().split(/[^a-z]+/).some((w) => drug.has(w));
}

export const namesProduct = (line: string, drug: Set<string>) => line.toLowerCase().split(/[^a-z]+/).some((w) => w.length >= 4 && drug.has(w));

/** Last line of defence before sending: true if anything that looks like a direct identifier is still present. */
export function leftoverIdentifiers(text: string): string[] {
  const left: string[] = [];
  for (const [name, re] of [["email", EMAIL], ["NIC", NIC], ["phone", PHONE], ["long number", LONG_NUMBER]] as const)
    if (new RegExp(re.source, re.flags.replace("g", "")).test(text)) left.push(name);
  return left;
}
