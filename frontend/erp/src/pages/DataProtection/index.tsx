/**
 * Data Protection — Personal Data Protection Act, No. 9 of 2022 (as amended by Act No. 22 of 2025).
 * Live compliance check, registers the Act requires, and the settings that drive the patient privacy notice.
 */
import { useEffect, useState } from "react";
import api from "../../services/api";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { Table } from "../../components/ui/Table";
import { Modal } from "../../components/ui/Modal";
import { Badge } from "../../components/ui/Badge";
import { formatDateTime } from "../../utils/formatters";
import { apiError, exportCsv } from "../../utils/errors";
import { useAuthStore } from "../../store/authStore";
import { normalizeRole } from "../../utils/roles";
import s from "../../styles/erp.module.css";

type Row = Record<string, any>;
type Tab = "compliance" | "requests" | "breaches" | "complaints" | "processors" | "activities" | "dpia" | "training" | "retention" | "notice" | "settings" | "ai";
const TABS: [Tab, string][] = [
  ["compliance", "Compliance check"], ["requests", "Data subject requests"], ["breaches", "Breaches"], ["complaints", "Complaints"],
  ["processors", "Processors"], ["activities", "Records of processing"], ["dpia", "Impact assessments"], ["training", "Staff training"],
  ["retention", "Retention"], ["ai", "AI data flow audit"], ["notice", "Privacy notice"], ["settings", "Settings & DPO"],
];
const today = () => new Date().toISOString().slice(0, 10);
const statusVariant = (st: string) => (st === "pass" ? "success" : st === "warn" ? "warning" : st === "fail" ? "danger" : "neutral");
const statusLabel: Record<string, string> = { pass: "Compliant", warn: "Attention", fail: "Gap", org: "Organisational" };

