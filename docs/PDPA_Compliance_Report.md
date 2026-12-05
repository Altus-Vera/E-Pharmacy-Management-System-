# AltusVera Pharmacy POS/ERP — PDPA Compliance Report

**Law assessed:** Personal Data Protection Act, No. 9 of 2022 (certified 19 March 2022), as amended by the Personal Data Protection (Amendment) Act, No. 22 of 2025 (certified 30 October 2025). Also read: Data Protection Authority Circular No. 01/2026 (7 August 2026).
**Official texts:** kept in [docs/legal/](legal/), downloaded from parliament.lk and dpa.gov.lk.
**System version:** Node.js API + PostgreSQL, with POS and ERP frontends (this repository).
**Assessment date:** 5 December 2026.

> **Note on the name.** There is no "Private Data Act" in Sri Lanka. The law is the **Personal Data Protection Act (PDPA)**, No. 9 of 2022.
>
> **Note on dates of operation.** Section 1(3) as amended says Parts I–III, VII and others come into force on dates the Minister sets by Gazette order. The DPA circular of August 2026 says those dates are "expected to be announced soon". Part V (the Authority) has been in force since 17 July 2023. This report treats every obligation as if it were already in force.
>
> **Note on certification.** Section 32(j) lets the Authority *recognise* certification and certifying bodies. As of this report, no recognised PDPA certification scheme has been announced. Software cannot certify itself. This report, the live **Data Protection > Compliance check** page in the ERP, and its CSV/print export are the evidence pack to give a certifying body or legal adviser once a scheme exists. A lawyer should review this document before it is relied on.

Legend: **System** = implemented in the software. **Org** = an organisational duty of the pharmacy (the software provides the register or record). **N/A** = does not apply to a private pharmacy. **Authority** = an obligation on the Data Protection Authority, not on the pharmacy.

## Personal data this system processes

| Data | Who it is about | Category |
|---|---|---|
| Name, phone, email, address, date of birth, gender | Patients | Personal data |
| Clinical remarks, allergies, prescriptions, prescription scans, medicines bought | Patients | **Special category — data concerning health** (s.56) |
| Data of patients under 16 | Children | **Special category — personal data relating to a child** (s.56) |
| Parent / guardian name and contact | Guardians | Personal data |
| Name, SLMC number, hospital, contact | Doctors | Personal data |
| Name, NIC, contact, sign-in times, actions, IP address | Staff | Personal data |
| Prescription photos sent to the AI reader | Patients, doctors | Health data, **cross-border** (s.26) |

## Section-by-section assessment

### Preliminary

| Section | Requirement | Status | How it is met |
|---|---|---|---|
| Preamble | Protect personal data rights while enabling the digital economy | System | The whole programme below. |
| 1(1)–(2) | Short title; operation of s.1 | Info | — |
| 1(3) (as amended by 2025 s.2) | Other provisions start on dates set by Gazette order | Info | Treated as in force now. Watch the Gazette. |
| 1(4)–(5) | Repealed by the 2025 amendment | — | — |
| 2(1) | The Act applies to processing in Sri Lanka or by a Sri Lankan entity | Applies | The pharmacy and its server are in Sri Lanka. |
| 2(2) | Authority rules on targeting/monitoring | Authority | — |
| 2(3)(a) | Exemption for purely personal or household processing | N/A | This is business processing, so the exemption does not apply. |
| 2(3)(b) | The Act covers only personal data | Info | Stock and drug data are out of scope. |
| 3 | The Act prevails over other written law | Info | NMRA and tax record-keeping rules still apply, but must be consistent with the PDPA. |

### Part I — Processing of personal data

