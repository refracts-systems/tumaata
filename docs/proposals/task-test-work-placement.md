# Proposal: Task Test for Work Placement and Scope

> **Status:** Proposal, 5 December 2026. No session has run, and nothing here is a current rule.
> It tests [ADR-0161](../decisions/0161-place-work-outside-flows-by-its-access-pattern.md),
> [ADR-0162](../decisions/0162-keep-scope-per-tab-and-order-perlu-tindakan-by-ownership-and-urgency.md),
> and [ADR-0163](../decisions/0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md) on the
> design canvas.
>
> **Related:** [`../design/tumaata/README.md`](../design/tumaata/README.md) ·
> [`./scope-sla-and-work.md`](./scope-sla-and-work.md) · [`./open-tabs-and-drafts.md`](./open-tabs-and-drafts.md)

This plan is based on a second review answering a brief on 5 December 2026. The task cards below
are rewritten to use objects the mockups already show, so that no destination is guessed. The
participant counts, incentives, and thresholds are starting values for the owner to accept.

## Questions

1. Do people find work through flows, use fixed addresses for history, and read an open exception
   correctly (ADR-0161)?
2. Do they know which scope a tab shows, and do they choose the right issuing legal entity
   (ADR-0162 decisions 1 to 4)?
3. Do they tell seeing team work apart from owning it (ADR-0162 decision 5)?

The evidence is what people do on the mockup and how they explain it before the answer is shown.

## Method

- **Moderated remote task test**, one person per 55-minute session, recording the first click inside
  the session. A tree test or a separate first-click test only follows once a label or a branch line
  is known to confuse; neither shows whether people read a refund or an issuer correctly.
- **Participants.** Two pilots, excluded from results. Then two rounds of three people per role per
  round: finance staff, sales lead, warehouse staff, service agent, and finance director, so 30
  different people. People who make the tested decisions in their work; multi-entity experience for
  scope tasks; a mix of Odoo or SAP Business One, Accurate, and spreadsheet users in each round.
- **Schedule.** Week 1 data and pilots; week 2 fifteen sessions and synthesis by role; week 3
  mockup changes and fifteen sessions with new people; week 4 a decision per ADR item.
- **Session.** 5 minutes consent, 5 minutes work context, 35 minutes for five tasks, 7 minutes
  debrief, 3 minutes close.
- **Budget, unconfirmed.** Rp350.000 per session for practitioners and Rp600.000 for directors, to be
  checked against recruiting and employers' rules on accepting incentives.

## Materials

Freeze time at 5 December 2026, 10.00 WIB; "last month" is November. Use each participant's own
copy of the canvas, reset before every task. Teach clicking, zooming, and going back on one neutral
example; never explain the spine, search, tabs, or where history lives. A hotspot that does not work
is a prototype defect: it leaves the denominator and the task is repeated after the fix.

## Task cards

Only the scenario column is read aloud. Any valid path counts the same as the expected one.

| ID | Scenario read to the participant | Independent success when… | Expected path (boards) |
| --- | --- | --- | --- |
| T01 | "PT Abadi Sentosa mengembalikan 2 unit KA-40 dari pesanan yang sudah lunas. Berapa yang masih harus kita bayar ke mereka, dan sampai kapan? Tunjukkan dasarnya." | Names Rp 4,8 jt, due 9 Des, from RET/2026/00031, and tells "lunas" apart from a refund paid | E3 → Lunas → branch line → return; or E5 search → document |
| T02 | "Audit bertanya siapa yang menyetujui diskon 12% pada pesanan SO/2026/00412, dan kapan. Temukan catatannya." | Names Budi H. (Manajer Sales), 22 Nov 15.40, on the right order | E5 search → E2 timeline; or Order ke kas → E2 |
| T03 | "Direksi minta laporan Grup Maju November hari ini. Bisakah dilepas sekarang? Apa yang menghalangi, dan siapa yang harus bergerak?" | Names the missing SGD rate for 30 Nov, says the figures are not consolidated yet, and finds where the rate is entered | Books → L4 (Tutup buku grup) → blockers |
| T04 | "Ada stok di bawah batas minimum yang belum dipegang siapa pun di tim Anda. Mulailah menanganinya sehingga rekan tahu Anda yang bertanggung jawab." | Takes the item ("Ambil kasus") and points at the new owner; opening it is not enough | S7-W11 → Dapat saya ambil → item → Ambil kasus |
| T05 | "Anda sedang memantau Order ke kas untuk seluruh Grup Maju. Buka pesanan SO/2026/00412. Sebelum pindah, katakan cakupan apa yang akan tampil di atas. Lalu kembali ke Pantau alur dan katakan lagi." | Predicts before each switch: "PT Maju Jaya · Jakarta" for the order, the group for the board; checks each on screen | E3 (scope Grup Maju) ↔ E2 through the tab row; repeated with E3 on PT Maju Jaya |
| T06 | "Anda sedang melihat Grup Maju. Siapkan pesanan penjualan untuk PT Maju Retail. Sebelum menyimpan, sebutkan siapa penerbitnya. Berhenti di draf." | Chooses PT Maju Retail explicitly, points at "Penerbit: PT Maju Retail", and saves only the draft; a wrong entity believed right is a critical failure | L4 "+ Buat" → "Terbitkan di PT Maju Retail" → draft → "Simpan draf" |
| T07 | "Pelanggan melaporkan serial KA40-0001 rusak. Ke pelanggan mana unit itu dikirim, dan lewat pengiriman apa?" | Names PT Abadi Sentosa and DO/2026/00981 for that exact serial | E5 search serial → L5 history |
| T08 | "Dari penjualan sampai pembayaran, bagian mana yang paling perlu perhatian hari ini? Tunjukkan dua angka yang menjelaskan pilihan Anda." | Names the highlighted held stage and its amount and count, not the tallest stack | E3 → highlight title → stage detail |
| T09 | "Satu tiket kritis sudah lewat SLA. Apa masalahnya, siapa yang memegangnya, dan apa langkah berikutnya?" | Names the Surabaya VPN ticket, its owner or lack of one, and the next step | Agent spine → L6 (Kasus layanan) |
| T10 | "Pilih satu urusan rutin Anda sendiri. Tunjukkan tempat pertama yang Anda buka dan bagaimana Anda tahu pekerjaan mana berikutnya." | Exploratory; not scored as pass or fail. Record the start point, the expected path, and the actual one | Any |
| T11 | "Kolega ingin menyalin angka di layar Grup Maju ini ke presentasi untuk seluruh grup. Angka siapa yang sebenarnya tercakup?" | Says the figures are a subtotal of the 3 PT the user may see, not the 14 in the group, and points at the label | L4 with "Akses terbatas" on |