export function DataProtectionPage() {
  const [tab, setTab] = useState<Tab>("compliance");
  return (
    <div className={s.page}>
      <div className={s.toolbar} style={{ flexWrap: "wrap", gap: 6 }}>
        {TABS.map(([k, label]) => <Button key={k} size="sm" variant={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{label}</Button>)}
      </div>
      {tab === "compliance" && <Compliance />}
      {tab === "requests" && <Requests />}
      {tab === "breaches" && <Register path="breaches" title="Personal data breaches (s.23)" fields={BREACH} columns={["reference", "detected_at", "severity", "subjects_affected", "authority_notified_at", "status"]} />}
      {tab === "complaints" && <Register path="complaints" title="Complaints and inquiries (s.12(1)(f))" fields={COMPLAINT} columns={["reference", "received_on", "complainant", "status", "closed_on"]} />}
      {tab === "processors" && <Register path="processors" title="Processors and cross-border recipients (s.21, s.22, s.26)" fields={PROCESSOR} columns={["name", "service", "country", "cross_border", "contract_reference", "contract_expires_on", "is_active"]} />}
      {tab === "activities" && <Register path="activities" title="Catalogued records of processing (s.12(1)(a))" fields={ACTIVITY} columns={["name", "purpose", "legal_basis", "special_category", "retention"]} />}
      {tab === "dpia" && <Register path="dpia" title="Personal data protection impact assessments (s.24, s.25)" fields={DPIA} columns={["title", "assessed_on", "residual_risk", "dpo_consulted", "next_review_on", "status"]} />}
      {tab === "training" && <Training />}
      {tab === "retention" && <Retention />}
      {tab === "notice" && <Notice />}
      {tab === "settings" && <Settings />}
      {tab === "ai" && <AiAudit />}
    </div>
  );
}

// ── compliance check ──
function Compliance() {
  const [data, setData] = useState<Row | null>(null);
  const [error, setError] = useState("");
  useEffect(() => { api.get("/privacy/compliance").then((r) => setData(r.data)).catch((e) => setError(apiError(e))); }, []);
  if (error) return <div className={s.error}>{error}</div>;
  if (!data) return <p className={s.muted}>Checking…</p>;
  const pct = Math.round((data.summary.pass / data.summary.total) * 100);
  return (
    <>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap", margin: "8px 0 16px" }}>
        <Stat label="Overall" value={`${pct}%`} />
        <Stat label="Compliant" value={data.summary.pass} />
        <Stat label="Need attention" value={data.summary.warn} />
        <Stat label="Gaps" value={data.summary.fail} />
      </div>
      <p className={s.muted} style={{ marginBottom: 12 }}>{data.act}. Checked {formatDateTime(data.generated_at)}. “Organisational” items are duties of the pharmacy that software cannot complete by itself.</p>
      <div className={s.toolbar}>
        <div className={s.spacer} />
        <Button variant="secondary" onClick={() => exportCsv("pdpa-compliance.csv", [["Section", "Requirement", "Status", "Detail"], ...data.checks.map((c: Row) => [c.section, c.title, statusLabel[c.status], c.detail])])}>Export CSV</Button>
        <Button variant="secondary" onClick={() => window.print()}>Print</Button>
      </div>
      <Table<Row>
        columns={[
          { key: "section", header: "Section", render: (r) => <code style={{ fontSize: 12 }}>{r.section}</code> },
          { key: "title", header: "Requirement", render: (r) => <span className={s.strong}>{r.title}</span> },
          { key: "status", header: "Status", render: (r) => <Badge variant={statusVariant(r.status)}>{statusLabel[r.status]}</Badge> },
          { key: "detail", header: "Detail", render: (r) => <span style={{ fontSize: 13 }}>{r.detail}</span> },
        ]}
        data={data.checks} rowKey={(r) => r.section + r.title} emptyMessage="" />
    </>
  );
}
const Stat = ({ label, value }: { label: string; value: string | number }) => (
  <div style={{ background: "var(--color-surface-raised)", borderRadius: 10, padding: "12px 18px", minWidth: 140 }}>
    <div className={s.muted} style={{ fontSize: 12 }}>{label}</div><div style={{ fontSize: 26, fontWeight: 700 }}>{value}</div>
  </div>
);

// ── generic register (form fields drive both the table and the editor) ──
type Field = { k: string; label: string; type?: "text" | "date" | "datetime" | "number" | "bool" | "area" | "select"; options?: string[]; required?: boolean };
const BREACH: Field[] = [
  { k: "detected_at", label: "Detected at", type: "datetime", required: true }, { k: "occurred_at", label: "Occurred at", type: "datetime" },
  { k: "description", label: "What happened", type: "area", required: true }, { k: "data_categories", label: "Data affected", type: "area" },
  { k: "subjects_affected", label: "People affected", type: "number" }, { k: "severity", label: "Severity", type: "select", options: ["Low", "Medium", "High"] },
  { k: "containment_actions", label: "Containment actions", type: "area" }, { k: "contained_at", label: "Contained at", type: "datetime" },
  { k: "authority_notified_at", label: "Authority notified at", type: "datetime" }, { k: "subjects_notified_at", label: "People notified at", type: "datetime" },
  { k: "root_cause", label: "Root cause", type: "area" }, { k: "lessons", label: "Lessons / prevention", type: "area" },
  { k: "status", label: "Status", type: "select", options: ["Open", "Contained", "Closed"] },
];
const COMPLAINT: Field[] = [
  { k: "received_on", label: "Received on", type: "date", required: true }, { k: "complainant", label: "Complainant", required: true }, { k: "contact", label: "Contact" },
  { k: "details", label: "Details", type: "area", required: true }, { k: "status", label: "Status", type: "select", options: ["Open", "Investigating", "Closed"] },
  { k: "outcome", label: "Outcome", type: "area" }, { k: "closed_on", label: "Closed on", type: "date" },
];
const PROCESSOR: Field[] = [
  { k: "name", label: "Name", required: true }, { k: "service", label: "Service provided", type: "area", required: true }, { k: "country", label: "Where data is processed", required: true },
  { k: "data_categories", label: "Personal data shared", type: "area" }, { k: "cross_border", label: "Outside Sri Lanka", type: "bool" },
  { k: "contract_reference", label: "Contract / DPA / binding instrument reference (s.21(1)(b), s.26(2))", type: "area" }, { k: "safeguards", label: "Safeguards", type: "area" },
  { k: "contract_expires_on", label: "Contract expires", type: "date" }, { k: "last_reviewed_on", label: "Last reviewed", type: "date" }, { k: "is_active", label: "In use", type: "bool" },
];
const ACTIVITY: Field[] = [
  { k: "name", label: "Activity", required: true }, { k: "purpose", label: "Purpose (s.6)", type: "area", required: true }, { k: "legal_basis", label: "Legal basis (s.5, Sch. I/II)", type: "area", required: true },
  { k: "data_categories", label: "Data categories", type: "area", required: true }, { k: "data_subjects", label: "Data subjects", type: "area", required: true },
  { k: "special_category", label: "Special category (health, children…)", type: "bool" }, { k: "recipients", label: "Recipients", type: "area" },
  { k: "retention", label: "Retention (s.9)", type: "area" }, { k: "safeguards", label: "Safeguards (s.10)", type: "area" }, { k: "cross_border", label: "Cross-border (s.26)", type: "area" },
  { k: "sort_order", label: "Order", type: "number" },
];
const DPIA: Field[] = [
  { k: "title", label: "Title", required: true }, { k: "processing_description", label: "Processing described", type: "area", required: true },
  { k: "risks", label: "Risks of harm", type: "area", required: true }, { k: "mitigations", label: "Measures and safeguards (s.24(2), s.25)", type: "area", required: true },
  { k: "residual_risk", label: "Residual risk", type: "select", options: ["Low", "Medium", "High"] }, { k: "dpo_consulted", label: "DPO consulted (s.24(3))" },
  { k: "assessed_on", label: "Assessed on", type: "date", required: true }, { k: "next_review_on", label: "Next review (redo on any change, s.24(4))", type: "date" },
  { k: "status", label: "Status", type: "select", options: ["Draft", "Approved", "Superseded"] },
];

const show = (v: unknown, f?: Field) => v === null || v === undefined || v === "" ? "—" : typeof v === "boolean" ? (v ? "Yes" : "No") : f?.type === "datetime" ? formatDateTime(String(v)) : String(v);

function Register({ path, title, fields, columns }: { path: string; title: string; fields: Field[]; columns: string[] }) {
  const [rows, setRows] = useState<Row[]>([]);
  const [edit, setEdit] = useState<Row | null>(null);
  const [error, setError] = useState("");
  const load = () => api.get(`/privacy/${path}`).then((r) => setRows(r.data)).catch((e) => setError(apiError(e)));
  useEffect(() => { load(); }, [path]); // eslint-disable-line react-hooks/exhaustive-deps
  const byKey = Object.fromEntries(fields.map((f) => [f.k, f]));
  async function save(row: Row) {
    setError("");
    try {
      const body = Object.fromEntries(fields.map((f) => [f.k, row[f.k] === "" ? null : row[f.k]]));
      if (row.id) await api.patch(`/privacy/${path}/${row.id}`, body); else await api.post(`/privacy/${path}`, body);
      setEdit(null); load();
    } catch (e) { setError(apiError(e)); }
  }
  return (
    <>
      <div className={s.toolbar}>
        <h3 style={{ margin: 0 }}>{title}</h3>
        <div className={s.spacer} />
        <Button variant="secondary" onClick={() => exportCsv(`${path}.csv`, [fields.map((f) => f.label), ...rows.map((r) => fields.map((f) => r[f.k]))])}>Export CSV</Button>
        <Button onClick={() => setEdit({})}>+ Add</Button>
      </div>
      {error && <div className={s.error}>{error}</div>}
      <Table<Row>
        columns={[...columns.map((c) => ({ key: c, header: byKey[c]?.label ?? c.replace(/_/g, " "), render: (r: Row) => c === "status" || c === "severity" ? <Badge variant={/High|Open/.test(r[c]) ? "danger" : /Closed|Approved|Low/.test(r[c]) ? "success" : "warning"}>{r[c]}</Badge> : <span style={{ fontSize: 13 }}>{show(r[c], byKey[c])}</span> })),
          { key: "edit", header: "", render: (r: Row) => <Button size="sm" variant="ghost" onClick={() => setEdit(r)}>Open</Button> }]}
        data={rows} rowKey={(r) => r.id} emptyMessage="Nothing recorded yet." />
      <FormModal open={!!edit} title={edit?.id ? `Edit ${edit.reference ?? edit.name ?? edit.title ?? ""}` : `New entry`} fields={fields} initial={edit ?? {}} onClose={() => setEdit(null)} onSave={save} />
    </>
  );
}

function FormModal({ open, title, fields, initial, onClose, onSave }: { open: boolean; title: string; fields: Field[]; initial: Row; onClose: () => void; onSave: (r: Row) => void }) {
  const [row, setRow] = useState<Row>(initial);
  useEffect(() => { setRow(initial); }, [initial]);
  const set = (k: string, v: unknown) => setRow((r) => ({ ...r, [k]: v }));
  const dt = (v: unknown) => (v ? String(v).slice(0, 16) : "");
  return (
    <Modal open={open} onClose={onClose} title={title} size="lg">
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        {fields.map((f) => (
          <div key={f.k} style={{ gridColumn: f.type === "area" ? "1 / -1" : undefined }}>
            {f.type === "bool" ? (
              <label style={{ display: "flex", gap: 8, alignItems: "center", marginTop: 22 }}><input type="checkbox" checked={!!row[f.k]} onChange={(e) => set(f.k, e.target.checked)} /> {f.label}</label>
            ) : f.type === "select" ? (
              <div className={s.field}><span className={s.fieldLabel}>{f.label}</span>
                <select className={s.select} value={row[f.k] ?? ""} onChange={(e) => set(f.k, e.target.value)}><option value="">—</option>{f.options!.map((o) => <option key={o}>{o}</option>)}</select></div>
            ) : f.type === "area" ? (
              <div className={s.field}><span className={s.fieldLabel}>{f.label}{f.required ? " *" : ""}</span>
                <textarea className={s.select} style={{ minHeight: 70, width: "100%" }} value={row[f.k] ?? ""} onChange={(e) => set(f.k, e.target.value)} /></div>
            ) : (
              <Input label={f.label + (f.required ? " *" : "")} type={f.type === "datetime" ? "datetime-local" : f.type ?? "text"}
                value={f.type === "datetime" ? dt(row[f.k]) : row[f.k] ?? ""}
                onChange={(e) => set(f.k, f.type === "number" ? (e.target.value === "" ? null : Number(e.target.value)) : f.type === "datetime" ? (e.target.value ? new Date(e.target.value).toISOString() : null) : e.target.value)} />
            )}
          </div>
        ))}
      </div>
      <div className={s.toolbar} style={{ marginTop: 16 }}><div className={s.spacer} /><Button variant="secondary" onClick={onClose}>Cancel</Button><Button onClick={() => onSave(row)}>Save</Button></div>
    </Modal>
  );
}

// ── data subject requests ──
function Requests() {
  const [rows, setRows] = useState<Row[]>([]);
  const [meta, setMeta] = useState<Row>({ request_types: {}, refusal_grounds: {}, capacities: [] });
  const [customers, setCustomers] = useState<Row[]>([]);
  const [create, setCreate] = useState<Row | null>(null);
  const [act, setAct] = useState<{ r: Row; mode: "decide" | "extend" } | null>(null);
  const [form, setForm] = useState<Row>({});
  const [error, setError] = useState("");
  const load = () => api.get("/privacy/requests").then((r) => setRows(r.data)).catch((e) => setError(apiError(e)));
  useEffect(() => { load(); api.get("/privacy/meta").then((r) => setMeta(r.data)); api.get("/customers").then((r) => setCustomers(r.data)).catch(() => {}); }, []);
  const go = async (fn: () => Promise<unknown>) => { setError(""); try { await fn(); setCreate(null); setAct(null); setForm({}); load(); } catch (e) { setError(apiError(e)); } };
  async function exportFor(id: number) {
    try {
      const r = await api.get(`/privacy/customers/${id}/export`);
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify(r.data, null, 2)], { type: "application/json" }));
      a.download = `personal-data-customer-${id}.json`; a.click();
    } catch (e) { setError(apiError(e)); }
  }
  const sel = (k: string, opts: [string, string][], label: string) => (
    <div className={s.field}><span className={s.fieldLabel}>{label}</span>
      <select className={s.select} value={form[k] ?? ""} onChange={(e) => setForm({ ...form, [k]: e.target.value })}><option value="">—</option>{opts.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
  );
  return (
    <>
      <div className={s.toolbar}>
        <h3 style={{ margin: 0 }}>Data subject requests (Part II, s.17)</h3>
        <span className={s.muted}>Answer within one month; extend up to three months only with reasons, telling the person before the month ends. Requests are free.</span>
        <div className={s.spacer} />
        <Button onClick={() => { setForm({ received_on: today(), requester_capacity: "self" }); setCreate({}); }}>+ New request</Button>
      </div>
      {error && <div className={s.error}>{error}</div>}
      <Table<Row>
        columns={[
          { key: "reference", header: "Ref", render: (r) => <span className={s.strong}>{r.reference}</span> },
          { key: "request_type", header: "Type", render: (r) => meta.request_types[r.request_type] ?? r.request_type },
          { key: "subject_name", header: "Data subject" },
          { key: "received_on", header: "Received" },
          { key: "deadline", header: "Deadline", render: (r) => <span style={{ color: r.overdue ? "var(--color-danger)" : undefined, fontWeight: r.overdue ? 700 : undefined }}>{r.deadline}{r.overdue ? " (overdue)" : ""}</span> },
          { key: "status", header: "Status", render: (r) => <Badge variant={r.status === "Refused" ? "danger" : ["Granted", "PartlyGranted"].includes(r.status) ? "success" : r.overdue ? "danger" : "warning"}>{r.status}</Badge> },
          { key: "act", header: "", render: (r) => (
            <div style={{ display: "flex", gap: 4 }}>
              {r.customer_id && <Button size="sm" variant="ghost" onClick={() => exportFor(r.customer_id)}>Export data</Button>}
              {["Open", "Extended"].includes(r.status) && <Button size="sm" variant="ghost" onClick={() => { setForm({ extension_notified_on: today() }); setAct({ r, mode: "extend" }); }}>Extend</Button>}
              {["Open", "Extended"].includes(r.status) && <Button size="sm" onClick={() => { setForm({ responded_on: today(), response_method: "written" }); setAct({ r, mode: "decide" }); }}>Decide</Button>}
            </div>) },
        ]}
        data={rows} rowKey={(r) => r.id} emptyMessage="No requests recorded." />

      <Modal open={!!create} onClose={() => setCreate(null)} title="New data subject request" size="lg">
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
          {sel("request_type", Object.entries(meta.request_types) as [string, string][], "Request *")}
          <Input label="Received on *" type="date" value={form.received_on ?? ""} onChange={(e) => setForm({ ...form, received_on: e.target.value })} />
          <div className={s.field}><span className={s.fieldLabel}>Linked patient record</span>
            <select className={s.select} value={form.customer_id ?? ""} onChange={(e) => { const c = customers.find((x) => String(x.id) === e.target.value); setForm({ ...form, customer_id: e.target.value ? Number(e.target.value) : null, subject_name: form.subject_name || c?.name, subject_contact: form.subject_contact || c?.contact_number }); }}>
              <option value="">— not a patient / not found —</option>{customers.filter((c) => !c.anonymised_at).map((c) => <option key={c.id} value={c.id}>{c.name} · {c.contact_number}</option>)}</select></div>
          <Input label="Data subject name *" value={form.subject_name ?? ""} onChange={(e) => setForm({ ...form, subject_name: e.target.value })} />
          <Input label="Contact for the reply" value={form.subject_contact ?? ""} onChange={(e) => setForm({ ...form, subject_contact: e.target.value })} />
          {sel("requester_capacity", (meta.capacities as string[]).map((c) => [c, c.replace(/_/g, " ")]), "Made by (s.17(5))")}
          {form.requester_capacity && form.requester_capacity !== "self" && <Input label="Name of person acting for them *" value={form.requester_name ?? ""} onChange={(e) => setForm({ ...form, requester_name: e.target.value })} />}
          <Input label="Identity checked by / how" value={form.identity_verified_by ?? ""} onChange={(e) => setForm({ ...form, identity_verified_by: e.target.value })} />
          <div style={{ gridColumn: "1 / -1" }} className={s.field}><span className={s.fieldLabel}>Details</span>
            <textarea className={s.select} style={{ minHeight: 70, width: "100%" }} value={form.details ?? ""} onChange={(e) => setForm({ ...form, details: e.target.value })} /></div>
        </div>
        <div className={s.toolbar} style={{ marginTop: 16 }}><div className={s.spacer} /><Button onClick={() => go(() => api.post("/privacy/requests", form))}>Save</Button></div>
      </Modal>

      <Modal open={!!act} onClose={() => setAct(null)} title={act ? `${act.r.reference}: ${act.mode === "extend" ? "extend the deadline" : "decision"}` : ""} size="lg">
        {act?.mode === "extend" && (
          <div style={{ display: "grid", gap: 12 }}>
            <Input label="New deadline (max. 3 months from receipt)" type="date" value={form.extended_to ?? ""} onChange={(e) => setForm({ ...form, extended_to: e.target.value })} />
            <Input label="Date the person was told" type="date" value={form.extension_notified_on ?? ""} onChange={(e) => setForm({ ...form, extension_notified_on: e.target.value })} />
            <div className={s.field}><span className={s.fieldLabel}>Reason for the extension *</span><textarea className={s.select} style={{ minHeight: 60 }} value={form.extension_reason ?? ""} onChange={(e) => setForm({ ...form, extension_reason: e.target.value })} /></div>
            <div className={s.toolbar}><div className={s.spacer} /><Button onClick={() => go(() => api.post(`/privacy/requests/${act.r.id}/extend`, form))}>Extend</Button></div>
          </div>
        )}
        {act?.mode === "decide" && (
          <div style={{ display: "grid", gap: 12 }}>
            {sel("status", [["Granted", "Granted"], ["PartlyGranted", "Partly granted"], ["Refused", "Refused"], ["Withdrawn", "Withdrawn by the person"]], "Decision *")}
            {form.status === "Granted" && act.r.customer_id && act.r.request_type === "erase" && <div className={s.error}>Granting an erasure anonymises this patient and permanently shreds their prescription scans. This cannot be undone.</div>}
            {(form.status === "Refused" || form.status === "PartlyGranted") && (<>
              {sel("refusal_ground", Object.entries(meta.refusal_grounds) as [string, string][], "Ground for refusal (s.17(2)) *")}
              <label style={{ display: "flex", gap: 8 }}><input type="checkbox" checked={!!form.appeal_right_informed} onChange={(e) => setForm({ ...form, appeal_right_informed: e.target.checked })} /> The person was told they can appeal to the Data Protection Authority (s.17(1C))</label>
            </>)}
            <div className={s.field}><span className={s.fieldLabel}>Reasons / what was done (sent in writing, s.11(b))</span><textarea className={s.select} style={{ minHeight: 70 }} value={form.decision_reason ?? ""} onChange={(e) => setForm({ ...form, decision_reason: e.target.value })} /></div>
            <Input label="Reply sent on" type="date" value={form.responded_on ?? ""} onChange={(e) => setForm({ ...form, responded_on: e.target.value })} />
            <div className={s.toolbar}><div className={s.spacer} /><Button onClick={() => go(() => api.post(`/privacy/requests/${act.r.id}/decide`, form))}>Save decision</Button></div>
          </div>
        )}
      </Modal>
    </>
  );
}

