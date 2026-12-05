import { useState, useCallback, useEffect, useRef } from "react";
import { emptyPrivacy, PrivacyConsent, privacyProblem, type PrivacyFields } from "../../components/PrivacyConsent";
import { drugService } from "../../services/drug.service";
import { PatientPrivacyCheck } from "../../components/PatientPrivacyCheck";
import { customerService } from "../../services/customer.service";
import { doctorService } from "../../services/doctor.service";
import { invoiceService } from "../../services/invoice.service";
import api from "../../services/api";
import { useCartStore, sellableQty, sellableBatches, unitsPer, defaultUnit, allowedUnits, unitLabel, unitChoice, baseUnit, priceFor } from "../../store/cartStore";
import { DaysCalcModal, BillQuoteModal, SellTag } from "./DaysCalculator";
import { RxScanModal } from "./RxScan";
import { WhatsAppInboxModal, itemFiles, useWhatsAppCount, type InboxItem } from "./WhatsAppInbox";
import { RxCopyModal, RxQueueModal, uploadRxCopy } from "./RxCopy";
import { ItemSearchModal, type PickOptions } from "./ItemSearch";
import { useAuthStore } from "../../store/authStore";
import { useShiftStore } from "../../store/shiftStore";
import { Button } from "../../components/ui/Button";
import { Modal } from "../../components/ui/Modal";
import { Badge } from "../../components/ui/Badge";
import { formatCurrency, formatDate, formatDateTime } from "../../utils/formatters";
import {
  cartToLines, invoiceToLines, loadLastReceipt, printHtml, renderReceipt, saveLastReceipt, type ReceiptData,
} from "../../utils/receipt";
import type { Drug, DrugBatch, Customer, Doctor, PaymentMode, Invoice, Gender, SalesReturnReason, FrequencyCode, SaleUnit, CalcResult } from "../../types";
import { PrescriptionForm, type RxCreated } from "../../components/PrescriptionForm";
import styles from "./Dispensing.module.css";

// ── helpers ──────────────────────────────────────────────────────────────────

function isColdChain(drug: Drug): boolean {
  const s = (drug.storage_requirements ?? "").toLowerCase();
  return (s.includes("2") && s.includes("8")) || s.includes("refriger") || s.includes("cold");
}

function expiryWarning(expiry: string | null): "danger" | "warning" | null {
  if (!expiry) return null;
  const days = (new Date(expiry).getTime() - Date.now()) / (1000 * 3600 * 24);
  if (days < 0) return "danger";
  if (days < 90) return "warning";
  return null;
}

function startOfToday(): string {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.toISOString();
}

const PAY_LABEL: Record<string, string> = { cash: "Cash", card: "Card", qr: "LankaQR", other: "LankaQR" };
const apiPayMode = (m: PaymentMode): "cash" | "card" | "other" => (m === "cash" || m === "card" ? m : "other");
const isTyping = (el: Element | null) =>
  !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT");

type ModalKind =
  | null | "customer" | "doctor" | "priceCheck" | "qty" | "lineDisc" | "billDisc" | "note"
  | "hold" | "recall" | "sales" | "return" | "xreport" | "newPatient" | "history" | "help" | "confirmNew"
  | "rx" | "newRx" | "verify" | "payment";

type FnAction =
  | "patient" | "prescriber" | "search" | "priceCheck" | "qty" | "lineDisc" | "voidLine"
  | "hold" | "recall" | "billDisc" | "note" | "newSale";

type ActAction =
  | "sales" | "void" | "return" | "reprint" | "repeat" | "quote"
  | "newPatient" | "history" | "xreport" | "lock" | "fullscreen" | "help" | "scan";

// ── function key definitions (12 slots, 3 cols × 4 rows) ─────────────────────
const FN_BUTTONS: { label: string; sub: string; color: string; action: FnAction }[] = [
  { label: "Link Patient",    sub: "F4",       color: "accent",   action: "patient" },
  { label: "Link Prescriber", sub: "F5",       color: "accent",   action: "prescriber" },
  { label: "Drug Search",     sub: "F1",       color: "neutral", action: "search" },
  { label: "Price Check",     sub: "F2",       color: "neutral", action: "priceCheck" },
  { label: "Change Qty",      sub: "F8",       color: "neutral",   action: "qty" },
  { label: "Line Discount",   sub: "F9",       color: "neutral",   action: "lineDisc" },
  { label: "Void Line",       sub: "DEL",      color: "danger",   action: "voidLine" },
  { label: "Hold Bill",       sub: "F6",       color: "neutral", action: "hold" },
  { label: "Recall Bill",     sub: "F7",       color: "neutral", action: "recall" },
  { label: "Bill Discount",   sub: "F10",      color: "neutral",   action: "billDisc" },
  { label: "Bill Note",       sub: "ALT+N",    color: "neutral",   action: "note" },
  { label: "New Sale",        sub: "CTRL+DEL", color: "danger",   action: "newSale" },
];

// ── action button definitions (12 slots, 3 cols × 4 rows) ────────────────────
const ACTION_BUTTONS: { label: string; sub?: string; action: ActAction }[] = [
  { label: "Recent Sales",    action: "sales" },
  { label: "Void Invoice",    action: "void" },
  { label: "Sales Return",    action: "return" },
  { label: "Reprint Last",    sub: "F3", action: "reprint" },
  { label: "Repeat Last",     action: "repeat" },
  { label: "Days Quote",      sub: "Alt+Q", action: "quote" },
  { label: "New Patient",     action: "newPatient" },
  { label: "Patient History", action: "history" },
  { label: "Day Summary",     action: "xreport" },
  { label: "Lock Terminal",   action: "lock" },
  { label: "Scan Rx",         sub: "Alt+S", action: "scan" },
  { label: "Shortcuts",       sub: "?", action: "help" },
];

const RETURN_REASONS: { value: SalesReturnReason; label: string }[] = [
  { value: "damaged", label: "Damaged" },
  { value: "expired", label: "Expired" },
  { value: "wrong_item", label: "Wrong item" },
  { value: "patient_refusal", label: "Patient refusal" },
  { value: "other", label: "Other" },
];

const LAST_INVOICE_KEY = "pos_last_invoice_id";

// ── component ─────────────────────────────────────────────────────────────────