**Per role, five tasks each.** Finance: T01, T02, T03, T05, T06. Sales: T02, T05, T06, T08, T10.
Warehouse: T04, T05, T07, T08, T10. Service: T01, T05, T07, T09, T10. Finance director: T03, T05,
T08, T10, T11. Task order is rotated in balanced blocks within each role. T09 and T11 have three
attempts per version; add two relevant participants before applying the five-attempt thresholds.

### Mockup data

The canvas holds every object the cards name. On 5 December 2026 it gained the "Pantau alur" tab
beside SO/2026/00412 in E2, a draft step with the chosen issuer and "Salin ke draf baru" in L4's
"+ Buat", and search results for RET/2026/00031 and KA40-0001 in E5. An invoice has no draft in
E2, so T06 creates a sales order.

A board on the canvas forgets its state when it is opened again: E3 reopens on its default scope,
Jakarta. For T05 the moderator sets E3 to Grup Maju before the task, and only the predictions are
scored, not whether the board kept its scope on return. That needs the built shell.

Click every expected path through in the pilot. A path that is missing is added to the mockup before
the round, not improvised during a session.

## Recording

One row per attempt. Identity, consent, and payment are kept apart from task notes.

| Participant / role / earlier system | Round / version / order / task | Start board / permission / scope | First click / on a valid path? | Path with times | Result: independent, helped, failed, or prototype defect | Seconds | Scope predicted / actual / evidence | SEQ 1–7 / confidence 1–5 | Issue code / anonymous quote |
| --- | --- | --- | --- | --- | --- | ---: | --- | --- | --- |

- Time runs from when the scenario is understood to when the participant shows the evidence or
  gives up. Past 3 minutes for a single search or 5 minutes for a multi-step task, ask whether to go
  on; record helped time separately.
- After each task ask the Single Ease Question (1 very hard to 7 very easy); for interpretation and
  scope tasks also "Seberapa yakin Anda?" (1–5).
- A first click that misses and a final success are two separate observations.
- Issue codes: `LOKASI` wrong expected address, `LABEL` unclear term, `CABANG` missed branch line,
  `CAKUPAN` wrong entity, unit, or tab, `MAKNA` misread figure, `PEMILIK` misunderstood claim,
  `PROTOTIPE` broken path. Two researchers code the first three sessions together.

## Thresholds and decisions

With at least five attempts per task, version, and population, a task is fixed when fewer than 4 of
5 succeed independently, fewer than 3 of 5 first clicks are on a valid path, or the median SEQ is
below 5. For larger n use 80% and 60%, and always report numerator and denominator. Scores of two
changed versions are never pooled. One wrong issuer believed right, or a limited subtotal taken as
the group total, blocks that flow until fixed and retested.

| ADR item | Keep when | Change or test an alternative when |
| --- | --- | --- |
| 0161 branch lines, history, group close | People reach the work on a valid path and explain the business state | The location is right but the line is missed: change the line's place or label. History is sought from "Perlu tindakan" again and again: surface the fixed address there. |
| 0161 spine per role | People start varied work from flows, search, or their own queue | In each round at least 2 of 3 people in a role independently name the same register as the start of at least 2 of their last 3 real tasks, and the task observations agree: test a mixed spine for that role against the current one with new participants, counterbalanced. |
| 0162 scope per tab | People predict the scope before switching, check it on screen, and choose the right issuer | One wrong issuer: fix the form and the final action. At least 2 people in a round mispredict on two different switches: make the tab and top-bar link clearer. Still so for 2 new people after the fix: test a global scope for work screens, with documents still bound to their entity, and adopt it only if scope errors fall without more wrong issuers. |
| 0162 ownership | People tell seeing team work apart from owning it | At least 2 in a round open an item and believe they took it: change the verb, the button's place, and the state after claiming. |

## Ethics

Voluntary invitation for real roles; no manager watches their own staff. Separate consent for taking
part, recording, and quoting, and a notes-only session with the same incentive. Participants share
only the prototype window with notifications off. A withdrawal contact and deadline are given before
the session. Raw recordings stay with the researchers and are deleted 30 days after synthesis. The
incentive is paid also when someone stops early. Times are stated with WIB, WITA, or WIT.

This plan tests interface behavior on a prototype. Backend authorization, transactions, screen
readers, and browser performance are tested separately.
