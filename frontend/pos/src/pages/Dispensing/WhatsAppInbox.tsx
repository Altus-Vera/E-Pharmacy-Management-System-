/**
 * WhatsApp prescription inbox: photos customers sent to the pharmacy's WhatsApp Business number.
 * "Read prescription" opens the scan window with the photos and message text already filled in.
 */
import { useEffect, useRef, useState } from "react";
import api from "../../services/api";
import { Modal } from "../../components/ui/Modal";
import { Button } from "../../components/ui/Button";

export interface InboxItem {
  id: number; from_phone: string; profile_name: string | null; customer_id: number | null; customer_name: string | null;
  status: string; first_at: string; last_at: string; simulated: boolean;
  texts: string[]; media: { message_id: number; mime: string | null }[]; replies: { body: string; status: string; at: string }[];
}

const apiError = (e: unknown) => (e as { response?: { data?: { detail?: string } } })?.response?.data?.detail ?? "Request failed";
const when = (s: string) => new Date(s).toLocaleString(undefined, { dateStyle: "short", timeStyle: "short" });

/** Count of new WhatsApp prescriptions, refreshed every 30 seconds. */
export function useWhatsAppCount(): number {
  const [n, setN] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => api.get<{ new: number }>("/whatsapp/inbox/count").then((r) => alive && setN(r.data.new)).catch(() => {});
    load();
    const t = setInterval(load, 30_000);
    return () => { alive = false; clearInterval(t); };
  }, []);
  return n;
}

/** Downloads an item's photos (through the API, decrypted, logged) as File objects for the scan window. */
export async function itemFiles(item: InboxItem): Promise<File[]> {
  const out: File[] = [];
  for (const m of item.media.slice(0, 4)) {
    if (m.mime === "application/pdf") continue;           // the scan window reads photos only
    const r = await api.get<Blob>(`/whatsapp/inbox/${item.id}/media/${m.message_id}`, { responseType: "blob" });
    out.push(new File([r.data], `whatsapp-${item.id}-${m.message_id}.${(m.mime ?? "image/jpeg").split("/")[1]}`, { type: m.mime ?? "image/jpeg" }));
  }
  return out;
}