export function DispensingPage() {
  const searchRef = useRef<HTMLInputElement>(null);
  const user = useAuthStore((s) => s.user);

  // drug search
  const [drugQuery, setDrugQuery] = useState("");
  const [drugResults, setDrugResults] = useState<Drug[]>([]);
  // item search pop-up (typing in the search bar opens it; barcode + Enter still adds directly)
  const [itemSearch, setItemSearch] = useState<{ open: boolean; q: string }>({ open: false, q: "" });
  const popupTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingOpts = useRef<PickOptions | null>(null);
  const [searching, setSearching] = useState(false);

  // modal routing
  const [modal, setModal] = useState<ModalKind>(null);
  const [payRef, setPayRef] = useState("");
  // days calculator (one medicine) and days quote (whole bill)
  const [freqs, setFreqs] = useState<FrequencyCode[]>([]);
  const [calcFor, setCalcFor] = useState<{ drug: Drug; initial?: { dose?: number; frequency_code?: string; days?: number } } | null>(null);
  const [quoteOpen, setQuoteOpen] = useState(false);
  const [scanOpen, setScanOpen] = useState(false);
  // WhatsApp prescription inbox
  const waCount = useWhatsAppCount();
  const [waOpen, setWaOpen] = useState(false);
  const [waItem, setWaItem] = useState<InboxItem | null>(null);
  const [scanInit, setScanInit] = useState<{ files: File[]; hint: string } | null>(null);
  async function readWhatsApp(it: InboxItem) {
    try {
      const files = await itemFiles(it);
      if (it.customer_id && customer?.id !== it.customer_id) setCustomer(await customerService.getById(it.customer_id));
      setScanInit({ files, hint: it.texts.join(" / ") });
      setWaItem(it); setWaOpen(false); setScanOpen(true);
    } catch { notify("Could not open the WhatsApp photos. Try again.", "warn"); }
  }
  // optional paper-prescription copy kept with this bill (daily queue)
  const [rxFiles, setRxFiles] = useState<File[]>([]);
  const [rxNote, setRxNote] = useState("");
  const [rxCopyOpen, setRxCopyOpen] = useState(false);
  const [rxQueueOpen, setRxQueueOpen] = useState(false);
  useEffect(() => { api.get<FrequencyCode[]>("/frequency-codes").then((r) => setFreqs(r.data)).catch(() => undefined); }, []);
  const [salesMode, setSalesMode] = useState<"view" | "void" | "return">("view");
  const closeModal = useCallback(() => { setModal(null); setTimeout(() => searchRef.current?.focus(), 0); }, []);

  // customer / doctor search
  const [customerQuery, setCustomerQuery] = useState("");
  const [customerResults, setCustomerResults] = useState<Customer[]>([]);
  const [doctorQuery, setDoctorQuery] = useState("");
  const [doctorResults, setDoctorResults] = useState<Doctor[]>([]);

  // price check
  const [pcQuery, setPcQuery] = useState("");
  const [pcResults, setPcResults] = useState<Drug[]>([]);

  // generic numeric/text input used by qty, discounts, note, hold label
  const [inputVal, setInputVal] = useState("");
  const [discMode, setDiscMode] = useState<"pct" | "amt">("pct");

  // recent sales / void / return
  const [sales, setSales] = useState<Invoice[]>([]);
  const [salesLoading, setSalesLoading] = useState(false);
  const [activeInvoice, setActiveInvoice] = useState<Invoice | null>(null);
  const [voidReason, setVoidReason] = useState("");
  const [returnQty, setReturnQty] = useState<Record<number, number>>({});
  const [returnReason, setReturnReason] = useState<SalesReturnReason>("damaged");
  const [returnNote, setReturnNote] = useState("");
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  // patient history
  const [history, setHistory] = useState<Invoice[]>([]);

  // new patient
  const [np, setNp] = useState({ name: "", contact_number: "", gender: "" as "" | Gender, dob: "", clinical_remarks: "" });
  const [npPrivacy, setNpPrivacy] = useState<PrivacyFields>(emptyPrivacy);

  // lock
  const [locked, setLocked] = useState(false);
  const [lockUser, setLockUser] = useState("");
  const [lockPass, setLockPass] = useState("");
  const [lockError, setLockError] = useState<string | null>(null);

  // cash
  const [cashTendered, setCashTendered] = useState<string>("");

  // checkout
  const [submitting, setSubmitting] = useState(false);
  const [checkoutError, setCheckoutError] = useState<string | null>(null);
  const [lastSale, setLastSale] = useState<{ number: string; change: number; receipt: ReceiptData } | null>(null);

  // POM warning
  const [pomWarningDrug, setPomWarningDrug] = useState<Drug | null>(null);
  const [batchPick, setBatchPick] = useState<Drug | null>(null);
  const [batchIdx, setBatchIdx] = useState(0);

  // regulatory compliance (POM / High Alert / Narcotic)
  const [prescription, setPrescription] = useState<RxCreated | null>(null);
  const [rxList, setRxList] = useState<RxCreated[]>([]);
  const [verification, setVerification] = useState<{ self: boolean; username?: string; password?: string } | null>(null);
  const [verifyUser, setVerifyUser] = useState("");
  const [verifyPass, setVerifyPass] = useState("");
  const [verifySelf, setVerifySelf] = useState(false);

  // toast
  const [toast, setToast] = useState<{ msg: string; kind: "ok" | "warn" | "err" } | null>(null);
  const notify = useCallback((msg: string, kind: "ok" | "warn" | "err" = "ok") => {
    setToast({ msg, kind });
    window.setTimeout(() => setToast((t) => (t?.msg === msg ? null : t)), 2800);
  }, []);

  const {
    items, customer, doctor, paymentMode, notes, billDiscount, selectedId, heldBills,
    setCustomer, setDoctor, setPaymentMode, setNotes, setBillDiscount, select, selectNext,
    addItem, updateQuantity, updateDiscount, removeItem, clearCart, holdBill, recallBill, deleteHeld, changeUnit, changeBatch, applyCalc,
    subtotal, totalDiscount, total,
  } = useCartStore();

  const selectedItem = items.find((i) => i.key === selectedId) ?? null;

  // ── drug search ────────────────────────────────────────────────────────────

  function openItemSearch(q: string) {
    if (popupTimer.current) clearTimeout(popupTimer.current);
    setDrugQuery(""); setDrugResults([]);
    setItemSearch({ open: true, q });
  }

  const searchDrugs = useCallback(async (q: string) => {
    setDrugQuery(q);
    // a pause in typing opens the search pop-up; a barcode scanner finishes with Enter well before this
    if (popupTimer.current) clearTimeout(popupTimer.current);
    if (q.trim().length >= 2) popupTimer.current = setTimeout(() => openItemSearch(q), 450);
    if (q.length < 2) { setDrugResults([]); return; }
    setSearching(true);
    try {
      setDrugResults(await drugService.search(q));
    } catch { setDrugResults([]); }
    finally { setSearching(false); }
  }, []);

  function handleKbKey(key: string) {
    if (key === "SHIFT" || key === "CTRL" || key === "ALT") return;
    if (key === "ENTER") { void handleSearchEnter(); return; }
    const newQuery =
      key === "⌫"    ? drugQuery.slice(0, -1) :
      key === "SPACE" ? drugQuery + " " :
      drugQuery + key;
    searchDrugs(newQuery);
    searchRef.current?.focus();
  }

  // Barcode scanners type the code then send Enter: add an exact item-code match straight away.
  async function handleSearchEnter() {
    if (popupTimer.current) clearTimeout(popupTimer.current);
    const q = drugQuery.trim();
    if (!q) { openItemSearch(""); return; }
    let list = drugResults;
    if (!list.length || searching) {
      try { list = await drugService.search(q); setDrugResults(list); } catch { list = []; }
    }
    const exact = list.find((d) => d.item_code.toLowerCase() === q.toLowerCase());
    if (exact) handleAddDrug(exact);
    else openItemSearch(q);   // not a barcode: choose item, batch and unit in the pop-up
  }

  // ── customer / doctor ──────────────────────────────────────────────────────

  async function searchCustomers(q: string) {
    setCustomerQuery(q);
    if (q.length < 2) { setCustomerResults([]); return; }
    try { setCustomerResults(await customerService.search(q)); }
    catch { setCustomerResults([]); }
  }

  async function searchDoctors(q: string) {
    setDoctorQuery(q);
    if (q.length < 2) { setDoctorResults([]); return; }
    try { setDoctorResults(await doctorService.search(q)); }
    catch { setDoctorResults([]); }
  }

  function selectCustomer(c: Customer) {
    if (customer?.id !== c.id) { setPrescription(null); setVerification(null); }
    setCustomer(c);
    if (c.discount_rate > 0) notify(`${c.name}: ${c.discount_rate}% customer discount applied`, "ok");
    closeModal();
    setCustomerResults([]);
    setCustomerQuery("");
  }

  function selectDoctor(d: Doctor) {
    setDoctor(d);
    if (d.discount_rate > 0) notify(`Dr. ${d.name}: ${d.discount_rate}% doctor discount applied`, "ok");
    closeModal();
    setDoctorResults([]);
    setDoctorQuery("");
  }

  // ── cart ───────────────────────────────────────────────────────────────────

  function canAdd(drug: Drug): boolean {
    const avail = sellableQty(drug);
    if (avail === 0 && drug.quantity > 0) {
      notify(`${drug.brand_name}: all remaining stock is EXPIRED — cannot dispense`, "err");
      return false;
    }
    const inCart = items.filter((i) => i.drug.id === drug.id).reduce((s, i) => s + i.quantity * i.units_per, 0);
    if (avail - inCart < unitsPer(drug, defaultUnit(drug))) {
      notify(avail === 0 ? `${drug.brand_name} is out of stock` : `Only ${avail} sellable in stock`, "err");
      return false;
    }
    return true;
  }

  /** opts = batch / unit / qty already chosen (item search pop-up); without it the batch chooser opens when needed. */
  function handleAddDrug(drug: Drug, opts?: PickOptions) {
    if (!canAdd(drug)) return;
    // Show POM advisory if no doctor linked — but don't block
    if ((drug.is_prescription_only || drug.is_high_alert || drug.is_narcotic) && !prescription) {
      pendingOpts.current = opts ?? null;
      setPomWarningDrug(drug);
      return;
    }
    if (opts) finishAdd(drug, opts.batchId, opts.unit, opts.qty);
    else pickBatchOrAdd(drug);
  }

  /** Base units of this batch not yet on the bill. */
  function batchRoom(drug: Drug, b: DrugBatch) {
    return b.quantity_remaining - items.filter((i) => i.drug.id === drug.id && i.batch?.id === b.id).reduce((s, i) => s + i.quantity * i.units_per, 0);
  }

  /** More than one batch in stock → let the cashier choose; otherwise add straight away. */
  function pickBatchOrAdd(drug: Drug) {
    const per = unitsPer(drug, defaultUnit(drug));
    const open = sellableBatches(drug).filter((b) => batchRoom(drug, b) >= per);
    if (open.length > 1) { setBatchIdx(0); setBatchPick(drug); return; }
    finishAdd(drug, open[0]?.id);
  }

  function finishAdd(drug: Drug, batchId?: number, unit?: SaleUnit, qty = 1) {
    const added = addItem(drug, qty, unit, batchId);
    if (added < qty) notify(added ? `Only ${added} added — not enough sellable stock` : `${drug.brand_name}: not enough sellable stock`, "warn");
    setBatchPick(null);
    setDrugQuery("");
    setDrugResults([]);
    searchRef.current?.focus();
  }

  function addPomAnyway() {
    if (pomWarningDrug) {
      const d = pomWarningDrug, o = pendingOpts.current;
      setPomWarningDrug(null);
      pendingOpts.current = null;
      if (o) finishAdd(d, o.batchId, o.unit, o.qty);
      else pickBatchOrAdd(d);
    }
  }

  const netTotal = total();
  const lineDiscTotal = totalDiscount() - billDiscount;
  const tendered = parseFloat(cashTendered) || 0;
  const change = tendered - netTotal;
  const hasRegulated = items.some(i => i.drug.is_prescription_only || i.drug.is_high_alert || i.drug.is_narcotic);
  const hasHighRisk = items.some(i => i.drug.is_high_alert || i.drug.is_narcotic);
  const hasNarcotic = items.some(i => i.drug.is_narcotic);
  const isRxSale = !!doctor || hasRegulated;
  const canSelfVerify = ["pharmacist", "pharmacymanager", "systemadministrator"].includes((user?.user_type ?? "").replace(/_/g, "").toLowerCase());

  // Customer / doctor discount rates apply automatically to lines that have no discount yet
  const autoRate = Math.max(customer?.discount_rate ?? 0, doctor?.discount_rate ?? 0);
  useEffect(() => {
    if (autoRate <= 0) return;
    items.forEach((i) => { if (!i.discount_rate) updateDiscount(i.key, autoRate); });
  }, [autoRate, items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  async function openRxPicker() {
    if (!customer) { notify("Link the patient first (F4)", "warn"); setModal("customer"); return; }
    setModal("rx");
    try {
      const r = await api.get<RxCreated[]>("/prescriptions", { params: { customerId: customer.id } });
      setRxList(r.data);
    } catch { setRxList([]); }
  }

  function rxValidUntil(rx: RxCreated): Date {
    const d = new Date(rx.issue_date);
    if (!rx.valid_days && !rx.valid_months) { d.setMonth(d.getMonth() + 1); return d; }
    d.setDate(d.getDate() + (rx.valid_days ?? 0));
    d.setMonth(d.getMonth() + (rx.valid_months ?? 0));
    return d;
  }

  /** Returns true when the bill satisfies the dispensing rules; otherwise opens the step that is missing. */
  function complianceReady(): boolean {
    if (!hasRegulated) return true;
    if (!customer) { setCheckoutError("POM / High Alert / Narcotic items need a linked patient."); setModal("customer"); return false; }
    if (!prescription) { setCheckoutError("Link the patient's scanned prescription before dispensing."); void openRxPicker(); return false; }
    if (hasNarcotic && !doctor) { setCheckoutError("Narcotic items need the SLMC-registered prescriber linked."); setModal("doctor"); return false; }
    if (hasHighRisk && !verification) { setCheckoutError(null); setVerifySelf(false); setVerifyUser(""); setVerifyPass(""); setModal("verify"); return false; }
    return true;
  }
  const itemCount = items.reduce((s, i) => s + i.quantity, 0);

  function handleNumpad(key: string) {
    if (key === "⌫") {
      setCashTendered(prev => prev.slice(0, -1));
    } else if (key === ".") {
      setCashTendered(prev => prev.includes(".") ? prev : prev + ".");
    } else {
      setCashTendered(prev => (prev === "0" ? key : prev + key));
    }
  }

  function buildReceipt(title: string, extra: Partial<ReceiptData> = {}): ReceiptData {
    return {
      title,
      date: formatDateTime(new Date().toISOString()),
      cashier: user?.name,
      customer,
      doctor,
      lines: cartToLines(items),
      subtotal: subtotal(),
      discount: totalDiscount(),
      total: netTotal,
      notes: notes || undefined,
      ...extra,
    };
  }

  /** Complete Sale / F12: run the dispensing checks, then ask how the customer is paying. */
  function startCheckout() {
    if (items.length === 0 || submitting) return;
    setCheckoutError(null);
    if (!complianceReady()) return;
    setPayRef("");
    setModal("payment");
  }

  const payShort = paymentMode === "cash" && tendered > 0 && tendered < netTotal - 0.004;
  const payRefMissing = paymentMode !== "cash" && payRef.trim().length < 4;

  /** Confirm Payment: records the invoice, prints the receipt and shows the result. */
  /** Prints a days quotation (not a tax invoice) for the given calculator results. */
  function printQuote(results: { drug: Drug; calc: CalcResult }[], days: number) {
    const lines = results.flatMap(({ drug, calc }) => calc.lines.map((l) => ({
      name: [drug.brand_name, drug.strength].filter(Boolean).join(" "),
      sub: `${calc.directions} · Batch ${l.batch_number ?? "-"}`,
      unit: unitLabel(drug, l.sale_unit).replace(/^\d+ /, ""),
      qty: l.quantity, price: l.unit_price, disc: 0, total: l.line_total,
    })));
    const total = lines.reduce((s, l) => s + l.total, 0);
    printHtml(renderReceipt({
      title: `QUOTATION — ${days} DAY${days === 1 ? "" : "S"}`, date: formatDateTime(new Date().toISOString()), cashier: user?.name,
      customer, doctor, lines, subtotal: total, discount: 0, total,
      footer: "Prices valid today only. This is a quotation, not a tax invoice.",
    }));
  }

  async function handleCheckout() {
    if (items.length === 0) return;
    if (payShort) { setCheckoutError(`Cash tendered (Rs. ${tendered.toFixed(2)}) is less than the net payable.`); return; }
    if (payRefMissing) { setCheckoutError(paymentMode === "card" ? "Enter the card approval code from the terminal slip." : "Enter the LankaQR transaction reference."); return; }
    setCheckoutError(null);
    setSubmitting(true);
    try {
      const sub = subtotal();
      const invoice = await invoiceService.create({
        customer_id: customer?.id,
        doctor_id: doctor?.id,
        prescription_id: hasRegulated ? prescription?.id : undefined,
        pharmacist_verified: verification?.self || undefined,
        verifier_username: verification && !verification.self ? verification.username : undefined,
        verifier_password: verification && !verification.self ? verification.password : undefined,
        items: items.map((i) => ({
          drug_id: i.drug.id,
          drug_batch_id: i.batch?.id,
          sale_unit: i.sale_unit,
          dose: i.dose,
          frequency_code: i.frequency_code,
          days: i.days,
          directions: i.directions,
          quantity: i.quantity,
          unit_price: i.unit_price,
          discount_rate: i.discount_rate,
          discount_amount: +(i.unit_price * i.quantity - i.line_total).toFixed(2),
          line_total: +i.line_total.toFixed(2),
        })),
        subtotal: +sub.toFixed(2),
        discount_amount: +(sub - netTotal).toFixed(2),
        tax_rate: 0,
        tax_amount: 0,
        total_amount: +netTotal.toFixed(2),
        payment_mode: apiPayMode(paymentMode),
        notes: [notes, paymentMode !== "cash" && payRef.trim() ? `${PAY_LABEL[paymentMode]} ref: ${payRef.trim()}` : ""].filter(Boolean).join(" | ") || undefined,
      });
      // keep the prescription copy with the bill → next number in today's queue (printed on the receipt)
      let rxQueue: number | undefined;
      if (rxFiles.length) {
        try { rxQueue = (await uploadRxCopy(invoice.id, rxFiles, rxNote)).queue_number; }
        catch { setTimeout(() => notify(`Bill ${invoice.invoice_number} saved, but the prescription copy did not upload — attach it in the ERP (Prescription Queue)`, "warn"), 300); }
      }
      const paidCash = paymentMode === "cash" ? (tendered || netTotal) : 0;
      const receipt = buildReceipt("TAX INVOICE", {
        rxQueue,
        number: invoice.invoice_number,
        paymentMode: PAY_LABEL[paymentMode],
        payment: { method: PAY_LABEL[paymentMode], amount: netTotal, reference: paymentMode !== "cash" ? payRef.trim() : undefined },
        tendered: paymentMode === "cash" ? paidCash : undefined,
        change: paymentMode === "cash" ? paidCash - netTotal : undefined,
        prescriptionId: hasRegulated ? prescription?.id : undefined,
        verifiedBy: verification ? (verification.self ? user?.name : verification.username) : undefined,
        loyaltyEarned: (invoice as { loyalty_points_earned?: number }).loyalty_points_earned || undefined,
      });
      saveLastReceipt(receipt);
      setModal(null);
      void printHtml(renderReceipt(receipt)).then((r) => { if (!r.ok) notify(`Receipt not printed${r.printer ? ` on ${r.printer}` : ""}: ${r.error ?? "printer error"} — use Reprint`, "warn"); });
      try { localStorage.setItem(LAST_INVOICE_KEY, String(invoice.id)); } catch { /* ignore */ }
      // Reorder alert: lines that this sale took to / below the drug's reorder level
      const reorder = items.filter((i) => i.drug.quantity - i.quantity <= i.drug.reorder_level && i.drug.quantity > i.drug.reorder_level)
        .map((i) => `${i.drug.brand_name} (${Math.max(i.drug.quantity - i.quantity, 0)} left)`);
      if (reorder.length) setTimeout(() => notify(`Reorder level reached: ${reorder.join(", ")} — inform the stock manager`, "warn"), 400);
      setLastSale({ number: invoice.invoice_number, change: paidCash - netTotal, receipt });
      clearCart();
      setPrescription(null);
      setVerification(null);
      setRxFiles([]);
      setRxNote("");
      if (rxQueue) setTimeout(() => notify(`Prescription copy kept — queue #${rxQueue}`, "ok"), 200);
      setDrugResults([]);
      setDrugQuery("");
      setCashTendered("");
    } catch (err: unknown) {
      const msg = (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail;
      setCheckoutError(msg ?? "Checkout failed. Please check stock levels and try again.");
      // shift was ended elsewhere (e.g. by a manager): show the Start Shift screen
      if ((err as { response?: { data?: { code?: string } } })?.response?.data?.code === "no_shift") { closeModal(); void useShiftStore.getState().load(); }
    } finally {
      setSubmitting(false);
    }
  }

  // ── function key actions ───────────────────────────────────────────────────

  function needSelected(): boolean {
    if (!selectedItem) { notify("Select a line in the tray first", "warn"); return false; }
    return true;
  }

  function runFn(action: FnAction) {
    setModalError(null);
    switch (action) {
      case "patient":    setModal("customer"); break;
      case "prescriber": setModal("doctor"); break;
      case "search":     openItemSearch(""); break;
      case "priceCheck": setPcQuery(""); setPcResults([]); setModal("priceCheck"); break;
      case "qty":
        if (needSelected()) { setInputVal(String(selectedItem!.quantity)); setModal("qty"); }
        break;
      case "lineDisc":
        if (needSelected()) { setInputVal(String(selectedItem!.discount_rate || "")); setModal("lineDisc"); }
        break;
      case "voidLine":
        if (needSelected()) { removeItem(selectedItem!.key); notify(`Removed ${selectedItem!.drug.brand_name}`); }
        break;
      case "hold":
        if (!items.length) { notify("Nothing to hold — the tray is empty", "warn"); break; }
        setInputVal(customer?.name ?? ""); setModal("hold");
        break;
      case "recall":     setModal("recall"); break;
      case "billDisc":
        if (!items.length) { notify("Add items before applying a bill discount", "warn"); break; }
        setDiscMode("amt"); setInputVal(billDiscount ? String(billDiscount) : ""); setModal("billDisc");
        break;
      case "note":       setInputVal(notes); setModal("note"); break;
      case "newSale":
        if (items.length) setModal("confirmNew");
        else { clearCart(); setCashTendered(""); }
        break;
    }
  }

  function applyQty() {
    const q = Math.floor(Number(inputVal));
    if (!selectedItem || inputVal === "" || !Number.isFinite(q) || q < 0) { setModalError("Enter a valid quantity"); return; }
    const otherLines = items.filter((i) => i.drug.id === selectedItem.drug.id && i.key !== selectedItem.key).reduce((s, i) => s + i.quantity * i.units_per, 0);
    const maxQ = Math.floor((sellableQty(selectedItem.drug) - otherLines) / selectedItem.units_per);
    if (q > maxQ) { setModalError(`Only ${maxQ} ${unitLabel(selectedItem.drug, selectedItem.sale_unit, maxQ).replace(/^\d+ /, "")} sellable`); return; }
    updateQuantity(selectedItem.key, q);
    closeModal();
  }

  async function openSales(mode: "view" | "void" | "return") {
    setSalesMode(mode);
    setActiveInvoice(null);
    setModalError(null);
    setVoidReason("");
    setModal("sales");
    setSalesLoading(true);
    try { setSales(await invoiceService.list({ from: startOfToday() })); }
    catch { setSales([]); setModalError("Could not load today's sales."); }
    finally { setSalesLoading(false); }
  }

  async function pickInvoice(inv: Invoice) {
    setModalError(null);
    try {
      const full = await invoiceService.getById(inv.id);
      setActiveInvoice(full);
      if (salesMode === "return") {
        setReturnQty({});
        setReturnReason("damaged");
        setReturnNote("");
        setModal("return");
      }
    } catch { setModalError("Could not load invoice details."); }
  }

  function printInvoice(inv: Invoice, title = "TAX INVOICE (COPY)") {
    printHtml(renderReceipt({
      title,
      number: inv.invoice_number,
      date: formatDateTime(inv.created_at),
      customer: inv.customer ?? null,
      lines: invoiceToLines(inv, (id) => inv.items.find((i) => i.drug_id === id)?.drug?.brand_name ?? `Item #${id}`),
      subtotal: inv.subtotal,
      discount: inv.discount_amount,
      total: inv.total_amount,
      paymentMode: PAY_LABEL[inv.payment_mode] ?? String(inv.payment_mode),
      notes: inv.notes ?? undefined,
    }));
  }

  async function addInvoiceToCart(invoiceId: number) {
    try {
      const inv = await invoiceService.getById(invoiceId);
      let added = 0;
      for (const it of inv.items) {
        if (!it.drug) continue;
        const fresh = await drugService.getById(it.drug_id);
        if (sellableQty(fresh) <= 0) continue;
        if (addItem(fresh, it.quantity, (it as { sale_unit?: SaleUnit }).sale_unit) > 0) added++;
      }
      if (inv.customer && !customer) setCustomer(inv.customer);
      notify(added ? `Added ${added} item(s) from ${inv.invoice_number}` : "No items could be re-added (stock/expiry)", added ? "ok" : "warn");
      closeModal();
    } catch { notify("Could not load that sale", "err"); }
  }

  async function runAction(action: ActAction) {
    setModalError(null);
    switch (action) {
      case "sales":  void openSales("view"); break;
      case "void":   void openSales("void"); break;
      case "return": void openSales("return"); break;
      case "reprint": {
        const r = loadLastReceipt();
        if (r) printHtml(renderReceipt({ ...r, reprint: true }));
        else notify("No previous receipt on this terminal", "warn");
        break;
      }
      case "repeat": {
        let id: string | null = null;
        try { id = localStorage.getItem(LAST_INVOICE_KEY); } catch { /* ignore */ }
        if (id) void addInvoiceToCart(Number(id));
        else notify("No previous sale on this terminal", "warn");
        break;
      }
      case "quote":
        if (!items.length) { notify("Add the medicines first, then ask for a days quote", "warn"); break; }
        setQuoteOpen(true);
        break;
      case "newPatient":
        setNp({ name: "", contact_number: "", gender: "", dob: "", clinical_remarks: "" });
        setNpPrivacy(emptyPrivacy);
        setModal("newPatient");
        break;
      case "history":
        if (!customer) { notify("Link a patient first (F4)", "warn"); break; }
        setHistory([]);
        setModal("history");
        try { setHistory(await invoiceService.getByCustomer(customer.id)); }
        catch { setModalError("Could not load purchase history."); }
        break;
      case "xreport": void openXReport(); break;
      case "lock":
        setLockUser(user?.username ?? "");
        setLockPass("");
        setLockError(null);
        setLocked(true);
        break;
      case "scan": setScanOpen(true); break;
      case "fullscreen":
        if (document.fullscreenElement) void document.exitFullscreen();
        else void document.documentElement.requestFullscreen().catch(() => notify("Full screen not allowed here", "warn"));
        break;
      case "help": setModal("help"); break;
    }
  }

  async function openXReport() {
    setModal("xreport");
    setSalesLoading(true);
    try { setSales(await invoiceService.list({ from: startOfToday() })); }
    catch { setSales([]); setModalError("Could not load today's sales."); }
    finally { setSalesLoading(false); }
  }

  const xr = (() => {
    const done = sales.filter((s) => s.status !== "cancelled");
    const byMode: Record<string, { n: number; amt: number }> = {};
    for (const s of done) {
      const k = PAY_LABEL[s.payment_mode] ?? String(s.payment_mode);
      byMode[k] = byMode[k] ?? { n: 0, amt: 0 };
      byMode[k].n++;
      byMode[k].amt += s.total_amount;
    }
    return {
      count: done.length,
      voided: sales.length - done.length,
      gross: done.reduce((a, s) => a + s.subtotal, 0),
      disc: done.reduce((a, s) => a + s.discount_amount, 0),
      net: done.reduce((a, s) => a + s.total_amount, 0),
      byMode,
    };
  })();

  function printXReport() {
    const rows = Object.entries(xr.byMode).map(([k, v]) => `<tr><td>${k} (${v.n})</td><td class="r">${v.amt.toFixed(2)}</td></tr>`).join("");
    printHtml(`<!doctype html><html><head><meta charset="utf-8"><style>
      @page{size:80mm auto;margin:4mm} body{font-family:Consolas,monospace;font-size:11px;width:72mm;margin:0 auto}
      h1{font-size:14px;text-align:center;margin:0} table{width:100%} .r{text-align:right} hr{border:0;border-top:1px dashed #000}
      </style></head><body><h1>AltusVera</h1><div style="text-align:center">X-REPORT (DAY SUMMARY)</div>
      <div style="text-align:center">${formatDateTime(new Date().toISOString())}${user ? ` · ${user.name}` : ""}</div><hr>
      <table><tr><td>Invoices</td><td class="r">${xr.count}</td></tr><tr><td>Voided</td><td class="r">${xr.voided}</td></tr>
      <tr><td>Gross sales</td><td class="r">${xr.gross.toFixed(2)}</td></tr><tr><td>Discounts</td><td class="r">-${xr.disc.toFixed(2)}</td></tr>
      <tr><td><b>Net sales</b></td><td class="r"><b>${xr.net.toFixed(2)}</b></td></tr></table><hr><table>${rows}</table></body></html>`);
  }

  async function submitVoid() {
    if (!activeInvoice) return;
    if (voidReason.trim().length < 3) { setModalError("Enter a reason (min 3 characters)."); return; }
    setModalBusy(true);
    try {
      await invoiceService.cancel(activeInvoice.id, voidReason.trim());
      notify(`${activeInvoice.invoice_number} voided — stock restored`);
      setActiveInvoice(null);
      setVoidReason("");
      setSales(await invoiceService.list({ from: startOfToday() }));
    } catch (err: unknown) {
      setModalError((err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ?? "Void failed.");
    } finally { setModalBusy(false); }
  }

  async function submitReturn() {
    if (!activeInvoice) return;
    const lines = activeInvoice.items.filter((i) => (returnQty[i.id] ?? 0) > 0);
    if (!lines.length) { setModalError("Enter a return quantity for at least one item."); return; }
    setModalBusy(true);
    try {
      for (const l of lines) {
        const q = returnQty[l.id];
        await invoiceService.createReturn({
          invoice_id: activeInvoice.id,
          drug_id: l.drug_id,
          quantity: q,
          refund_amount: +((l.line_total / l.quantity) * q).toFixed(2),
          reason: returnReason,
          notes: returnNote || undefined,
        });
      }
      notify(`Return recorded for ${activeInvoice.invoice_number} — pending manager approval`);
      closeModal();
    } catch (err: unknown) {
      setModalError((err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ?? "Return failed.");
    } finally { setModalBusy(false); }
  }

  async function submitNewPatient() {
    if (np.name.trim().length < 2 || np.contact_number.trim().length < 7) {
      setModalError("Name and a valid contact number are required.");
      return;
    }
    const why = privacyProblem(npPrivacy, np.dob);
    if (why) { setModalError(why); return; }
    setModalBusy(true);
    try {
      const c = await customerService.create({
        name: np.name.trim(),
        contact_number: np.contact_number.trim(),
        gender: np.gender || undefined,
        dob: np.dob || undefined,
        clinical_remarks: np.clinical_remarks.trim() || undefined,
        ...npPrivacy,
      });
      setCustomer(c);
      notify(`Patient ${c.name} registered and linked`);
      closeModal();
    } catch (err: unknown) {
      setModalError((err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ?? "Could not register patient.");
    } finally { setModalBusy(false); }
  }

  async function unlock() {
    if (!lockUser || !lockPass) { setLockError("Enter username and password"); return; }
    try {
      await api.post("/auth/login", { username: lockUser, password: lockPass });
      setLocked(false);
      setLockPass("");
      searchRef.current?.focus();
    } catch { setLockError("Invalid credentials"); }
  }

  async function searchPriceCheck(q: string) {
    setPcQuery(q);
    if (q.length < 2) { setPcResults([]); return; }
    try { setPcResults(await drugService.search(q)); } catch { setPcResults([]); }
  }

  // ── keyboard shortcuts (handler kept in a ref so it always sees fresh state) ─

  const keyHandler = useRef<(e: KeyboardEvent) => void>(() => {});
  keyHandler.current = (e: KeyboardEvent) => {
    if (locked) return;
    const fnMap: Record<string, FnAction> = {
      F1: "search", F2: "priceCheck", F4: "patient", F5: "prescriber",
      F6: "hold", F7: "recall", F8: "qty", F9: "lineDisc", F10: "billDisc",
    };
    if (modal || pomWarningDrug || batchPick || lastSale || calcFor || quoteOpen || rxCopyOpen || rxQueueOpen || itemSearch.open) return;
    if (fnMap[e.key]) { e.preventDefault(); runFn(fnMap[e.key]); return; }
    if (e.key === "F3") { e.preventDefault(); void runAction("reprint"); return; }
    if (e.key === "F12") { e.preventDefault(); startCheckout(); return; }
    if (e.altKey && e.key.toLowerCase() === "n") { e.preventDefault(); runFn("note"); return; }
    if (e.altKey && e.key.toLowerCase() === "s") { e.preventDefault(); void runAction("scan"); return; }
    if (e.altKey && e.key.toLowerCase() === "q") { e.preventDefault(); void runAction("quote"); return; }
    if (e.altKey && e.key.toLowerCase() === "d") {
      e.preventDefault();
      if (selectedItem) setCalcFor({ drug: selectedItem.drug, initial: { dose: selectedItem.dose, frequency_code: selectedItem.frequency_code, days: selectedItem.days } });
      else notify("Select a line, then Alt+D for the days calculator", "warn");
      return;
    }
    if (e.ctrlKey && e.key === "Delete") { e.preventDefault(); runFn("newSale"); return; }
    const searchEmpty = !drugQuery;
    if (e.key === "Delete" && (searchEmpty || !isTyping(document.activeElement))) { e.preventDefault(); runFn("voidLine"); return; }
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && searchEmpty) {
      e.preventDefault(); selectNext(e.key === "ArrowDown" ? 1 : -1); return;
    }
    if (e.key === "?" && !isTyping(document.activeElement)) { e.preventDefault(); setModal("help"); }
  };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyHandler.current(e);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // ── render ─────────────────────────────────────────────────────────────────

  return (
    <div className={styles.page}>

      {/* ══ LEFT COLUMN (top bars + search + tray) ════════════════════════════ */}
      <div className={styles.leftCol}>

      {/* Error banner */}
      {checkoutError && (
        <div className={styles.errorBanner}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round">
            <circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/>
          </svg>
          {checkoutError}
          <button className={styles.errorDismiss} onClick={() => setCheckoutError(null)}>✕</button>
        </div>
      )}

      {/* ══ MAIN AREA (search + tray) ═════════════════════════════════════════ */}
      <div className={styles.mainLeft}>

        {/* ── search + tray ───────────────────────────────────────────────── */}
        <div className={styles.left}>

          {/* Drug search */}
          <div className={styles.searchRow}>
            <div className={styles.searchWrap}>
              <svg className={styles.searchIcon} width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round">
                <circle cx="11" cy="11" r="8"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
              </svg>
              <input
                ref={searchRef}
                className={styles.searchInput}
                placeholder="Scan Barcode or type Brand / Generic / Strength… (F1)"
                value={drugQuery}
                onChange={(e) => searchDrugs(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); void handleSearchEnter(); } }}
                autoFocus
              />
              {drugQuery && (
                <button className={styles.searchClear} onClick={() => { setDrugQuery(""); setDrugResults([]); }}>✕</button>
              )}
            </div>
          </div>

          {customer && <PatientPrivacyCheck customer={customer} onUpdated={setCustomer} />}

          {/* Linked context: patient / prescriber / held bills / note */}
          <div className={styles.contextRow}>
            <button className={`${styles.ctxChip} ${waCount ? styles.ctxChipHeld : ""}`} onClick={() => setWaOpen(true)} title="Prescriptions customers sent on WhatsApp">
              <span className={styles.ctxLabel}>WhatsApp</span>
              <span className={styles.ctxValue}>{waCount ? `${waCount} new` : "Inbox"}</span>
            </button>
            <button className={`${styles.ctxChip} ${customer ? styles.ctxChipOn : ""}`} onClick={() => setModal("customer")}>
              <span className={styles.ctxLabel}>Patient</span>
              <span className={styles.ctxValue}>{customer ? customer.name : "Walk-in"}</span>
              {customer?.clinical_remarks && <span className={styles.ctxAlert} title={customer.clinical_remarks}>⚠ {customer.clinical_remarks}</span>}
              {customer && <span className={styles.ctxX} onClick={(e) => { e.stopPropagation(); setCustomer(null); }}>✕</span>}
            </button>
            <button className={`${styles.ctxChip} ${doctor ? styles.ctxChipOn : ""}`} onClick={() => setModal("doctor")}>
              <span className={styles.ctxLabel}>Prescriber</span>
              <span className={styles.ctxValue}>{doctor ? `Dr. ${doctor.name}` : "None (OTC)"}</span>
              {doctor && <span className={styles.ctxX} onClick={(e) => { e.stopPropagation(); setDoctor(null); }}>✕</span>}
            </button>
            <button className={`${styles.ctxChip} ${prescription ? styles.ctxChipOn : hasRegulated ? styles.ctxChipHeld : ""}`} onClick={() => void openRxPicker()}>
              <span className={styles.ctxLabel}>Prescription</span>
              <span className={styles.ctxValue}>{prescription ? `Rx #${prescription.id} · ${formatDate(prescription.issue_date)}` : hasRegulated ? "REQUIRED" : "None"}</span>
              {prescription && <span className={styles.ctxX} onClick={(e) => { e.stopPropagation(); setPrescription(null); }}>✕</span>}
            </button>
            <button className={`${styles.ctxChip} ${rxFiles.length ? styles.ctxChipOn : ""}`} onClick={() => setRxCopyOpen(true)} title="Keep a copy of the paper prescription with this bill (optional)">
              <span className={styles.ctxLabel}>Rx copy</span>
              <span className={styles.ctxValue}>{rxFiles.length ? `${rxFiles.length} page${rxFiles.length > 1 ? "s" : ""} · queued on sale` : "None"}</span>
              {rxFiles.length > 0 && <span className={styles.ctxX} onClick={(e) => { e.stopPropagation(); setRxFiles([]); setRxNote(""); }}>✕</span>}
            </button>
            <button className={styles.ctxChip} onClick={() => setRxQueueOpen(true)} title="Prescription copies kept today, in queue order">
              <span className={styles.ctxLabel}>Today's</span>
              <span className={styles.ctxValue}>Rx queue</span>
            </button>
            {hasHighRisk && (
              <button className={`${styles.ctxChip} ${verification ? styles.ctxChipOn : styles.ctxChipHeld}`} onClick={() => setModal("verify")}>
                <span className={styles.ctxLabel}>Pharmacist check</span>
                <span className={styles.ctxValue}>{verification ? (verification.self ? `Verified · ${user?.name ?? "you"}` : `Verified · ${verification.username}`) : "REQUIRED"}</span>
              </button>
            )}
            {notes && (
              <button className={`${styles.ctxChip} ${styles.ctxChipOn}`} onClick={() => runFn("note")} title={notes}>
                <span className={styles.ctxLabel}>Note</span>
                <span className={styles.ctxValue}>{notes}</span>
              </button>
            )}
            {heldBills.length > 0 && (
              <button className={`${styles.ctxChip} ${styles.ctxChipHeld}`} onClick={() => setModal("recall")}>
                <span className={styles.ctxLabel}>On hold</span>
                <span className={styles.ctxValue}>{heldBills.length} bill{heldBills.length > 1 ? "s" : ""}</span>
              </button>
            )}
          </div>

          {/* Dispensing Tray */}
          <div className={styles.tray}>
            <div className={styles.trayHeader}>
              <div className={styles.trayTitle}>
                {isRxSale ? "PRESCRIPTION DISPENSING TRAY" : "SALES TRAY"}
                {items.length > 0 && <span className={styles.trayCount}>{items.length} Item{items.length !== 1 ? "s" : ""}</span>}
                {!isRxSale && items.length > 0 && (
                  <span className={styles.otcChip}>OTC</span>
                )}
              </div>
              <div className={styles.trayNote}>FIFO · first in, first out — oldest batch sells first · ↑↓ select line</div>
            </div>

            <div className={styles.trayScroll}>
              <table className={styles.trayTable}>
                <thead>
                  <tr>
                    <th className={styles.thNum}>#</th>
                    <th className={styles.thItem}>ITEM &amp; STRENGTH</th>
                    <th className={styles.thBatch}>BATCH / EXPIRY</th>
                    <th className={styles.thUnit}>SOLD AS</th>
                    <th className={styles.thQty}>QTY</th>
                    <th className={styles.thPrice}>UNIT PRICE</th>
                    <th className={styles.thDisc}>DISC %</th>
                    <th className={styles.thTotal}>LINE TOTAL</th>
                    <th className={styles.thAct}></th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((item, idx) => {
                      const exp = item.batch ? item.batch.expiry_date : item.drug.expiry_date;
                      const bno = item.batch ? item.batch.batch_number : item.drug.batch_number;
                      const warn = expiryWarning(exp);
                      return (
                        <tr
                          key={item.key}
                          className={`${styles.trayRow} ${item.key === selectedId ? styles.trayRowSelected : ""}`}
                          onClick={() => select(item.key)}
                        >
                          <td className={styles.tdNum}>{idx + 1}</td>
                          <td className={styles.tdItem}>
                            <div className={styles.itemName}>{item.drug.brand_name}</div>
                            <div className={styles.itemSub}>{item.drug.generic_name}{item.drug.strength ? ` · ${item.drug.strength}` : ""}</div>
                            {item.directions && <div className={styles.itemDirections}>℞ {item.directions}</div>}
                            <div className={styles.itemBadges}>
                              {item.drug.is_prescription_only && <Badge variant="warning">POM</Badge>}
                              {item.drug.is_high_alert && <Badge variant="danger">High Alert</Badge>}
                              {item.drug.is_narcotic && <Badge variant="danger">Narcotic</Badge>}
                              {isColdChain(item.drug) && <Badge variant="info">2–8°C</Badge>}
                              <SellTag drug={item.drug} compact />
                              <button className={styles.daysBtn} title="How much for N days (Alt+D)"
                                onClick={(e) => { e.stopPropagation(); setCalcFor({ drug: item.drug, initial: { dose: item.dose, frequency_code: item.frequency_code, days: item.days } }); }}>
                                ⏱ {item.days ? `${item.days}d` : "Days"}
                              </button>
                            </div>
                          </td>
                          <td className={styles.tdBatch} onClick={(e) => e.stopPropagation()}>
                            {(() => {
                              // every line can be moved to another batch that still has room
                              const opts = item.batch ? sellableBatches(item.drug).filter((b) => b.id === item.batch!.id || batchRoom(item.drug, b) >= item.units_per) : [];
                              return opts.length > 1 ? (
                                <select className={styles.batchSelect} value={item.batch!.id} title="Batch for this line"
                                  onChange={(e) => { const moved = changeBatch(item.key, Number(e.target.value)); if (moved < item.quantity) notify(moved ? `Only ${moved} fit in that batch — the rest stays on ${bno}` : "That batch has no room left", "warn"); }}>
                                  {opts.map((b) => <option key={b.id} value={b.id}>{b.batch_number ?? "—"} · exp {b.expiry_date ? formatDate(b.expiry_date) : "—"} · {formatCurrency(priceFor(item.drug, b, item.sale_unit))}</option>)}
                                </select>
                              ) : bno ? <div className={styles.batchNum}>{bno}</div> : null;
                            })()}
                            {item.batch && <div className={styles.batchLeft}>{item.batch.quantity_remaining - item.quantity * item.units_per} {baseUnit(item.drug)}s left in batch</div>}
                            {exp && (
                              <div className={styles.expiryDate} style={{ color: warn === "danger" ? "var(--color-danger)" : warn === "warning" ? "var(--color-warning)" : undefined }}>
                                Exp: {formatDate(exp)}
                              </div>
                            )}
                          </td>
                          <td className={styles.tdUnit} onClick={(e) => e.stopPropagation()}>
                            {allowedUnits(item.drug).length > 1 ? (
                              <select className={styles.unitSelect} value={item.sale_unit} onChange={(e) => changeUnit(item.key, e.target.value as SaleUnit)}>
                                {allowedUnits(item.drug).map((u) => <option key={u} value={u}>{unitChoice(item.drug, u)}</option>)}
                              </select>
                            ) : <span className={styles.unitText} title="Set units per card / pack in the ERP Drug Catalog to sell this item by card or pack">{unitChoice(item.drug, item.sale_unit)}</span>}
                          </td>
                          <td className={styles.tdQty}>
                            <div className={styles.qtyControl}>
                              <button className={styles.qtyBtn} onClick={() => updateQuantity(item.key, item.quantity - 1)}>−</button>
                              <span className={styles.qtyVal}>{item.quantity}</span>
                              <button
                                className={styles.qtyBtn}
                                onClick={() => updateQuantity(item.key, item.quantity + 1)}
                              >+</button>
                            </div>
                          </td>
                          <td className={styles.tdPrice}>{formatCurrency(item.unit_price)}</td>
                          <td className={styles.tdDisc}>
                            <input
                              className={styles.discInput}
                              type="number"
                              min={0}
                              max={100}
                              step={0.5}
                              value={item.discount_rate}
                              onChange={(e) => updateDiscount(item.key, parseFloat(e.target.value) || 0)}
                            />
                            <span className={styles.discPct}>%</span>
                          </td>
                          <td className={styles.tdTotal}>{formatCurrency(item.line_total)}</td>
                          <td className={styles.tdAct}>
                            <button className={styles.removeBtn} onClick={(e) => { e.stopPropagation(); removeItem(item.key); }} title="Remove item">✕</button>
                          </td>
                        </tr>
                      );
                  })}
                </tbody>
              </table>
              {items.length === 0 && (
                <div className={styles.trayEmpty}>
                  Scan a barcode or search to start a sale
                  <span className={styles.trayEmptyHint}>F1 search · F2 price check · F7 recall held bill · ? shortcuts</span>
                </div>
              )}
            </div>
          </div>

          {/* ── On-screen keyboard ──────────────────────────────────────── */}
          <div className={styles.keyboardBar}>

            {/* QWERTY side — LEFT */}
            <div className={styles.qwertySection}>
              {[
                ['Q','W','E','R','T','Y','U','I','O','P'],
                ['A','S','D','F','G','H','J','K','L'],
                ['SHIFT','Z','X','C','V','B','N','M','⌫'],
                ['CTRL','ALT','SPACE','ENTER'],
              ].map((row, ri) => (
                <div key={ri} className={styles.kbRow}>
                  {row.map((k) => (
                    <button
                      key={k}
                      className={[
                        styles.kbKey,
                        k === 'SPACE'  ? styles.kbSpace     : '',
                        k === '⌫'     ? styles.kbBackspace  : '',
                        k === 'SHIFT'  ? styles.kbMod       : '',
                        k === 'CTRL'   ? styles.kbMod       : '',
                        k === 'ALT'    ? styles.kbMod       : '',
                        k === 'ENTER'  ? styles.kbEnter     : '',
                      ].join(' ')}
                      onMouseDown={(e) => { e.preventDefault(); handleKbKey(k); }}
                    >
                      {k === 'SPACE' ? '' : k}
                    </button>
                  ))}
                </div>
              ))}
            </div>

            {/* Function keys side (12 slots, 3×4) — RIGHT */}
            <div className={styles.fnSection}>
              {FN_BUTTONS.map((btn) => {
                const needsLine = btn.action === "qty" || btn.action === "lineDisc" || btn.action === "voidLine";
                const needsItems = btn.action === "hold" || btn.action === "billDisc";
                const disabled = (needsLine && !selectedItem) || (needsItems && !items.length);
                return (
                  <button
                    key={btn.action}
                    className={`${styles.fnKey} ${styles[`fnKey_${btn.color}`]}`}
                    disabled={disabled}
                    onMouseDown={(e) => { e.preventDefault(); runFn(btn.action); }}
                  >
                    <span className={styles.fnKeyLabel}>
                      {btn.label}
                      {btn.action === "recall" && heldBills.length > 0 && <span className={styles.fnBadge}>{heldBills.length}</span>}
                    </span>
                    <span className={styles.fnKeySub}>{btn.sub}</span>
                  </button>
                );
              })}
            </div>

          </div>

        </div>
      </div>{/* end mainLeft */}
      </div>{/* end leftCol */}

        {/* ── Right: billing panel ─────────────────────────────────────────── */}
        <div className={styles.billing}>

          {/* ── Net total strip ──────────────────────────────────────────── */}
          <div className={styles.netStrip}>
            <div className={styles.netStripLeft}>
              <span className={styles.netStripLabel}>NET PAYABLE</span>
              <span className={styles.netStripSub}>
                {customer ? `${customer.name} · ${customer.loyalty_points} pts` : "Walk-in"}
              </span>
            </div>
            <span className={styles.netStripAmount}>{formatCurrency(netTotal)}</span>
          </div>

          {/* ── Bill breakdown ───────────────────────────────────────────── */}
          <div className={styles.billSummary}>
            <div><span>Items / Qty</span><span>{items.length} / {itemCount}</span></div>
            <div><span>Sub total</span><span>{formatCurrency(subtotal())}</span></div>
            {lineDiscTotal > 0.004 && <div><span>Line discounts</span><span className={styles.billNeg}>−{formatCurrency(lineDiscTotal)}</span></div>}
            {billDiscount > 0 && (
              <div>
                <span>Bill discount <button className={styles.billX} onClick={() => setBillDiscount(0)} title="Remove bill discount">✕</button></span>
                <span className={styles.billNeg}>−{formatCurrency(billDiscount)}</span>
              </div>
            )}
          </div>

          {/* ── Action buttons grid (3 × 4) ──────────────────────────────── */}
          <div className={styles.actionGrid}>
            {ACTION_BUTTONS.map((btn) => (
              <button key={btn.action} className={styles.actionBtn} onClick={() => void runAction(btn.action)}>
                <span className={styles.actionBtnLabel}>{btn.label}</span>
                {btn.sub && <span className={styles.actionBtnSub}>{btn.sub}</span>}
              </button>
            ))}
          </div>

          {/* ── Numpad + display ─────────────────────────────────────────── */}
          <div className={styles.numpadSection}>

            {/* Amount display */}
            <div className={styles.numpadDisplay}>
              <span className={styles.numpadDisplayLabel}>
                CASH TENDERED
              </span>
              <span className={styles.numpadDisplayValue}>
                Rs.&nbsp;{cashTendered || "0"}
              </span>
              {tendered > 0 && (
                <span className={`${styles.numpadChange} ${change < 0 ? styles.numpadChangeNeg : ""}`}>
                  {change >= 0 ? `Change  Rs. ${change.toFixed(2)}` : "⚠ Insufficient"}
                </span>
              )}
            </div>

            {/* Numpad keys */}
            <div className={styles.numpad}>
              {["7","8","9","4","5","6","1","2","3",".","0","⌫"].map((k) => (
                <button
                  key={k}
                  className={`${styles.numpadKey} ${k === "⌫" ? styles.numpadBackspace : ""}`}
                  onClick={() => handleNumpad(k)}
                >
                  {k}
                </button>
              ))}
            </div>

          </div>

          {/* ── Checkout ─────────────────────────────────────────────────── */}
          <div className={styles.checkoutSection}>
            <button
              className={styles.checkoutBtn}
              disabled={items.length === 0 || submitting}
              onClick={startCheckout}
            >
              {submitting ? "Processing…" : `Complete Sale (F12) · ${formatCurrency(netTotal)}`}
            </button>
            {items.length > 0 && (
              <button className={styles.clearBtn} onClick={() => { clearCart(); setCheckoutError(null); }}>Void / Clear All</button>
            )}
          </div>
        </div>

      {/* ══ MODALS ═════════════════════════════════════════════════════════════ */}

      {/* Customer search modal */}
      <Modal open={modal === "customer"} onClose={closeModal} title={hasRegulated ? "Select Patient (required for POM / High Alert / Narcotic)" : "Select Patient"} size="sm">
        <div className={styles.modalHint}>Leave empty to proceed as walk-in customer.</div>
        <div className={styles.modalSearch}>
          <input
            className={styles.modalSearchInput}
            placeholder="Search by name or phone…"
            value={customerQuery}
            onChange={(e) => searchCustomers(e.target.value)}
            autoFocus
          />
        </div>
        {customerResults.map((c) => (
          <div key={c.id} className={styles.entityRow} onClick={() => selectCustomer(c)}>
            <div className={styles.entityName}>{c.name}</div>
            <div className={styles.entitySub}>{c.contact_number} · {c.loyalty_points} loyalty pts{c.clinical_remarks ? ` · ⚠ ${c.clinical_remarks}` : ""}</div>
          </div>
        ))}
        {customerQuery.length >= 2 && customerResults.length === 0 && (
          <div className={styles.modalEmpty}>No patients found</div>
        )}
        <div className={styles.modalFooter}>
          <Button variant="secondary" onClick={() => void runAction("newPatient")}>+ Register New Patient</Button>
          <Button variant="secondary" onClick={() => { setCustomer(null); closeModal(); }}>Continue as Walk-in</Button>
        </div>
      </Modal>

      {/* Doctor search modal */}
      <Modal open={modal === "doctor"} onClose={closeModal} title={hasNarcotic ? "Link Prescriber (required for narcotics)" : "Link Prescriber"} size="sm">
        <div className={styles.modalHint}>Required only for POM / prescription medicines.</div>
        <div className={styles.modalSearch}>
          <input
            className={styles.modalSearchInput}
            placeholder="Search by name or SLMC number…"
            value={doctorQuery}
            onChange={(e) => searchDoctors(e.target.value)}
            autoFocus
          />
        </div>
        {doctorResults.map((d) => (
          <div key={d.id} className={styles.entityRow} onClick={() => selectDoctor(d)}>
            <div className={styles.entityName}>Dr. {d.name}{d.slmc_reg_no && <span className={styles.slmcInline}>SLMC: {d.slmc_reg_no}</span>}</div>
            <div className={styles.entitySub}>{[d.specialization, d.hospital].filter(Boolean).join(" · ")}</div>
          </div>
        ))}
        {doctorQuery.length >= 2 && doctorResults.length === 0 && (
          <div className={styles.modalEmpty}>No prescribers found</div>
        )}
        <div className={styles.modalFooter}>
          <Button variant="secondary" onClick={() => { setDoctor(null); closeModal(); }}>Skip — OTC Sale</Button>
        </div>
      </Modal>

      {/* Price check */}
      <Modal open={modal === "priceCheck"} onClose={closeModal} title="Price Check (F2)" size="md">
        <div className={styles.modalHint}>Look up price, stock and expiry without adding to the bill.</div>
        <div className={styles.modalSearch}>
          <input className={styles.modalSearchInput} placeholder="Brand, generic or item code…" value={pcQuery} onChange={(e) => searchPriceCheck(e.target.value)} autoFocus />
        </div>
        {pcResults.map((d) => {
          const w = expiryWarning(d.expiry_date);
          return (
            <div key={d.id} className={styles.pcRow}>
              <div className={styles.pcMain}>
                <div className={styles.entityName}>
                  {d.brand_name}
                  {d.is_prescription_only && <span className={styles.pomTag}>POM</span>}
                  {d.is_narcotic && <span className={styles.alertTag}>NARCOTIC</span>}
                </div>
                <div className={styles.entitySub}>{d.generic_name}{d.strength ? ` · ${d.strength}` : ""} · {d.dosage_form} · Code {d.item_code}</div>
                <div className={styles.entitySub}>
                  Batch {d.batch_number ?? "—"} ·{" "}
                  <span style={{ color: w === "danger" ? "var(--color-danger)" : w === "warning" ? "var(--color-warning)" : undefined }}>
                    Exp {d.expiry_date ? formatDate(d.expiry_date) : "—"}
                  </span>
                  {d.storage_requirements ? ` · ${d.storage_requirements}` : ""}
                </div>
              </div>
              <div className={styles.pcSide}>
                <div className={styles.pcPrice}>{formatCurrency(d.unit_price)}</div>
                <div className={styles.entitySub} style={{ color: d.quantity <= d.reorder_level ? "var(--color-danger)" : undefined }}>Stock {d.quantity}</div>
                <Button variant="secondary" onClick={() => { closeModal(); handleAddDrug(d); }}>Add</Button>
              </div>
            </div>
          );
        })}
        {pcQuery.length >= 2 && pcResults.length === 0 && <div className={styles.modalEmpty}>No items found</div>}
      </Modal>

      {/* Change quantity */}
      <Modal open={modal === "qty"} onClose={closeModal} title={`Change Quantity — ${selectedItem?.drug.brand_name ?? ""}`} size="sm"
        footer={<>
          <Button variant="secondary" onClick={closeModal}>Cancel</Button>
          <Button onClick={applyQty}>Apply</Button>
        </>}>
        <input className={styles.bigInput} type="number" min={0} value={inputVal} onChange={(e) => { setInputVal(e.target.value); setModalError(null); }} autoFocus
          onKeyDown={(e) => { if (e.key === "Enter") applyQty(); }} />
        <div className={styles.quickRow}>
          {[1, 2, 3, 5, 10, 20, 30, 60].map((n) => <button key={n} className={styles.quickChip} onClick={() => setInputVal(String(n))}>{n}</button>)}
        </div>
        <div className={styles.entitySub}>Sellable stock: {selectedItem ? sellableQty(selectedItem.drug) : 0} · beyond this batch the next batch is added FIFO · Enter 0 to remove</div>
        {modalError && <div className={styles.modalErr}>{modalError}</div>}
      </Modal>

      {/* Line discount */}
      <Modal open={modal === "lineDisc"} onClose={closeModal} title={`Line Discount — ${selectedItem?.drug.brand_name ?? ""}`} size="sm"
        footer={<>
          <Button variant="secondary" onClick={closeModal}>Cancel</Button>
          <Button onClick={() => {
            const r = Number(inputVal || 0);
            if (!selectedItem || !Number.isFinite(r) || r < 0 || r > 100) { setModalError("Enter 0–100 %"); return; }
            updateDiscount(selectedItem.key, r);
            closeModal();
          }}>Apply</Button>
        </>}>
        <div className={styles.inputWithUnit}>
          <input className={styles.bigInput} type="number" min={0} max={100} step={0.5} value={inputVal} onChange={(e) => { setInputVal(e.target.value); setModalError(null); }} autoFocus />
          <span>%</span>
        </div>
        <div className={styles.quickRow}>
          {[0, 2.5, 5, 10, 15, 20].map((n) => <button key={n} className={styles.quickChip} onClick={() => setInputVal(String(n))}>{n}%</button>)}
        </div>
        {modalError && <div className={styles.modalErr}>{modalError}</div>}
      </Modal>

      {/* Bill discount */}
      <Modal open={modal === "billDisc"} onClose={closeModal} title="Bill Discount (F10)" size="sm"
        footer={<>
          {billDiscount > 0 && <Button variant="secondary" onClick={() => { setBillDiscount(0); closeModal(); }}>Remove</Button>}
          <Button variant="secondary" onClick={closeModal}>Cancel</Button>
          <Button onClick={() => {
            const v = Number(inputVal || 0);
            const base = items.reduce((s, i) => s + i.line_total, 0);
            if (!Number.isFinite(v) || v < 0) { setModalError("Enter a valid value"); return; }
            if (discMode === "pct" && v > 100) { setModalError("Percentage cannot exceed 100"); return; }
            const amt = discMode === "pct" ? (base * v) / 100 : v;
            if (amt > base) { setModalError("Discount exceeds bill value"); return; }
            setBillDiscount(+amt.toFixed(2));
            closeModal();
          }}>Apply</Button>
        </>}>
        <div className={styles.segment}>
          <button className={discMode === "amt" ? styles.segOn : ""} onClick={() => setDiscMode("amt")}>Rs. amount</button>
          <button className={discMode === "pct" ? styles.segOn : ""} onClick={() => setDiscMode("pct")}>Percent %</button>
        </div>
        <div className={styles.inputWithUnit}>
          <input className={styles.bigInput} type="number" min={0} step={discMode === "pct" ? 0.5 : 1} value={inputVal} onChange={(e) => { setInputVal(e.target.value); setModalError(null); }} autoFocus />
          <span>{discMode === "pct" ? "%" : "Rs."}</span>
        </div>
        <div className={styles.entitySub}>Applied after line discounts. Bill value: {formatCurrency(items.reduce((s, i) => s + i.line_total, 0))}</div>
        {modalError && <div className={styles.modalErr}>{modalError}</div>}
      </Modal>

      {/* Bill note */}
      <Modal open={modal === "note"} onClose={closeModal} title="Bill Note (Alt+N)" size="sm"
        footer={<>
          <Button variant="secondary" onClick={closeModal}>Cancel</Button>
          <Button onClick={() => { setNotes(inputVal.trim()); closeModal(); }}>Save</Button>
        </>}>
        <textarea className={styles.noteArea} rows={4} maxLength={300} value={inputVal} onChange={(e) => setInputVal(e.target.value)} autoFocus
          placeholder="e.g. Counselled on dosage; patient to return for balance quantity…" />
        <div className={styles.entitySub}>Printed on the receipt and saved with the invoice.</div>
      </Modal>

      {/* Hold bill */}
      <Modal open={modal === "hold"} onClose={closeModal} title="Hold Bill (F6)" size="sm"
        footer={<>
          <Button variant="secondary" onClick={closeModal}>Cancel</Button>
          <Button onClick={() => { holdBill(inputVal.trim()); setCashTendered(""); notify("Bill put on hold"); closeModal(); }}>Hold</Button>
        </>}>
        <div className={styles.modalHint}>Park this bill and serve the next customer. Recall it any time with F7.</div>
        <input className={styles.modalSearchInput} placeholder="Label (optional) — e.g. patient name, waiting for Rx" value={inputVal} onChange={(e) => setInputVal(e.target.value)} autoFocus
          onKeyDown={(e) => { if (e.key === "Enter") { holdBill(inputVal.trim()); setCashTendered(""); notify("Bill put on hold"); closeModal(); } }} />
        <div className={styles.entitySub} style={{ marginTop: 8 }}>{items.length} line(s) · {formatCurrency(netTotal)}</div>
      </Modal>

      {/* Recall bill */}
      <Modal open={modal === "recall"} onClose={closeModal} title="Recall Held Bill (F7)" size="md">
        {heldBills.length === 0 && <div className={styles.modalEmpty}>No bills on hold</div>}
        {items.length > 0 && heldBills.length > 0 && (
          <div className={styles.modalHint}>The current tray is not empty — hold or clear it before recalling another bill.</div>
        )}
        {heldBills.map((b) => (
          <div key={b.id} className={styles.heldRow}>
            <div className={styles.pcMain}>
              <div className={styles.entityName}>{b.label}</div>
              <div className={styles.entitySub}>
                {formatDateTime(b.held_at)} · {b.items.length} line(s) · {formatCurrency(Math.max(0, b.items.reduce((s, i) => s + i.line_total, 0) - b.bill_discount))}
                {b.doctor ? ` · Dr. ${b.doctor.name}` : ""}
              </div>
              <div className={styles.entitySub}>{b.items.map((i) => `${i.drug.brand_name} ×${i.quantity}`).join(", ")}</div>
            </div>
            <div className={styles.heldActions}>
              <Button disabled={items.length > 0} onClick={() => { recallBill(b.id); notify(`Recalled "${b.label}"`); closeModal(); }}>Recall</Button>
              <Button variant="secondary" onClick={() => deleteHeld(b.id)}>Discard</Button>
            </div>
          </div>
        ))}
      </Modal>

      {/* Recent sales / void picker */}
      <Modal open={modal === "sales"} onClose={closeModal}
        title={salesMode === "void" ? "Void Invoice — select today's sale" : salesMode === "return" ? "Sales Return — select invoice" : "Today's Sales"} size="lg">
        {salesLoading && <div className={styles.modalEmpty}>Loading…</div>}
        {!salesLoading && sales.length === 0 && <div className={styles.modalEmpty}>No sales recorded today</div>}
        {modalError && <div className={styles.modalErr}>{modalError}</div>}
        {!salesLoading && sales.length > 0 && (
          <table className={styles.salesTable}>
            <thead><tr><th>Invoice</th><th>Time</th><th>Patient</th><th>Mode</th><th className={styles.r}>Total</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {sales.map((s) => (
                <tr key={s.id} className={activeInvoice?.id === s.id ? styles.salesRowOn : ""}>
                  <td>{s.invoice_number}</td>
                  <td>{new Date(s.created_at).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}</td>
                  <td>{s.customer?.name ?? "Walk-in"}</td>
                  <td>{PAY_LABEL[s.payment_mode] ?? s.payment_mode}</td>
                  <td className={styles.r}>{formatCurrency(s.total_amount)}</td>
                  <td>{s.status === "cancelled" ? <Badge variant="danger">Voided</Badge> : <Badge variant="success">Paid</Badge>}</td>
                  <td className={styles.salesActs}>
                    <button className={styles.linkBtn} onClick={async () => { try { printInvoice(await invoiceService.getById(s.id)); } catch { notify("Could not load invoice", "err"); } }}>Print</button>
                    {s.status !== "cancelled" && salesMode !== "view" && (
                      <button className={styles.linkBtn} onClick={() => void pickInvoice(s)}>{salesMode === "void" ? "Void" : "Return"}</button>
                    )}
                    {salesMode === "view" && <button className={styles.linkBtn} onClick={() => void addInvoiceToCart(s.id)}>Repeat</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {salesMode === "void" && activeInvoice && (
          <div className={styles.voidBox}>
            <div className={styles.entityName}>Void {activeInvoice.invoice_number} · {formatCurrency(activeInvoice.total_amount)}</div>
            <div className={styles.entitySub}>Stock for all {activeInvoice.items.length} line(s) will be returned to inventory. This cannot be undone.</div>
            <input className={styles.modalSearchInput} placeholder="Reason for void (required)" value={voidReason} onChange={(e) => setVoidReason(e.target.value)} autoFocus />
            <div className={styles.modalFooter}>
              <Button variant="secondary" onClick={() => setActiveInvoice(null)}>Back</Button>
              <Button variant="danger" disabled={modalBusy} onClick={() => void submitVoid()}>{modalBusy ? "Voiding…" : "Confirm Void"}</Button>
            </div>
          </div>
        )}
      </Modal>

      {/* Sales return lines */}
      <Modal open={modal === "return"} onClose={closeModal} title={`Sales Return — ${activeInvoice?.invoice_number ?? ""}`} size="lg"
        footer={<>
          <Button variant="secondary" onClick={() => setModal("sales")}>Back</Button>
          <Button disabled={modalBusy} onClick={() => void submitReturn()}>{modalBusy ? "Saving…" : "Record Return"}</Button>
        </>}>
        <div className={styles.modalHint}>Returns are recorded as pending; stock is restored when a manager approves them in the ERP.</div>
        <table className={styles.salesTable}>
          <thead><tr><th>Item</th><th className={styles.r}>Sold</th><th className={styles.r}>Unit (net)</th><th className={styles.r}>Return qty</th><th className={styles.r}>Refund</th></tr></thead>
          <tbody>
            {activeInvoice?.items.map((l) => {
              const unitNet = l.line_total / l.quantity;
              const q = returnQty[l.id] ?? 0;
              return (
                <tr key={l.id}>
                  <td>{l.drug?.brand_name ?? `Item #${l.drug_id}`}</td>
                  <td className={styles.r}>{l.quantity}</td>
                  <td className={styles.r}>{formatCurrency(unitNet)}</td>
                  <td className={styles.r}>
                    <input className={styles.discInput} type="number" min={0} max={l.quantity} value={q || ""}
                      onChange={(e) => setReturnQty((p) => ({ ...p, [l.id]: Math.min(l.quantity, Math.max(0, Math.floor(Number(e.target.value) || 0))) }))} />
                  </td>
                  <td className={styles.r}>{formatCurrency(unitNet * q)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className={styles.returnMeta}>
          <select className={styles.modalSearchInput} value={returnReason} onChange={(e) => setReturnReason(e.target.value as SalesReturnReason)}>
            {RETURN_REASONS.map((r) => <option key={r.value} value={r.value}>{r.label}</option>)}
          </select>
          <input className={styles.modalSearchInput} placeholder="Notes (optional)" value={returnNote} onChange={(e) => setReturnNote(e.target.value)} />
        </div>
        <div className={styles.entityName} style={{ justifyContent: "flex-end" }}>
          Total refund: {formatCurrency(activeInvoice?.items.reduce((s, l) => s + (l.line_total / l.quantity) * (returnQty[l.id] ?? 0), 0) ?? 0)}
        </div>
        {modalError && <div className={styles.modalErr}>{modalError}</div>}
      </Modal>

      {/* X-report */}
      <Modal open={modal === "xreport"} onClose={closeModal} title="Day Summary (X-Report)" size="sm"
        footer={<><Button variant="secondary" onClick={closeModal}>Close</Button><Button disabled={salesLoading} onClick={printXReport}>Print</Button></>}>
        {salesLoading ? <div className={styles.modalEmpty}>Loading…</div> : (
          <div className={styles.billSummary} style={{ border: 0, padding: 0 }}>
            <div><span>Invoices</span><span>{xr.count}</span></div>
            <div><span>Voided</span><span>{xr.voided}</span></div>
            <div><span>Gross sales</span><span>{formatCurrency(xr.gross)}</span></div>
            <div><span>Discounts</span><span className={styles.billNeg}>−{formatCurrency(xr.disc)}</span></div>
            <div className={styles.billTotalRow}><span>Net sales</span><span>{formatCurrency(xr.net)}</span></div>
            {Object.entries(xr.byMode).map(([k, v]) => <div key={k}><span>{k} ({v.n})</span><span>{formatCurrency(v.amt)}</span></div>)}
          </div>
        )}
        {modalError && <div className={styles.modalErr}>{modalError}</div>}
      </Modal>

      {/* New patient */}
      <Modal open={modal === "newPatient"} onClose={closeModal} title="Register New Patient" size="sm"
        footer={<><Button variant="secondary" onClick={closeModal}>Cancel</Button><Button disabled={modalBusy} onClick={() => void submitNewPatient()}>{modalBusy ? "Saving…" : "Register & Link"}</Button></>}>
        <div className={styles.formGrid}>
          <label>Full name *<input className={styles.modalSearchInput} value={np.name} onChange={(e) => setNp({ ...np, name: e.target.value })} autoFocus /></label>
          <label>Contact number *<input className={styles.modalSearchInput} inputMode="tel" value={np.contact_number} onChange={(e) => setNp({ ...np, contact_number: e.target.value })} /></label>
          <label>Gender
            <select className={styles.modalSearchInput} value={np.gender} onChange={(e) => setNp({ ...np, gender: e.target.value as Gender | "" })}>
              <option value="">—</option><option value="male">Male</option><option value="female">Female</option><option value="other">Other</option>
            </select>
          </label>
          <label>Date of birth<input className={styles.modalSearchInput} type="date" value={np.dob} onChange={(e) => setNp({ ...np, dob: e.target.value })} /></label>
          <label className={styles.formWide}>Allergies / clinical remarks<input className={styles.modalSearchInput} placeholder="e.g. Penicillin allergy" value={np.clinical_remarks} onChange={(e) => setNp({ ...np, clinical_remarks: e.target.value })} /></label>
          <PrivacyConsent value={npPrivacy} onChange={setNpPrivacy} dob={np.dob} />
        </div>
        {modalError && <div className={styles.modalErr}>{modalError}</div>}
      </Modal>

      {/* Patient history */}
      <Modal open={modal === "history"} onClose={closeModal} title={`Purchase History — ${customer?.name ?? ""}`} size="lg">
        {customer?.clinical_remarks && <div className={styles.modalErr}>⚠ {customer.clinical_remarks}</div>}
        {history.length === 0 && !modalError && <div className={styles.modalEmpty}>No previous purchases</div>}
        {modalError && <div className={styles.modalErr}>{modalError}</div>}
        {history.length > 0 && (
          <table className={styles.salesTable}>
            <thead><tr><th>Date</th><th>Invoice</th><th className={styles.r}>Lines</th><th className={styles.r}>Total</th><th>Status</th><th></th></tr></thead>
            <tbody>
              {history.map((h) => (
                <tr key={h.id}>
                  <td>{formatDateTime(h.created_at)}</td>
                  <td>{h.invoice_number}</td>
                  <td className={styles.r}>{h.items.length}</td>
                  <td className={styles.r}>{formatCurrency(h.total_amount)}</td>
                  <td>{h.status === "cancelled" ? <Badge variant="danger">Voided</Badge> : <Badge variant="success">Paid</Badge>}</td>
                  <td className={styles.salesActs}>
                    {h.status !== "cancelled" && <button className={styles.linkBtn} onClick={() => void addInvoiceToCart(h.id)}>Repeat</button>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Modal>

      {/* Shortcuts help */}
      <Modal open={modal === "help"} onClose={closeModal} title="Keyboard Shortcuts" size="md">
        <div className={styles.helpGrid}>
          {[
            ["F1", "Drug search"], ["F2", "Price check"], ["F3", "Reprint last receipt"], ["F4", "Link patient"],
            ["F5", "Link prescriber"], ["F6", "Hold bill"], ["F7", "Recall held bill"], ["F8", "Change qty (selected line)"],
            ["F9", "Line discount"], ["F10", "Bill discount"], ["F11", "Full screen"], ["Alt+S", "Scan prescription photo"], ["F12", "Complete sale"],
            ["↑ / ↓", "Select tray line"], ["DEL", "Void selected line"], ["ALT+N", "Bill note"], ["CTRL+DEL", "New sale"],
            ["ALT+D", "How much for N days (selected line)"], ["ALT+Q", "Days quote for the whole bill"],
            ["ENTER", "Add scanned / single match"], ["ESC", "Close dialog"], ["?", "This help"],
          ].map(([k, v]) => (
            <div key={k} className={styles.helpRow}><kbd>{k}</kbd><span>{v}</span></div>
          ))}
        </div>
      </Modal>

      {/* Confirm new sale */}
      <Modal open={modal === "confirmNew"} onClose={closeModal} title="Start New Sale?" size="sm"
        footer={<>
          <Button variant="secondary" onClick={() => { closeModal(); runFn("hold"); }}>Hold Instead</Button>
          <Button variant="danger" onClick={() => { clearCart(); setCashTendered(""); setCheckoutError(null); closeModal(); }}>Discard Bill</Button>
        </>}>
        <div className={styles.pomMsg}>The current bill has {items.length} line(s) worth {formatCurrency(netTotal)}. Discard it or put it on hold?</div>
      </Modal>

      {/* Prescription picker */}
      <Modal open={modal === "rx"} onClose={closeModal} title={`Prescriptions — ${customer?.name ?? ""}`} size="md">
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {rxList.length === 0 && <div className={styles.pomMsg}>No prescriptions on file for this patient.</div>}
          {rxList.map((rx) => {
            const until = rxValidUntil(rx);
            const expired = until < new Date();
            const noScan = !rx.scan_file_path;
            const disabled = expired || noScan;
            return (
              <button key={rx.id} disabled={disabled}
                onClick={() => { setPrescription(rx); setCheckoutError(null); closeModal(); notify(`Prescription #${rx.id} linked`); }}
                style={{ textAlign: "left", padding: "10px 12px", borderRadius: 8, border: `1.5px solid ${prescription?.id === rx.id ? "#1A7F43" : "#CBD5E1"}`, background: disabled ? "#F1F5F9" : "#fff", cursor: disabled ? "not-allowed" : "pointer", opacity: disabled ? 0.65 : 1 }}>
                <div style={{ fontWeight: 800 }}>Rx #{rx.id} · issued {formatDate(rx.issue_date)} · {rx.reproduce_type === "recurrent" ? "Recurrent" : "One time"}</div>
                <div style={{ fontSize: 12, color: "#334155" }}>
                  Valid until {formatDate(until.toISOString())}{expired ? " — EXPIRED" : ""}{noScan ? " — NO SCAN (upload in ERP)" : ""}
                </div>
                {rx.drug_details_text && <div style={{ fontSize: 12, color: "#5B6B80", marginTop: 2 }}>{rx.drug_details_text.slice(0, 120)}</div>}
              </button>
            );
          })}
        </div>
        <div className={styles.pomActions} style={{ marginTop: 12 }}>
          <Button variant="secondary" onClick={closeModal}>Close</Button>
          <Button variant="primary" onClick={() => setModal("newRx")}>+ New Prescription (scan)</Button>
        </div>
      </Modal>

      {/* New prescription with scan + OCR */}
      <Modal open={modal === "newRx"} onClose={closeModal} title="New Prescription" size="lg">
        {customer && (
          <PrescriptionForm
            customerId={customer.id}
            customerName={`${customer.name} · ${customer.contact_number}`}
            initialDoctor={doctor ? { id: doctor.id, name: doctor.name, slmc_reg_no: doctor.slmc_reg_no, specialization: doctor.specialization } : null}
            onCancel={() => setModal("rx")}
            onSaved={(rx) => { setPrescription(rx); setCheckoutError(null); closeModal(); notify(`Prescription #${rx.id} saved and linked`); }}
          />
        )}
      </Modal>

      {/* Pharmacist verification for High Alert / Narcotic */}
      <Modal open={modal === "verify"} onClose={closeModal} title="Pharmacist Verification Required" size="sm">
        <div className={styles.pomBody}>
          <div className={styles.pomIcon}>⚠</div>
          <div className={styles.pomMsg}>
            This bill contains <strong>{hasNarcotic ? "Narcotic" : "High Alert"}</strong> medicine:
            {" "}{items.filter((i) => i.drug.is_high_alert || i.drug.is_narcotic).map((i) => i.drug.brand_name).join(", ")}.
            The prescription must be validated and confirmed by a pharmacist before issuing.
          </div>
        </div>
        {canSelfVerify && (
          <label style={{ display: "flex", gap: 8, alignItems: "flex-start", margin: "10px 0", fontWeight: 600, fontSize: 14 }}>
            <input type="checkbox" checked={verifySelf} onChange={(e) => setVerifySelf(e.target.checked)} />
            I, {user?.name}, have checked the prescription, dose and patient, and confirm this supply.
          </label>
        )}
        {!verifySelf && (
          <div style={{ display: "flex", flexDirection: "column", gap: 8, marginTop: 6 }}>
            <div className={styles.modalHint}>{canSelfVerify ? "Or have another pharmacist confirm:" : "A pharmacist must confirm with their own login:"}</div>
            <input className={styles.modalSearchInput} placeholder="Pharmacist username" value={verifyUser} onChange={(e) => setVerifyUser(e.target.value)} autoComplete="off" />
            <input className={styles.modalSearchInput} type="password" placeholder="Pharmacist password" value={verifyPass} onChange={(e) => setVerifyPass(e.target.value)} autoComplete="new-password" />
          </div>
        )}
        <div className={styles.pomActions}>
          <Button variant="secondary" onClick={closeModal}>Cancel</Button>
          <Button variant="primary"
            disabled={!verifySelf && (!verifyUser.trim() || !verifyPass)}
            onClick={() => {
              setVerification(verifySelf ? { self: true } : { self: false, username: verifyUser.trim(), password: verifyPass });
              setVerifyPass("");
              closeModal();
              notify("Verification recorded — press Complete Sale", "ok");
            }}>Confirm</Button>
        </div>
      </Modal>

      {/* Batch chooser — shown when the product has more than one batch in stock */}
      <Modal open={!!batchPick} onClose={() => { setBatchPick(null); searchRef.current?.focus(); }} title={`Choose batch — ${batchPick?.brand_name ?? ""}`} size="md">
        {batchPick && (() => {
          const d = batchPick, per = unitsPer(d, defaultUnit(d));
          const list = sellableBatches(d).filter((b) => batchRoom(d, b) >= per);
          const go = (b: DrugBatch) => finishAdd(d, b.id);
          return (
            <div tabIndex={0} autoFocus className={styles.batchPick}
              ref={(el) => el?.focus()}
              onKeyDown={(e) => {
                if (e.key === "ArrowDown") { e.preventDefault(); setBatchIdx((i) => Math.min(i + 1, list.length - 1)); }
                else if (e.key === "ArrowUp") { e.preventDefault(); setBatchIdx((i) => Math.max(i - 1, 0)); }
                else if (e.key === "Enter" && list[batchIdx]) { e.preventDefault(); go(list[batchIdx]); }
              }}>
              <div className={styles.batchPickHint}>Oldest batch is first (FIFO). ↑↓ to move · Enter to add · click a batch</div>
              <table className={styles.batchPickTable}>
                <thead><tr><th>Batch</th><th>Expiry</th><th>Left</th><th>Price</th><th /></tr></thead>
                <tbody>
                  {list.map((b, i) => {
                    const warn = expiryWarning(b.expiry_date);
                    return (
                      <tr key={b.id} className={i === batchIdx ? styles.batchPickOn : undefined} onMouseEnter={() => setBatchIdx(i)} onClick={() => go(b)}>
                        <td><b>{b.batch_number ?? "—"}</b>{i === 0 && <span className={styles.batchPickFifo}>FIFO</span>}</td>
                        <td style={{ color: warn === "danger" ? "var(--color-danger)" : warn === "warning" ? "#b45309" : undefined }}>{b.expiry_date ? formatDate(b.expiry_date) : "—"}</td>
                        <td>{batchRoom(d, b)} {baseUnit(d)}s</td>
                        <td>{formatCurrency(priceFor(d, b, defaultUnit(d)))}</td>
                        <td><Button size="sm" variant={i === batchIdx ? "primary" : "secondary"} onClick={(e) => { e.stopPropagation(); go(b); }}>Add</Button></td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          );
        })()}
      </Modal>

      {/* POM advisory modal */}
      <Modal open={!!pomWarningDrug} onClose={() => setPomWarningDrug(null)} title="Prescription-Only Medicine" size="sm">
        <div className={styles.pomBody}>
          <div className={styles.pomIcon}>⚠</div>
          <div className={styles.pomDrug}>{pomWarningDrug?.brand_name}</div>
          <div className={styles.pomMsg}>
            This is a <strong>Prescription-Only Medicine (POM)</strong>. Dispensing without a valid prescription may be a regulatory offence.
          </div>
          <div className={styles.pomMsg} style={{ marginTop: 4 }}>
            You can add it now, but the sale will only complete once the patient and their scanned prescription are linked.
          </div>
        </div>
        <div className={styles.pomActions}>
          <Button variant="secondary" onClick={() => { setPomWarningDrug(null); setModal("doctor"); }}>Link Prescriber First</Button>
          <Button variant="primary" onClick={addPomAnyway}>Add — I'll link the Rx</Button>
        </div>
      </Modal>

      {/* Payment modal — opened by Complete Sale / F12 */}
      <Modal open={modal === "payment"} onClose={() => { if (!submitting) closeModal(); }} title="Payment" size="md"
        footer={<>
          <Button variant="secondary" disabled={submitting} onClick={closeModal}>Back to Bill</Button>
          <Button disabled={submitting || payShort || payRefMissing} onClick={() => void handleCheckout()}>
            {submitting ? "Processing…" : `Confirm & Print · ${formatCurrency(netTotal)}`}
          </Button>
        </>}>
        <div className={styles.payModal}
          onKeyDown={(e) => { if (e.key === "Enter" && !submitting && !payShort && !payRefMissing) { e.preventDefault(); void handleCheckout(); } }}>
          <div className={styles.payDue}>
            <span>Amount Due</span>
            <strong>{formatCurrency(netTotal)}</strong>
            <small>{items.length} item{items.length === 1 ? "" : "s"} · {itemCount} unit{itemCount === 1 ? "" : "s"}{totalDiscount() > 0 ? ` · Discount ${formatCurrency(totalDiscount())}` : ""}</small>
          </div>

          <div className={styles.payMethods}>
            {([["cash", "Cash", "Notes & coins"], ["card", "Card", "Visa / Master / Amex"], ["qr", "LankaQR", "Scan & pay"]] as [PaymentMode, string, string][]).map(([m, label, hint]) => (
              <button key={m} type="button"
                className={`${styles.payMethod} ${paymentMode === m ? styles.payMethodActive : ""}`}
                onClick={() => { setPaymentMode(m); setPayRef(""); setCheckoutError(null); }}>
                <span className={styles.payMethodLabel}>{label}</span>
                <span className={styles.payMethodHint}>{hint}</span>
              </button>
            ))}
          </div>

          {paymentMode === "cash" ? (
            <div className={styles.payBody}>
              <label className={styles.payLabel}>Cash Tendered (Rs.)</label>
              <input className={styles.payInput} inputMode="decimal" autoFocus placeholder={netTotal.toFixed(2)}
                value={cashTendered} onChange={(e) => setCashTendered(e.target.value.replace(/[^0-9.]/g, ""))} />
              <div className={styles.payQuick}>
                <button type="button" onClick={() => setCashTendered(netTotal.toFixed(2))}>Exact</button>
                {[100, 500, 1000, 5000].map((v) => {
                  const amt = Math.ceil(netTotal / v) * v;
                  return <button type="button" key={v} onClick={() => setCashTendered(amt.toFixed(2))}>{amt.toLocaleString()}</button>;
                })}
              </div>
              <div className={`${styles.payBalance} ${payShort ? styles.payBalanceNeg : ""}`}>
                <span>{payShort ? "Short by" : "Balance to give"}</span>
                <strong>{formatCurrency(Math.abs((tendered || netTotal) - netTotal))}</strong>
              </div>
              <div className={styles.payHint}>Leave blank for exact cash.</div>
            </div>
          ) : (
            <div className={styles.payBody}>
              <div className={styles.payHint} style={{ marginBottom: 8 }}>
                {paymentMode === "card"
                  ? <>Charge <b>{formatCurrency(netTotal)}</b> on the card terminal, then enter the approval code from its slip.</>
                  : <>Ask the customer to scan the LankaQR code and pay <b>{formatCurrency(netTotal)}</b>, then enter the transaction reference.</>}
              </div>
              <label className={styles.payLabel}>{paymentMode === "card" ? "Approval Code" : "Transaction Reference"}</label>
              <input className={styles.payInput} autoFocus value={payRef} maxLength={30}
                placeholder={paymentMode === "card" ? "e.g. 482913" : "e.g. LQR-2611150042"}
                onChange={(e) => setPayRef(e.target.value)} />
            </div>
          )}
          {checkoutError && <div className={styles.modalErr}>{checkoutError}</div>}
        </div>
      </Modal>

      {/* Days calculator — one medicine */}
      <DaysCalcModal open={!!calcFor} drug={calcFor?.drug ?? null} initial={calcFor?.initial} freqs={freqs}
        onClose={() => { setCalcFor(null); searchRef.current?.focus(); }}
        onApply={(drug, calc) => {
          // keep the POM advisory: regulated items still need the Rx before checkout
          applyCalc(drug, calc);
          setCalcFor(null);
          setDrugQuery(""); setDrugResults([]);
          notify(`${drug.brand_name}: ${calc.lines.map((l) => l.label).join(" + ")} for ${calc.days} days`);
          searchRef.current?.focus();
        }} />

      {/* Days quote — whole bill */}
      <BillQuoteModal open={quoteOpen} items={items} freqs={freqs} onClose={() => setQuoteOpen(false)}
        onApply={(results) => {
          results.forEach(({ drug, calc }) => applyCalc(drug, calc));
          setQuoteOpen(false);
          notify(`Bill set to ${results[0]?.calc.days ?? ""}-day quantities`);
        }}
        onPrint={(results, days) => printQuote(results, days)} />

      {/* Prescription photo (WhatsApp) → AI reading → cashier checks every line */}
      <ItemSearchModal open={itemSearch.open} initialQuery={itemSearch.q} items={items}
        onClose={() => { setItemSearch({ open: false, q: "" }); searchRef.current?.focus(); }}
        onPick={(d, o, keep) => {
          const pom = (d.is_prescription_only || d.is_high_alert || d.is_narcotic) && !prescription;
          if (!keep || pom) setItemSearch({ open: false, q: "" });
          handleAddDrug(d, o);
        }} />
      <RxCopyModal open={rxCopyOpen} files={rxFiles} note={rxNote} onClose={() => setRxCopyOpen(false)}
        onSave={(f, n) => { setRxFiles(f); setRxNote(n); setRxCopyOpen(false); searchRef.current?.focus(); }} />
      <RxQueueModal open={rxQueueOpen} onClose={() => { setRxQueueOpen(false); searchRef.current?.focus(); }} />
      <WhatsAppInboxModal open={waOpen} onClose={() => { setWaOpen(false); searchRef.current?.focus(); }} onRead={(it) => void readWhatsApp(it)} />
      <RxScanModal open={scanOpen} freqs={freqs} customerId={customer?.id ?? null} initialFiles={scanInit?.files} initialHint={scanInit?.hint}
        onClose={() => { setScanOpen(false); setScanInit(null); setWaItem(null); searchRef.current?.focus(); }}
        onApply={(lines, meta) => {
          let short = 0;
          for (const { drug, calc, quantity } of lines) {
            if (calc) applyCalc(drug, calc);
            else if (addItem(drug, quantity) < quantity) short++;
          }
          setScanOpen(false); setScanInit(null);
          if (waItem) { void api.post(`/whatsapp/inbox/${waItem.id}/status`, { status: "Done" }).catch(() => {}); setWaItem(null); }
          notify(`${lines.length} prescription line${lines.length === 1 ? "" : "s"} added${short ? ` — ${short} short of stock` : ""}${meta.patient ? ` · patient: ${meta.patient}` : ""}`, short ? "warn" : undefined);
          searchRef.current?.focus();
        }} />

      {/* Success modal */}
      <Modal
        open={!!lastSale}
        onClose={() => { setLastSale(null); searchRef.current?.focus(); }}
        title="Sale Completed"
        size="sm"
        footer={<>
          <Button variant="secondary" onClick={() => lastSale && printHtml(renderReceipt({ ...lastSale.receipt, reprint: true }))}>Reprint Receipt</Button>
          <Button onClick={() => { setLastSale(null); searchRef.current?.focus(); }}>New Sale (F1)</Button>
        </>}
      >
        <div className={styles.successBody}>
          <div className={styles.successIcon}>✓</div>
          <div className={styles.successTitle}>Invoice #{lastSale?.number}</div>
          <div className={styles.successSub}>Payment received · {lastSale?.receipt.payment?.method ?? lastSale?.receipt.paymentMode} · receipt sent to printer.</div>
          {lastSale && lastSale.change > 0 && <div className={styles.successChange}>Change due: {formatCurrency(lastSale.change)}</div>}
        </div>
      </Modal>

      {/* Toast */}
      {toast && <div className={`${styles.toast} ${styles[`toast_${toast.kind}`]}`}>{toast.msg}</div>}

      {/* Lock screen */}
      {locked && (
        <div className={styles.lockOverlay}>
          <div className={styles.lockCard}>
            <div className={styles.lockTitle}>Terminal Locked</div>
            <div className={styles.entitySub}>The current bill is kept. Sign in to continue.</div>
            <input className={styles.modalSearchInput} placeholder="Username" value={lockUser} onChange={(e) => setLockUser(e.target.value)} />
            <input className={styles.modalSearchInput} type="password" placeholder="Password" value={lockPass} autoFocus
              onChange={(e) => { setLockPass(e.target.value); setLockError(null); }}
              onKeyDown={(e) => { if (e.key === "Enter") void unlock(); }} />
            {lockError && <div className={styles.modalErr}>{lockError}</div>}
            <Button onClick={() => void unlock()}>Unlock</Button>
          </div>
        </div>
      )}
    </div>
  );
}