| Section | Requirement | Status | How it is met |
|---|---|---|---|
| 4 | Process in compliance with the Act | System + Org | This programme. |
| 5(a) / Sch. I | Lawful basis for processing | System | Every activity has its basis recorded in **Records of processing**: contract (I(b)), legal obligation (I(c)), and legitimate interest for loyalty and fraud prevention (I(f), I(h)(iii)–(iv)). |
| 5(b) / Sch. II | Condition for special-category data | System | Health data is processed under **Sch. II(g)**: care by a licensed health professional (the pharmacist). Children's data is processed with a parent's or guardian's involvement under **Sch. II(a)**: the system refuses to register a patient under 16 without guardian details. |
| 5(c) / Sch. III | Consent conditions, where consent is the basis | System | Consent is used only for marketing, and for AI reading abroad when no s.26(2) instrument exists. See Sch. III below. |
| 5(d) / Sch. IV | Criminal investigations | N/A | — |
| 6(1) | Specified, explicit, legitimate purposes; no incompatible further processing | System | Purposes are recorded per activity and stated in the notice. Data is not used for marketing without consent. Stock roles cannot read patient data. |
| 6(2) | Further processing for archiving or statistics | Info | Not done. Reports show aggregate figures only. |
| 7 | Adequate, relevant, proportionate (minimisation) | System | Only name and phone are mandatory. **Loophole fixed:** Stock Managers could read patients, clinical notes, prescriptions, scans and bills through the API. They are now blocked (403), and the sales report shows them sales without patient identity. The audit log no longer copies personal or health fields: it records only that they changed. Server logs no longer include URL search text, which can contain patient names. |
| 8 | Accurate and up to date; rectify without delay | System | Patient details are editable in the POS and ERP. Rectification requests are tracked (s.15). |
| 9 | Retention no longer than necessary | System | Configurable periods (default: patients 10 years after last activity; AI photos 90 days; audit log 7 years). A daily job shreds expired AI photos and removes old audit rows. **Data Protection > Retention** lists overdue patients, and a manager anonymises them in one action. A manager must click, so that records under legal hold are not removed automatically. |
| 10 | Integrity and confidentiality: encryption, access control | System | Prescription scans, bill copies, AI photos and database backups are encrypted with **AES-256-GCM** at rest. The server refuses to start in production without `FILE_ENCRYPTION_KEY`. Erased files are overwritten before deletion. TLS via nginx (STARTUP.md). Role-based access on every endpoint. Every view of a patient record, scan or export is logged. Login lockout and rate limit; httpOnly SameSite=Strict cookie; security headers. **Loophole fixed:** staff passwords had no strength rule when created or reset by an admin; they now need 8+ characters with letters and numbers. |
| 11(a) / Sch. V | Give the Schedule V information concisely | System | A privacy notice is generated covering every Sch. V item (a)–(m). The POS and ERP patient forms require confirmation that it was given. The version is stored per patient and bumped whenever its content changes, so returning patients are re-informed (Sch. V item 2). The notice is printable for the counter. |
| 11(b) | Give, in writing, information on decisions on Part II requests | System | Each request records the decision, the written reasons and the date sent. |
| 12(1)(a) | Catalogued records showing how ss.5–11 are implemented | System | **Records of processing** register, seeded with the six real activities and editable. |
| 12(1)(b) | Programme designed for the structure, scale and sensitivity of processing | Org | Designed for a pharmacy handling health data. |
| 12(1)(c) | Safeguards based on DPIAs | System + Org | **Impact assessments** register, seeded with a draft DPIA for health-data processing. The DPO must approve it. |
| 12(1)(d) | Integrated into governance | Org | The programme review date is recorded in Settings. |
| 12(1)(e) | Internal oversight | System + Org | Live compliance check, audit log, access log. |
| 12(1)(f) | Receive complaints, run inquiries, identify breaches | System | **Complaints** and **Breaches** registers. |
| 12(1)(g) | Updated through periodic monitoring | System + Org | The compliance check warns if the programme has not been reviewed in 12 months. |
| 12(1)(h) | Facilitate rights under ss.13–16 and 18 | System | **Data subject requests** register (below). |
| 12(2) | Authority guidelines (repealed by 2025 s.3; replaced by s.51A) | Authority | Follow DPA guidelines when issued. |

### Part II — Rights of data subjects

| Section | Requirement | Status | How it is met |
|---|---|---|---|
| 13 | Access: confirmation and Sch. V information | System | One-click **Export personal data** produces the profile, purchases, prescriptions, bill copies, consent history and requests, plus the notice. Each export is logged. |
| 14(1) | Withdraw consent at any time; earlier processing stays lawful | System | Withdrawing marketing consent is stored as a new record; history is kept. |
| 14(2) | Object to processing based on Sch. I(e)/(f) | System | Granting an objection marks the patient record as restricted, with the reason. |
| 15 | Rectify or complete without undue delay; evidentiary holds | System | Editable; tracked as a request. |
| 16 | Erasure in the cases (a)–(c) | System | A granted erasure **anonymises** the patient: identity, contact, DOB, clinical notes and guardian are removed, and prescription text, scans and bill copies are shredded. Sales totals stay for tax law, no longer linked to a person. Anonymised records cannot be edited. |
| 17(1) (as amended) | Inform in writing within **one month** whether granted, or refused with reasons | System | The deadline is computed on receipt (one calendar month); overdue requests are flagged in red. |
| 17(1A)–(1B) (new) | Extension up to three months, with reasons, notified before the month ends | System | Extension is refused past three months, without a reason, or after the one-month deadline. |
| 17(1C) (new) | Inform of the right to appeal on refusal | System | A refusal cannot be saved without confirming the subject was told. |
| 17(2) | Refusal grounds (a)–(h) | System | The ground must be chosen from the exact list in the Act. |
| 17(3) | Record refusal reasons; give them to the Authority on request | System | Stored and exportable as CSV. |
| 17(4) | Ask for more information to establish identity | System | "Identity checked by / how" field. |
| 17(5) | Requests by a parent, guardian, court-appointed person, authorised person or heir (within 10 years) | System | Capacity is recorded; the acting person's name is required. |
| 17(6) (as amended) | **Free of charge** | System | No fee exists in the system. |
| 17(7) | Repealed | — | — |
| 18 (as amended) | Review of decisions based solely on automated processing | System | **No solely automated decisions.** AI suggestions are always checked and ticked line by line by a pharmacist. A review request type exists anyway. |
| 19 (replaced by 2025 s.6) | Appeal to the Authority, then to the Court of Appeal | Org | The notice tells patients they can complain or appeal to the DPA. |