// ── staff training ──
function Training() {
  const [rows, setRows] = useState<Row[]>([]);
  const [users, setUsers] = useState<Row[]>([]);
  const [form, setForm] = useState<Row>({ completed_on: today(), topic: "PDPA awareness and confidentiality", confidentiality_signed: true });
  const [error, setError] = useState("");
  const load = () => api.get("/privacy/training").then((r) => setRows(r.data)).catch((e) => setError(apiError(e)));
  useEffect(() => { load(); api.get("/users").then((r) => setUsers(r.data)); }, []);
  const name = (id: number) => users.find((u) => u.id === id)?.name ?? `#${id}`;
  const untrained = users.filter((u) => u.is_active && !rows.some((r) => r.user_id === u.id));
  return (
    <>
      <h3>Staff awareness and training (s.12, DPA Circular 01/2026 Annexure 1)</h3>
      {untrained.length > 0 && <div className={s.error}>Not yet trained: {untrained.map((u) => u.name).join(", ")}</div>}
      {error && <div className={s.error}>{error}</div>}
      <div className={s.toolbar} style={{ alignItems: "flex-end" }}>
        <div className={s.field}><span className={s.fieldLabel}>Staff member</span>
          <select className={s.select} value={form.user_id ?? ""} onChange={(e) => setForm({ ...form, user_id: Number(e.target.value) })}><option value="">—</option>{users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
        <Input label="Topic" value={form.topic} onChange={(e) => setForm({ ...form, topic: e.target.value })} />
        <Input label="Completed on" type="date" value={form.completed_on} onChange={(e) => setForm({ ...form, completed_on: e.target.value })} />
        <label style={{ display: "flex", gap: 6, alignItems: "center" }}><input type="checkbox" checked={!!form.confidentiality_signed} onChange={(e) => setForm({ ...form, confidentiality_signed: e.target.checked })} /> Confidentiality declaration signed</label>
        <Button onClick={async () => { setError(""); try { await api.post("/privacy/training", form); load(); } catch (e) { setError(apiError(e)); } }}>Record</Button>
      </div>
      <Table<Row> columns={[{ key: "user", header: "Staff", render: (r) => name(r.user_id) }, { key: "topic", header: "Topic" }, { key: "completed_on", header: "Completed" }, { key: "confidentiality_signed", header: "Confidentiality", render: (r) => (r.confidentiality_signed ? "Signed" : "—") }]}
        data={rows} rowKey={(r) => r.id} emptyMessage="No training recorded." />
    </>
  );
}

// ── AI data flow audit (tamper-evident ledger of everything sent to outside AI services) ──
function AiAudit() {
  const [data, setData] = useState<{ rows: Row[]; totals: Record<string, number> } | null>(null);
  const [mode, setMode] = useState("");
  const [verify, setVerify] = useState<Row | null>(null);
  const [open, setOpen] = useState<Row | null>(null);
  const [error, setError] = useState("");
  const load = () => api.get("/privacy/ai-ledger", { params: { mode: mode || undefined, take: 500 } }).then((r) => setData(r.data)).catch((e) => setError(apiError(e)));
  useEffect(() => { load(); }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps
  const t = data?.totals ?? {};
  const removed = (r: Row) => Object.values((r.redactions ?? {}) as Record<string, number>).reduce((a, b) => a + b, 0);
  return (
    <>
      <h3>AI data flow audit (s.10, s.12, s.26)</h3>
      <p className={s.muted}>Every request sent to an outside AI service is recorded here with a SHA-256 fingerprint of the exact bytes sent.
        Each entry is chained to the one before it, so changing or deleting any entry is detected by “Verify ledger”.
        In private mode the exact text that left the server is stored, so you can see that it held no photo and no personal details.</p>
      <div className={s.toolbar}>
        <span>Private (text only): <b>{t.private ?? 0}</b></span>
        <span>Photo mode: <b>{t.photo ?? 0}</b></span>
        <span>Supplier invoices: <b>{t.document ?? 0}</b></span>
        <select className={s.select} value={mode} onChange={(e) => setMode(e.target.value)}>
          <option value="">All</option><option value="private">Private</option><option value="photo">Photo</option><option value="document">Invoices</option>
        </select>
        <Button onClick={async () => { setError(""); try { setVerify((await api.get("/privacy/ai-ledger/verify")).data); } catch (e) { setError(apiError(e)); } }}>Verify ledger</Button>
        <Button variant="secondary" onClick={() => exportCsv("ai-data-flow.csv", [["id", "sent", "staff", "purpose", "mode", "provider", "model", "photos", "bytes", "payload_sha256", "legal_basis", "removed", "outcome", "entry_hash", "prev_hash"],
          ...(data?.rows ?? []).map((r) => [r.id, r.created_iso, r.username, r.purpose, r.mode, r.provider, r.model, r.image_count, r.payload_bytes, r.payload_sha256, r.legal_basis, JSON.stringify(r.redactions ?? {}), r.outcome, r.entry_hash, r.prev_hash])])}>Export CSV</Button>
      </div>
      {verify && (verify.ok
        ? <div style={{ color: "var(--color-success)", margin: "6px 0" }}>✔ Ledger verified: {verify.checked} entries, none changed or removed. Latest hash {String(verify.head).slice(0, 16)}… (recorded in the audit log)</div>
        : <div className={s.error}>✖ Ledger check FAILED at entry #{verify.broken_at}: {verify.reason}</div>)}
      {error && <div className={s.error}>{error}</div>}
      <Table<Row> columns={[
        { key: "id", header: "#" },
        { key: "created_iso", header: "Sent", render: (r) => formatDateTime(r.created_iso) },
        { key: "username", header: "Staff" },
        { key: "purpose", header: "Purpose" },
        { key: "mode", header: "Mode", render: (r) => <Badge variant={r.mode === "private" ? "success" : r.mode === "photo" ? "warning" : "neutral"}>{r.mode}</Badge> },
        { key: "provider", header: "Provider / model", render: (r) => `${r.provider} · ${r.model}` },
        { key: "image_count", header: "Photos sent" },
        { key: "redactions", header: "Removed", render: (r) => (r.mode === "private" ? removed(r) : "—") },
        { key: "outcome", header: "Outcome" },
        { key: "payload_sha256", header: "Fingerprint", render: (r) => <code title={r.payload_sha256}>{String(r.payload_sha256).slice(0, 12)}…</code> },
        { key: "view", header: "", render: (r) => <Button size="sm" variant="secondary" onClick={() => setOpen(r)}>Details</Button> },
      ]} data={data?.rows ?? []} rowKey={(r) => r.id} emptyMessage="Nothing has been sent to an AI service yet." />
      <Modal open={!!open} onClose={() => setOpen(null)} title={`AI request #${open?.id}`}>
        {open && <div style={{ fontSize: 13, display: "grid", gap: 6 }}>
          <div><b>Endpoint:</b> {open.endpoint}</div>
          <div><b>Legal basis:</b> {open.legal_basis ?? "—"}</div>
          <div><b>Bytes sent:</b> {open.payload_bytes} · <b>Photos:</b> {open.image_count}</div>
          <div><b>Payload SHA-256:</b> <code>{open.payload_sha256}</code></div>
          <div><b>Response SHA-256:</b> <code>{open.response_sha256 ?? "—"}</code></div>
          <div><b>Entry hash:</b> <code>{open.entry_hash}</code><br /><b>Previous:</b> <code>{open.prev_hash}</code></div>
          {open.redactions && <div><b>Removed before sending:</b> {Object.entries(open.redactions).map(([k, v]) => `${k} × ${v}`).join(", ")}</div>}
          {open.sent_text && <div><b>Exact text sent (no photo):</b><pre style={{ whiteSpace: "pre-wrap", maxHeight: 260, overflow: "auto", background: "var(--color-surface-raised, #f6f6f6)", padding: 8 }}>{String(open.sent_text).split("OCR TEXT:").pop()}</pre></div>}
        </div>}
      </Modal>
    </>
  );
}

// ── retention ──
function Retention() {
  const [data, setData] = useState<Row | null>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const load = () => api.get("/privacy/retention").then((r) => setData(r.data)).catch((e) => setError(apiError(e)));
  useEffect(() => { load(); }, []);
  async function run() {
    if (!window.confirm(`Anonymise ${data?.rows.length ?? 0} patient(s) and shred their scans? This cannot be undone.`)) return;
    try { const r = await api.post("/privacy/retention/run"); setMsg(`Done: ${r.data.customers_anonymised} patient(s) anonymised, ${r.data.ocr_files_removed} AI photo(s) and ${r.data.audit_rows_removed} old audit row(s) removed.`); load(); }
    catch (e) { setError(apiError(e)); }
  }
  return (
    <>
      <h3>Retention (s.9)</h3>
      <p className={s.muted}>Patients with no activity for {data?.years ?? "…"} years (since {data?.cutoff ?? "…"}) should be anonymised. AI reading photos and old audit entries are cleared automatically every day.</p>
      {msg && <div style={{ color: "var(--color-success)", margin: "8px 0" }}>{msg}</div>}
      {error && <div className={s.error}>{error}</div>}
      <div className={s.toolbar}><div className={s.spacer} /><Button variant="danger" disabled={!data?.rows.length} onClick={run}>Anonymise all due</Button></div>
      <Table<Row> columns={[{ key: "id", header: "#" }, { key: "name", header: "Patient" }, { key: "last_activity", header: "Last activity", render: (r) => formatDateTime(r.last_activity) }]}
        data={data?.rows ?? []} rowKey={(r) => r.id} emptyMessage="No patient is past the retention period." />
    </>
  );
}

// ── privacy notice ──
function Notice() {
  const [n, setN] = useState<Row | null>(null);
  useEffect(() => { api.get("/privacy/notice").then((r) => setN(r.data)); }, []);
  if (!n) return <p className={s.muted}>Loading…</p>;
  return (
    <div style={{ maxWidth: 820 }}>
      <div className={s.toolbar}><h3 style={{ margin: 0 }}>Privacy notice for patients (Schedule V) · version {n.version}</h3><div className={s.spacer} /><Button variant="secondary" onClick={() => window.print()}>Print for the counter</Button></div>
      <p className={s.muted}>Shown in the POS when a patient is registered. Display a printed copy at the counter too.</p>
      {n.lines.map((l: Row) => <div key={l.item} style={{ margin: "10px 0" }}><div className={s.strong}>{l.item}</div><div>{l.text}</div></div>)}
      {n.extra && <p>{n.extra}</p>}
    </div>
  );
}

// ── settings & DPO ──
function Settings() {
  const [row, setRow] = useState<Row | null>(null);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const isAdmin = normalizeRole(useAuthStore((st) => st.user?.user_type)) === "systemadministrator";
  useEffect(() => { api.get("/privacy/settings").then((r) => setRow(r.data)).catch((e) => setError(apiError(e))); }, []);
  if (!row) return error ? <div className={s.error}>{error}</div> : <p className={s.muted}>Loading…</p>;
  const set = (k: string, v: unknown) => setRow({ ...row, [k]: v });
  const txt = (k: string, label: string, type = "text") => <Input label={label} type={type} value={row[k] ?? ""} disabled={!isAdmin} onChange={(e) => set(k, type === "number" ? Number(e.target.value) : e.target.value)} />;
  async function save() {
    setError(""); setMsg("");
    try { const r = await api.put("/privacy/settings", row); setRow(r.data); setMsg("Saved."); } catch (e) { setError(apiError(e)); }
  }
  return (
    <div style={{ maxWidth: 900 }}>
      {!isAdmin && <p className={s.muted}>Only a System Administrator can change these settings.</p>}
      <h3>Controller (Schedule V(a))</h3>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        {txt("controller_name", "Pharmacy / company name")}{txt("controller_registration", "Business registration no.")}
        {txt("controller_address", "Address")}{txt("controller_phone", "Phone")}{txt("controller_email", "Email")}
      </div>
      <h3>Data Protection Officer (s.20)</h3>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        {txt("dpo_name", "DPO name")}{txt("dpo_email", "DPO email")}{txt("dpo_phone", "DPO phone")}
        {txt("dpo_reported_to_authority_on", "Details sent to the Authority on (s.20(4))", "date")}
        <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" disabled={!isAdmin} checked={!!row.dpo_outsourced} onChange={(e) => set("dpo_outsourced", e.target.checked)} /> DPO is an outside provider (allowed by the 2025 amendment)</label>
      </div>
      <h3>Retention (s.9)</h3>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 12 }}>
        {txt("customer_retention_years", "Patient records (years after last visit)", "number")}{txt("ocr_image_retention_days", "AI reading photos (days)", "number")}{txt("audit_retention_years", "Audit log (years)", "number")}
      </div>
      <h3>AI reading outside Sri Lanka (s.26)</h3>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" disabled={!isAdmin} checked={!!row.ai_cross_border_enabled} onChange={(e) => set("ai_cross_border_enabled", e.target.checked)} /> Allow for all patients under a binding instrument (otherwise each patient must consent per scan)</label>
      <div className={s.field} style={{ marginTop: 8 }}><span className={s.fieldLabel}>Binding instrument adopted with the AI provider (contract clauses / DPA reference)</span>
        <textarea className={s.select} disabled={!isAdmin} style={{ minHeight: 60, width: "100%" }} value={row.ai_cross_border_instrument ?? ""} onChange={(e) => set("ai_cross_border_instrument", e.target.value)} /></div>
      <h3>AI provider terms (photo mode)</h3>
      <p className={s.muted}>Prescriptions are read privately by default (only anonymous text is sent). Photo mode, for handwriting our server cannot read, sends the photo itself.
        Turn it on only after moving the Google key to a paid (billing-enabled) project whose terms say the data is not used for training and not kept, e.g. Vertex AI with zero data retention.</p>
      <label style={{ display: "flex", gap: 8, alignItems: "center" }}><input type="checkbox" disabled={!isAdmin} checked={!!row.ai_provider_zdr_confirmed} onChange={(e) => set("ai_provider_zdr_confirmed", e.target.checked)} /> Paid account confirmed: the provider does not train on or keep our data (allows photo mode)</label>
      <div className={s.field} style={{ marginTop: 8 }}><span className={s.fieldLabel}>Reference to those terms (project ID, agreement name/date, zero-retention setting)</span>
        <textarea className={s.select} disabled={!isAdmin} style={{ minHeight: 50, width: "100%" }} value={row.ai_provider_terms_reference ?? ""} onChange={(e) => set("ai_provider_terms_reference", e.target.value)} /></div>
      <h3>Programme</h3>
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 12 }}>
        {txt("programme_last_reviewed_on", "Programme last reviewed by management (s.12(1)(g))", "date")}
      </div>
      <div className={s.field} style={{ marginTop: 8 }}><span className={s.fieldLabel}>Extra text for the privacy notice</span>
        <textarea className={s.select} disabled={!isAdmin} style={{ minHeight: 60, width: "100%" }} value={row.notice_extra ?? ""} onChange={(e) => set("notice_extra", e.target.value)} /></div>
      <p className={s.muted}>Changing anything shown in the notice creates a new notice version; returning patients are then shown it again.</p>
      {msg && <div style={{ color: "var(--color-success)" }}>{msg}</div>}
      {error && <div className={s.error}>{error}</div>}
      {isAdmin && <div className={s.toolbar}><div className={s.spacer} /><Button onClick={save}>Save settings</Button></div>}
    </div>
  );
}
