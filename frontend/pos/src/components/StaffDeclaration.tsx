/** PDPA: yearly staff confidentiality declaration and staff privacy notice, shown at sign-in until signed. */
import { useEffect, useState } from "react";
import api from "../services/api";

type Decl = { text: string[]; signed_on: string | null; due: boolean };

export function StaffDeclaration() {
  const [d, setD] = useState<Decl | null>(null);
  const [agree, setAgree] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => { api.get<Decl>("/privacy/my-declaration").then((r) => setD(r.data)).catch(() => {}); }, []);
  if (!d?.due) return null;
  const sign = async () => {
    try { await api.post("/privacy/my-declaration", { agree }); setD({ ...d, due: false }); }
    catch { setErr("Could not save. Try again."); }
  };
  return (
    <div style={{ position: "fixed", inset: 0, background: "rgba(0,0,0,.45)", zIndex: 1000, display: "flex", alignItems: "center", justifyContent: "center" }}>
      <div style={{ background: "var(--color-surface, #fff)", color: "inherit", maxWidth: 560, width: "92%", borderRadius: 10, padding: 20, boxShadow: "0 10px 30px rgba(0,0,0,.25)" }}>
        <h3 style={{ marginTop: 0 }}>Data protection declaration</h3>
        <p style={{ fontSize: 13, opacity: 0.8 }}>Required once a year under the Personal Data Protection Act, No. 9 of 2022.</p>
        <ol style={{ fontSize: 13, paddingLeft: 18 }}>{d.text.map((t, i) => <li key={i} style={{ marginBottom: 6 }}>{t}</li>)}</ol>
        <label style={{ display: "flex", gap: 8, fontSize: 13, margin: "10px 0" }}>
          <input type="checkbox" checked={agree} onChange={(e) => setAgree(e.target.checked)} /> I have read and agree to this declaration.
        </label>
        {err && <div style={{ color: "#c00", fontSize: 13 }}>{err}</div>}
        <button disabled={!agree} onClick={sign} style={{ padding: "8px 16px", borderRadius: 6 }}>Sign and continue</button>
      </div>
    </div>
  );
}