### Part III — Controllers and processors

| Section | Requirement | Status | How it is met |
|---|---|---|---|
| 20(1) (as amended) | Appoint a DPO where core activities involve special-category data at scale, or processing that risks harm | Org — **action needed** | A pharmacy processing health data should appoint one. The DPO may be outsourced (2025 amendment, s.56 definition). Record them in **Settings & DPO**. |
| 20(2) | DPO qualifications | Org | — |
| 20(3) | A single DPO for a group of entities | Org | — |
| 20(4) | Publish DPO contact details and tell the Authority | System + Org | DPO details appear in the patient notice (item (b)). The date they were sent to the Authority is recorded; a warning shows until it is. |
| 20(5) (as amended) | DPO duties (a)–(e) | Org | — |
| 21(1)(a)–(b) | Use only processors with appropriate measures, bound by a contract | System + Org — **action needed** | **Processors** register (seeded: Google Gemini, Anthropic). It is flagged until each signed contract or DPA reference is recorded. Add the hosting provider if you host in the cloud. |
| 21(2) | Joint controllers | N/A | — |
| 22 | Processor duties: written instructions, confidentiality, audits, erase or return | Org | Make sure the provider contracts include these clauses. |
| 23 | Breach notification under Authority rules (draft rules are on dpa.gov.lk) | System + Org | **Breaches** register: detection, containment, Authority and subject notification times, root cause. Medium or high breaches show as a gap until the Authority has been notified. |
| 24(1)–(4) | DPIA before systematic or extensive processing of special-category data; redo it on any change; DPO assists | System + Org — **action needed** | A draft DPIA is seeded. Review it with the DPO, approve it, and set a review date. |
| 24(5) (as amended) | Submit the DPIA to the Authority on written request | Org | Export from the register. |
| 25(1) (as amended) | Mitigate risks before processing | System | The mitigations listed in the DPIA are built in (see s.10). |
| 25(2)–(6) | Repealed by the 2025 amendment | — | — |
| 25(7) | Consult the Authority for national security, public order or public health processing | N/A | — |
| 26(1)–(2) (replaced by 2025 s.10) | Cross-border flow only with Part I/II compliance and **binding, enforceable instruments** set by DPA directive | System | **Loophole fixed:** AI reading sent prescription photos (health data) abroad with no safeguard. It is now **blocked** unless (a) an administrator records the binding instrument adopted with the provider, or (b) the patient gives explicit consent for that scan after being told of the risk (**s.26(3)(a)**). The POS shows this consent box. The basis used is stored with each scan. The notice item (h) reflects the setting. Supplier-invoice reading (business data) is not affected. |
| 26(3)(b)–(g), (4)–(5) | Other exceptions; public-authority limits | N/A / Info | — |

### Part IV — Solicited messages

| Section | Requirement | Status | How it is met |
|---|---|---|---|
| 27(1)–(2) | Marketing messages only with Sch. III consent | System | The system sends no marketing messages. Marketing consent is recorded separately and optionally, never as a condition of service (Sch. III(c)). |
| 27(3)–(6) | Opt-out details, sender identity, codes | Org | If the pharmacy starts SMS or WhatsApp marketing, send only to patients with `marketing_consent`, and include opt-out instructions and the pharmacy's identity in every message. |

### Parts V–VI, VIII–IX (the Authority), Part VII (penalties), Part X

