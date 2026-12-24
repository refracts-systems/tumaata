# Open Findings

> **Status:** A short list, last checked against the code on 24 December 2026. It holds problems that were
> found while doing something else and that no ADR, proposal, or rule already tracks. Remove a line when
> it is fixed.
>
> **Elsewhere:** what a decision still lacks is under `Implementation` in its ADR; the order of the next
> foundations is in [`depth-foundations.md`](./depth-foundations.md); what a mockup lacks is in the
> [gap register](./mockup-screens-backend.md#gap-register-2026-12-23).

| Finding | Where | What it needs |
| --- | --- | --- |
| The signer and the key registry of the financial verification are placeholders | `erp/runtime/adapters/financial-verification-signer.ts`, `TODO(financial-prod)` | A production signer before go-live |
| "Today" is the UTC day. Before 07.00 in Jakarta an approval delegation and the fiscal date of a ticket number still count as yesterday | `framework/modules/approvals/src/service.ts`; the owner chose UTC for all but the day close ([`day-close.md`](./day-close.md)) | A new owner decision, then the time zone of the legal entity as in ADR-0192 |
| A manual journal on the cash drawer's account is accepted on a day whose cash is closed. The difference shows only at the next count | `erp/modules/settlement/src/cash-closes.ts`, ADR-0193 | A check in Accounting, or a warning at the count |
| A chart applied before ADR-0193 has no account for `cash_over_short`, so the first difference cannot be approved | ADR-0193, Consequences | Adding the posting rule per legal entity before the first count |
| `evaluateSeparationOfDuties` is exported and tested, and nothing calls it | `framework/modules/authorization/src/sod.ts` | Use it when ADR-0199 lets a conflict hold a grant, or remove it |
| The inventory table of the parity plan describes September: sales, procurement, and accounting have since gained much of what it calls missing | [`erp-module-parity-plan.md`](./erp-module-parity-plan.md) | Rewriting the "today" columns from the module rules |
| A branch has no structured NITKU, the Indonesian number of a place of business; it has free text only | `localTaxRegistration` of a branch | A field with validation, together with the Coretax export (ADR-0111) |
| `apps/web/public/logo.svg` still draws the name RITSEI, and nothing uses the file | The new logo is [`tumaata-lockup-horizontal.svg`](../design/tumaata/brand/tumaata-lockup-horizontal.svg) | Replacing it with the next UI work |