export function WhatsAppInboxModal({ open, onClose, onRead }: { open: boolean; onClose: () => void; onRead: (item: InboxItem) => void }) {
  const [items, setItems] = useState<InboxItem[]>([]);
  const [status, setStatus] = useState<{ configured: boolean; test_mode: boolean } | null>(null);
  const [thumbs, setThumbs] = useState<Record<number, string>>({});
  const [reply, setReply] = useState<{ id: number; text: string } | null>(null);
  const [err, setErr] = useState("");
  const [sim, setSim] = useState<{ from: string; name: string; text: string; files: File[] } | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const load = async () => {
    try { setItems((await api.get<InboxItem[]>("/whatsapp/inbox")).data); } catch (e) { setErr(apiError(e)); }
  };
  useEffect(() => {
    if (!open) return;
    setErr(""); setReply(null); setSim(null);
    void load();
    api.get("/whatsapp/status").then((r) => setStatus(r.data)).catch(() => {});
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps

  // first photo of each item as a thumbnail (fetched through the API, so it stays behind login)
  useEffect(() => {
    for (const it of items) {
      const m = it.media.find((x) => x.mime !== "application/pdf");
      if (!m || thumbs[it.id]) continue;
      api.get<Blob>(`/whatsapp/inbox/${it.id}/media/${m.message_id}`, { responseType: "blob" })
        .then((r) => setThumbs((p) => ({ ...p, [it.id]: URL.createObjectURL(r.data) }))).catch(() => {});
    }
  }, [items]); // eslint-disable-line react-hooks/exhaustive-deps

  const setItemStatus = async (id: number, s: string) => { try { await api.post(`/whatsapp/inbox/${id}/status`, { status: s }); await load(); } catch (e) { setErr(apiError(e)); } };
  const sendReply = async () => {
    if (!reply) return;
    try { const r = await api.post<{ status: string }>(`/whatsapp/inbox/${reply.id}/reply`, { text: reply.text }); setReply(null); setErr(r.data.status === "sent" ? "" : `Reply ${r.data.status}`); await load(); }
    catch (e) { setErr(apiError(e)); }
  };
  const simulate = async () => {
    if (!sim) return;
    const fd = new FormData();
    fd.append("from", sim.from); if (sim.name) fd.append("name", sim.name); if (sim.text) fd.append("text", sim.text);
    sim.files.forEach((f) => fd.append("files", f));
    try { await api.post("/whatsapp/simulate", fd, { headers: { "Content-Type": "multipart/form-data" } }); setSim(null); await load(); } catch (e) { setErr(apiError(e)); }
  };

  const box: React.CSSProperties = { border: "1px solid var(--color-border, #ddd)", borderRadius: 8, padding: 10, display: "grid", gridTemplateColumns: "84px 1fr auto", gap: 10, alignItems: "start" };
  return (
    <Modal open={open} onClose={onClose} title="WhatsApp prescriptions" size="xl"
      footer={<>
        {status?.test_mode && <Button variant="secondary" onClick={() => setSim({ from: "", name: "", text: "", files: [] })}>Simulate a message (test)</Button>}
        <Button variant="secondary" onClick={onClose}>Close</Button>
      </>}>
      {status && !status.configured && <div style={{ fontSize: 13, background: "#fff7e0", border: "1px solid #f0c36d", borderRadius: 8, padding: 8, marginBottom: 8 }}>
        WhatsApp is not connected yet{status.test_mode ? ": test mode is on, so you can simulate messages." : "."} The administrator adds the Meta WhatsApp Business details on the server (see STARTUP.md).
      </div>}
      {err && <div style={{ color: "#c00", fontSize: 13, marginBottom: 8 }}>{err}</div>}

      {sim && <div style={{ ...box, gridTemplateColumns: "1fr", marginBottom: 10, background: "var(--color-surface-raised, #f6f6f6)" }}>
        <b>Simulate a WhatsApp message (test mode, nothing is sent to anyone)</b>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <input placeholder="Customer phone, e.g. 0771234567" value={sim.from} onChange={(e) => setSim({ ...sim, from: e.target.value })} />
          <input placeholder="WhatsApp name (optional)" value={sim.name} onChange={(e) => setSim({ ...sim, name: e.target.value })} />
          <input placeholder="Message text (optional)" style={{ flex: 1 }} value={sim.text} onChange={(e) => setSim({ ...sim, text: e.target.value })} />
          <Button variant="secondary" onClick={() => fileRef.current?.click()}>{sim.files.length ? `${sim.files.length} photo(s)` : "Choose photos"}</Button>
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(e) => { setSim({ ...sim, files: [...(e.target.files ?? [])].slice(0, 4) }); e.target.value = ""; }} />
          <Button onClick={() => void simulate()}>Receive</Button>
        </div>
      </div>}

      {!items.length && <div style={{ opacity: 0.7, padding: 20, textAlign: "center" }}>No WhatsApp prescriptions waiting.</div>}
      <div style={{ display: "grid", gap: 8 }}>
        {items.map((it) => (
          <div key={it.id} style={{ ...box, borderLeft: it.status === "New" ? "4px solid #25d366" : undefined }}>
            <div style={{ width: 84, height: 84, background: "#eee", borderRadius: 6, overflow: "hidden", display: "flex", alignItems: "center", justifyContent: "center", fontSize: 11 }}>
              {thumbs[it.id] ? <img src={thumbs[it.id]} alt="Prescription" style={{ width: "100%", height: "100%", objectFit: "cover" }} /> : it.media.length ? "photo" : "text only"}
            </div>
            <div style={{ fontSize: 13 }}>
              <div><b>{it.customer_name ?? it.profile_name ?? "Unknown"}</b> · {it.from_phone}{it.simulated ? " · test" : ""}</div>
              <div style={{ opacity: 0.75 }}>{when(it.last_at)} · {it.media.length} photo(s) · {it.status}{it.customer_id ? " · registered patient" : ""}</div>
              {it.texts.map((t, i) => <div key={i} style={{ marginTop: 4 }}>“{t}”</div>)}
              {it.replies.length > 0 && <div style={{ marginTop: 4, opacity: 0.7, fontSize: 12 }}>Replied {it.replies.length}× (last: {it.replies[it.replies.length - 1].status})</div>}
              {reply?.id === it.id && <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
                <input style={{ flex: 1 }} autoFocus value={reply.text} onChange={(e) => setReply({ ...reply, text: e.target.value })} placeholder="e.g. Your medicines are ready to collect: Rs. 2,450" />
                <Button size="sm" onClick={() => void sendReply()}>Send</Button>
              </div>}
            </div>
            <div style={{ display: "grid", gap: 6 }}>
              <Button size="sm" disabled={!it.media.some((m) => m.mime !== "application/pdf")} onClick={() => { void setItemStatus(it.id, "Opened"); onRead(it); }}>Read prescription</Button>
              <Button size="sm" variant="secondary" onClick={() => setReply({ id: it.id, text: "" })}>Reply</Button>
              <Button size="sm" variant="secondary" onClick={() => void setItemStatus(it.id, "Dismissed")}>Dismiss</Button>
            </div>
          </div>
        ))}
      </div>
    </Modal>
  );
}