| Sections | Subject | Status |
|---|---|---|
| 28–35 | Authority: establishment, Board, powers, duties, licences, directives | Authority. Note s.32(j) (certification bodies) and s.35 (directives the pharmacy must obey). |
| 36–37 | Director-General and staff | Authority |
| 38 | Penalties up to Rs. 10 million per non-compliance, doubled on repeat; directors personally liable unless they show due diligence (s.38(6)) | Info. The compliance page and registers are the due-diligence evidence. |
| 39 | Penalty factors, including (c) the effectiveness of the programme and (f) self-notification of breaches | Info. The breach register supports (f). |
| 40 | Exemptions only by law | Info |
| 41–55 | Fund, accounts, borrowing, delegation, reports, protection of officers, Penal Code / Bribery Act status, rules (52, period now 36 months), regulations (53), official secrecy (54), removal of difficulties (55) | Authority |
| 51A (new) | Authority guidelines, including sectoral (health) guidelines | Watch dpa.gov.lk |
| 56 | Definitions: child = under 16; DPO may be a third party; "third country" = any country other than Sri Lanka | Applied in the system (child check, outsourced DPO flag, AI abroad treated as cross-border). |
| 57 / 2025 s.16 | The Sinhala text prevails | Info |

### Schedules

| Schedule | Status |
|---|---|
| I — lawful bases | Recorded per activity. |
| II — special categories | Health data under II(g); children under II(a), with guardian details and consent recorded. |
| III — consent | (a) Demonstrable: every consent and withdrawal is stored with date, method, notice version and staff member. (b) The consent wording is separate from other text. (c) Marketing consent is never required for service. (d) Patients are told consent can be withdrawn (notice item (f) and on the form). |
| IV — criminal investigations | N/A |
| V — information at collection | All items (a)–(m) are in the generated notice. Item 2 (new purposes) is handled by re-versioning the notice. Items 4–5 (data not collected from the patient) — the only case is a prescription photo forwarded by a family member, where the notice is given at the first interaction. Item 6 exceptions are not relied on. |
| VI — Board proceedings | Authority |

## Loopholes found and fixed

1. **Stock Managers could read health data.** Customers, clinical notes, prescriptions, scans (`/uploads`), bills and sales returns were readable by any signed-in user through the API. They are now restricted to pharmacists and managers (s.7, s.10).
2. **AI reading sent prescription photos abroad with no safeguard.** It is now blocked without a s.26(2) instrument or the patient's explicit consent (s.26).
3. **Patient files and backups were stored in plain form.** They are now encrypted with AES-256-GCM, and the key is mandatory in production (s.10).
4. **No privacy notice, consent records or guardian handling.** All three are now in place (s.11, Sch. II(a), III, V).
5. **No way to handle access, erasure and other requests within the legal deadlines.** A requests register with deadlines and enforced rules now exists (Part II, s.17).
6. **No retention limits.** Configurable retention, a daily clean-up and anonymisation are now in place (s.9).
7. **The audit log copied personal and health data, and server logs kept search text with patient names.** Both are now minimised (s.7).
8. **Viewing patient data was not logged** (only changes were). Views are now logged (s.10, s.12).
9. **No password strength rule for admin-created or reset staff passwords.** Passwords now need 8+ characters with letters and numbers (s.10).
10. **No breach, complaint, processor, DPIA, records-of-processing or training registers.** All of these are now in place (ss.12, 20–24).
11. **Existing patients were never asked again.** When a patient is linked at the POS till and has not seen the current privacy notice, or is under 16 with no guardian on file, a banner asks for it and records it (s.11, Sch. V item 2, Sch. II(a)).
12. **Editing one patient field blanked the others.** A patient update now changes only the fields sent, so details cannot be wiped by accident, and a child's guardian cannot be removed (s.8, Sch. II(a)).
13. **Staff were not told how their own data is used.** Each staff member must read the staff privacy notice and sign a confidentiality declaration at sign-in, renewed yearly. This is recorded automatically in the training register (s.11 for staff data, s.10, Circular 01/2026).
14. **Breach timing was not checked.** The compliance check now flags any medium or high breach not notified to the Authority within 72 hours of detection (s.23, draft breach rules).
15. **Prescription photos (health data) were sent to Google in full.** Private mode is now the default: the photo is read locally and only de-identified text is sent. Photo mode is gated, metadata is stripped, endpoints are allow-listed, and every request is in a hash-chained ledger (s.10, s.26).

## AI reading: how patient data is kept from the AI provider (s.10, s.26)

