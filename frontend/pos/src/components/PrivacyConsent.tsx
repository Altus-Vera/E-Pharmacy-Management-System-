/**
 * PDPA at the till: the Schedule V privacy notice, optional marketing consent (Schedule III / s.27),
 * and parent/guardian details for a child under 16 (s.56, Schedule II(a)).
 */
import { useEffect, useState } from "react";
import api from "../services/api";

export interface PrivacyFields {
  privacy_notice_given: boolean;
  marketing_consent: boolean;
  guardian_name: string;
  guardian_relationship: string;
  guardian_contact: string;
  guardian_consent: boolean;
}
export const emptyPrivacy: PrivacyFields = { privacy_notice_given: false, marketing_consent: false, guardian_name: "", guardian_relationship: "", guardian_contact: "", guardian_consent: false };
export const isUnder16 = (dob?: string | null) => !!dob && (Date.now() - new Date(dob).getTime()) / (365.25 * 86400000) < 16;

/** Returns an error message, or null when the patient can be saved. */
export function privacyProblem(p: PrivacyFields, dob?: string | null): string | null {
  if (!p.privacy_notice_given) return "Show the patient the privacy notice and tick the box (PDPA).";
  if (isUnder16(dob) && !p.guardian_name.trim()) return "This patient is under 16: enter the parent's or guardian's name.";
  return null;
}

type Notice = { version: number; lines: { item: string; text: string }[] };

export function PrivacyConsent({ value, onChange, dob }: { value: PrivacyFields; onChange: (v: PrivacyFields) => void; dob?: string | null }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => { api.get<Notice>("/privacy/notice").then((r) => setNotice(r.data)).catch(() => {}); }, []);
  const set = (k: keyof PrivacyFields, v: unknown) => onChange({ ...value, [k]: v });
  const box: React.CSSProperties = { display: "flex", gap: 8, alignItems: "flex-start", fontSize: 13, margin: "4px 0" };
  const input: React.CSSProperties = { width: "100%", padding: "6px 8px", border: "1px solid var(--color-border, #ccc)", borderRadius: 6 };
  return (
    <div style={{ gridColumn: "1 / -1", borderTop: "1px solid var(--color-border, #ddd)", paddingTop: 8, marginTop: 4 }}>
      {isUnder16(dob) && (
        <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr 1fr", gap: 8, marginBottom: 8 }}>
          <div style={{ gridColumn: "1 / -1", fontWeight: 600, fontSize: 13 }}>Patient is under 16: parent / guardian details</div>
          <input style={input} placeholder="Parent / guardian name *" value={value.guardian_name} onChange={(e) => set("guardian_name", e.target.value)} />
          <input style={input} placeholder="Relationship" value={value.guardian_relationship} onChange={(e) => set("guardian_relationship", e.target.value)} />
          <input style={input} placeholder="Guardian phone" value={value.guardian_contact} onChange={(e) => set("guardian_contact", e.target.value)} />
          <label style={box}><input type="checkbox" checked={value.guardian_consent} onChange={(e) => set("guardian_consent", e.target.checked)} /> Parent/guardian agreed on the child's behalf</label>
        </div>
      )}
      <label style={box}>
        <input type="checkbox" checked={value.privacy_notice_given} onChange={(e) => set("privacy_notice_given", e.target.checked)} />
        <span>Patient was told how their data is used (privacy notice{notice ? ` v${notice.version}` : ""}) * · <a href="#" onClick={(e) => { e.preventDefault(); setOpen(!open); }}>{open ? "hide" : "read notice"}</a></span>
      </label>
      {open && notice && (
        <div style={{ maxHeight: 220, overflow: "auto", fontSize: 12, background: "var(--color-surface-raised, #f6f6f6)", padding: 8, borderRadius: 6, margin: "4px 0" }}>
          {notice.lines.map((l) => <div key={l.item} style={{ marginBottom: 6 }}><b>{l.item}</b> {l.text}</div>)}
        </div>
      )}
      <label style={box}>
        <input type="checkbox" checked={value.marketing_consent} onChange={(e) => set("marketing_consent", e.target.checked)} />
        <span>Agrees to receive offers and reminders (optional, can be withdrawn any time)</span>
      </label>
    </div>
  );
}
