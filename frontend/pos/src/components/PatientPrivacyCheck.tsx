/**
 * PDPA for existing patients: if a linked patient was never given the current privacy notice (s.11, Sch. V item 2),
 * or is under 16 without parent/guardian details (Sch. II(a)), ask for it at the till and record it.
 */
import { useEffect, useState } from "react";
import api from "../services/api";
import type { Customer } from "../types";
import { PrivacyConsent, emptyPrivacy, privacyProblem, isUnder16, type PrivacyFields } from "./PrivacyConsent";

let noticeVersion: number | null = null;

export function PatientPrivacyCheck({ customer, onUpdated }: { customer: Customer; onUpdated: (c: Customer) => void }) {
  const [ver, setVer] = useState<number | null>(noticeVersion);
  const [open, setOpen] = useState(false);
  const [p, setP] = useState<PrivacyFields>(emptyPrivacy);
  const [err, setErr] = useState("");
  useEffect(() => { if (ver === null) api.get<{ version: number }>("/privacy/notice").then((r) => { noticeVersion = r.data.version; setVer(r.data.version); }).catch(() => {}); }, [ver]);
  useEffect(() => {
    setOpen(false); setErr("");
    setP({ ...emptyPrivacy, marketing_consent: !!customer.marketing_consent, guardian_name: customer.guardian_name ?? "", guardian_relationship: customer.guardian_relationship ?? "", guardian_contact: customer.guardian_contact ?? "" });
  }, [customer.id]);
  if (ver === null) return null;
  const needNotice = !customer.privacy_notice_given_at || (customer.privacy_notice_version ?? 0) < ver;
  const needGuardian = isUnder16(customer.dob) && !customer.guardian_name;
  if (!needNotice && !needGuardian) return null;
  const save = async () => {
    const problem = privacyProblem(p, customer.dob);
    if (problem) { setErr(problem); return; }
    try {
      const r = await api.patch<Customer>(`/customers/${customer.id}`, { ...p, guardian_name: p.guardian_name || undefined });
      onUpdated(r.data); setOpen(false);
    } catch (e: any) { setErr(e?.response?.data?.detail ?? e?.response?.data?.message ?? "Could not save."); }
  };
  const msg = [needNotice && (customer.privacy_notice_given_at ? "the privacy notice has changed since the patient last saw it" : "no record that the patient was given the privacy notice"), needGuardian && "patient is under 16 with no parent/guardian details"].filter(Boolean).join("; ");
  return (
    <div style={{ background: "#fff7e0", border: "1px solid #f0c36d", color: "#5a4300", borderRadius: 8, padding: "6px 10px", margin: "6px 0", fontSize: 13 }}>
      <b>Data protection:</b> {msg}. <a href="#" onClick={(e) => { e.preventDefault(); setOpen(!open); }}>{open ? "hide" : "record now"}</a>
      {open && (
        <div style={{ display: "grid", gap: 6 }}>
          <PrivacyConsent value={p} onChange={setP} dob={customer.dob} />
          {err && <div style={{ color: "#c00" }}>{err}</div>}
          <div><button onClick={save} style={{ padding: "4px 12px" }}>Save</button></div>
        </div>
      )}
    </div>
  );
}