| Layer | What it does | Assurance |
|---|---|---|
| **Private mode** (default) | The photo is read on the pharmacy's own server (tesseract.js, no network). Names, doctor, registration numbers, addresses, phones, NIC, emails and long numbers are removed. Then **only lines that look like prescription content are kept**: every other line is dropped, so OCR-garbled names cannot slip through. Only that text is sent; the photo never leaves. Identity is put back locally. | Technical: nothing personal is sent |
| Send-time guard | Private mode refuses to send if a photo is attached or if a phone, NIC, email or long number is still in the text. | Technical |
| **Photo mode** (fallback for unreadable handwriting) | Allowed only when an administrator has recorded paid, no-training, no-retention provider terms; a pharmacist approves the scan; and there is a s.26 basis (instrument or the patient's consent). Hidden photo metadata (EXIF/GPS, XMP, IPTC, PNG text) is stripped first. | Contractual and logged |
| Approved endpoints only | Data can go only to `generativelanguage.googleapis.com` or `api.anthropic.com`, over HTTPS. Any other address is blocked in code. | Technical |
| **Tamper-evident ledger** | Every request is recorded: time, staff member, mode, legal basis, provider, model, endpoint, photo count, byte size, SHA-256 of the exact bytes sent, SHA-256 of the reply and outcome. In private mode, the exact text sent is also stored. Each entry is hash-chained to the previous one. **ERP > Data Protection > AI data flow audit > Verify ledger** recomputes the chain and writes the latest hash to the audit log, so edits, deletions and cut-off entries are detectable. | Verifiable by an auditor |

**Tested on real prescription photos from this pharmacy:**
- All four printed photos were read locally with every medicine line kept and no identifier left, including an OCR-garbled patient line.
- The two handwritten photos were correctly refused by private mode and sent nowhere.

**What cannot be proven from our side:** what the AI provider does with what it receives. In private mode it receives no personal data. For photo mode, keep the provider's terms and certificates on file. Running a vision model on the pharmacy's own server is the remaining step to keep handwriting in-house too.

## WhatsApp prescription intake

- **Lawful basis and records:** recorded as processing activity "WhatsApp prescription intake" (Sch. II(g)); Meta is listed as processor and cross-border recipient (s.21, s.26).
- **Notice at collection (s.11, Sch. V):** every new prescription gets an automatic reply with a short notice; replying PRIVACY sends the full notice.
- **Withdrawal and erasure (s.14, s.16):** replying STOP shreds the sender's photos and removes their messages straight away, and this is written to the audit log.
- **Security (s.10):** signed webhook (HMAC-SHA256 with the app secret); Meta hosts only on an allow-list; photos encrypted at rest; inbox for pharmacists only; every photo view logged.
- **Retention (s.9):** photos and messages are deleted after the AI-photo retention period.

## What the pharmacy must still do (organisational)

1. Appoint a **DPO** (it can be outsourced). Enter their details in **Settings & DPO** and send them to the DPA (s.20(4)).
2. Enter the **controller details** (pharmacy name, address, contact) so the notice is complete.
3. Sign or accept the **data processing addenda** with the AI provider(s) and any hosting provider. Record the references in **Processors**. Then either record the instrument in Settings to allow AI reading generally, or keep asking each patient (s.21, s.26).
4. Review and **approve the DPIA** with the DPO (s.24).
5. **Train all staff.** Each person signs the confidentiality declaration themselves at their next sign-in. Record any classroom training in **Staff training** (DPA Circular 01/2026, Annexure 1).
6. Print the **privacy notice** for the counter.
7. Existing patients: the POS prompts staff to give the notice, and to take guardian details for children, the next time each patient is linked to a bill.
8. Set the production server up as in STARTUP.md (HTTPS, disk encryption, firewall). Generate `FILE_ENCRYPTION_KEY` and **keep a copy off the server**.
9. Run `npx tsx scripts/encrypt-existing-files.ts` once to encrypt files uploaded before encryption was switched on.
10. Review the compliance page at least once a year and record the date (s.12(1)(g)). Watch the Gazette for operative dates, and dpa.gov.lk for rules on breach notification, DPIA forms and cross-border directives.

## Evidence that the controls work

Automated tests (`backend/tests/privacy.test.ts`, run with `npm test`) check the controls against the Act:
- child definition (under 16);
- one-month and three-month deadlines;
- role blocks for stock managers;
- password rule;
- notice items (a)–(m);
- consent and withdrawal history;
- guardian requirement;
- access logging, and no health data in the audit log;
- export (s.13);
- refusal rules (s.17(2), (3), (1C));
- extension limits;
- erasure with encrypted-file shredding;
- the cross-border block;
- settings permissions;
- registers;
- the compliance check;
- encrypted backups.

The ERP **Data Protection > Compliance check** page re-evaluates these controls against live data whenever it is opened.
