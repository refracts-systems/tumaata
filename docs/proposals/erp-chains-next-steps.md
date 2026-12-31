# Proposal: ERP Chains, Next Steps and Merge Plan

> **Status:** The Phase 4–6 branch was merged into `main` in #17 (2026-10-20); section 4 is the
> open follow-up list and is still a proposal until each item gets its own branch.
>
> **Owns:** The known gaps left by the Phase 4–6 implementation (the experiment branch merged in #17),
> the order in which they were closed, and the follow-up work that remains.
>
> **Does not own:** The phase definitions and decisions D1–D10, which belong to the
> [ERP parity plan](./erp-module-parity-plan.md), and each decision's rationale, which belongs to
> ADR-0095 through ADR-0104 (all Accepted).
>
> **Related documents**
>
> - ERP parity plan, implementation status: [`./erp-module-parity-plan.md`](./erp-module-parity-plan.md)
> - ADR index: [`../decisions/README.md`](../decisions/README.md)
> - Deferred lint rules: [`./anti-slop-deferred-rules.md`](./anti-slop-deferred-rules.md)

## 1. Where the branch stood

The experiment branch (`exp/erp-chains`, merged as #17) was 19 commits on `main` `143944c`: numbering, ledger, party contacts, product,
valued inventory, tax, Order-to-Cash, Procure-to-Pay, a cleanup, the anti-slop lint, and four fixes. Three chain
tests prove the exit criteria against PostgreSQL. The diff is 292 files; about 300,000 of the added
lines are Drizzle `snapshot.json` files, so the reviewable source is far smaller.

## 2. Should the branch merge first?

**Yes, once reviewed.** The reasons:

1. **The ADRs are Accepted in this branch.** ADR-0095 to ADR-0104 were reworded to match the code
   and accepted in the same PR as the code, so code and decisions land together. Accepted ADRs are
   not rewritten afterwards.
2. **Four known gaps were correctness gaps, not features** (section 3); they are fixed here so no
   migration or behavior change lands on top of shipped numbering and billing.
3. **One reviewable unit is too large.** The commits are already one per module and phase.

**Order followed**

1. Fixed the four correctness gaps on this branch (section 3), one commit each.
2. Reviewed the ten ADRs, updated their wording to match the code, and accepted them in the PR.
3. Open **one PR** for the branch. The repository squash-merges, which flattens the commits into
   one; if per-phase history matters, ask for a merge commit or split into three PRs: Phase 4
   (numbering, ledger, party), Phase 5 (product through settlement), Phase 6 (approvals through
   P2P), with lint and cleanup riding on the last. The commits depend on each other linearly, so the
   PRs would stack.
4. After merge, start every item in section 4 from `main` on its own branch.

## 3. Correctness gaps closed on this branch

| #   | Gap                                                                             | Resolution                                                                                                                                                                                                       | Proven by                                                                                                                            |
| --- | ------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| C1  | The legacy purchase order confirmation bypassed approval policies               | `confirmPurchaseOrder` consults `ApprovalService` when provided and fails with `PurchaseOrderApprovalRequired`, leaving a pending request                                                                        | `tests/chains/procure-to-pay.postgres.test.ts`                                                                                       |
| C2  | Documents were numbered by calendar year, not the legal entity's fiscal year    | A `FiscalCalendar` port in numbering, implemented by Accounting from the accounting configuration; services no longer pass a month                                                                               | `tests/chains/fiscal-calendar.postgres.test.ts` (April fiscal year)                                                                  |
| C3  | A supplier credit note left the price difference in goods received not invoiced | Bill lines store `matched_value`; a credit note returns it pro rata and reverses the variance. After a bill and a full credit, goods received not invoiced and variance return to their balances before the bill | `tests/chains/procure-to-pay.postgres.test.ts`                                                                                       |
| C4  | Aging changed when later payments arrived                                       | `invoice_settlements.settled_on` and `payment_allocations.allocated_on` record the business date; open items and unallocated payments are computed as of the report date                                         | `tests/chains/order-to-cash.postgres.test.ts` and `procure-to-pay.postgres.test.ts` (aging equals the control account on past dates) |

## 4. Follow-up work after merge

Each item gets its own branch from `main`, and an ADR only where noted.

| #   | Item                                              | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| --- | ------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | **Web screens for the new documents** | Mostly done: quotation, delivery, invoice, receipt, payment, supplier bill, aging and statement have routes and screens. Credit notes and later allocation of a payment have a route but no screen. |
| F2  | **Invoice PDF and email** | Partly done: a billing document prints on its own and the browser saves it as a PDF. The rest is decided in [ADR-0110](../decisions/0110-issue-invoices-as-immutable-numbered-artifacts-and-send-by-communication.md) (Accepted): an immutable numbered artifact rendered by a job with the engine of the form designer ([ADR-0287](../decisions/0287-render-stored-pdfs-with-the-same-engine.md)) once its activation gates pass, and email through the Communication Platform over SMTP, sent manually first and automatically as a tenant setting later. |
| F3  | **Custom fields (extension points, decision D8)** | Done on [ADR-0109](../decisions/0109-release-custom-fields-as-an-extension-point.md) (Accepted): owners release a custom-field point in their manifest; the `custom-fields` framework module stores definitions and values; Product and the Sales customer have definitions and values routes. The web app shows and edits values on Product and customer detail pages, and defines fields for customers. Remaining: retiring a field and embedding values in the base DTO. |
| F4  | **Credit limit** | Done: [ADR-0108](../decisions/0108-gate-order-confirmation-on-customer-credit-limit.md) (Accepted). Sales owns the limit and gates order confirmation under a lock on the customer, counting open invoices and confirmed orders not yet invoiced; Billing answers through a port Sales defines. |
| F5  | **Indonesian localization (`localization-id`)** | Stage A done on [ADR-0111](../decisions/0111-sequence-localization-id-on-public-contracts.md) (Accepted): the `localization_id` module provides the Indonesian chart, PPN tax codes, and NPWP and NIK checks through a chart template registry in Accounting and identifier scheme rules in Party, with one setup command. Dated rates are done in Tax ([ADR-0119](../decisions/0119-date-tax-rates-with-periods-on-the-tax-code.md)); the rest of Stage B (withholding, Coretax export) is open; Coretax is not required in the first pilot month. |
| F6  | **Anti-slop rule discussion**                     | Done: all six rules are decided and enabled, see [`anti-slop-deferred-rules.md`](./anti-slop-deferred-rules.md).                                                                                                                                                                                                                                                                                                                                                                 |
| F7  | **Superseded document routes**                    | Done for two: `POST /sales/quotations` (replaced by `/sales/quotation-documents`) and the unvalued `POST /procurement/purchase-orders/:id/receipts` (replaced by `valued-receipts`) are removed; their services stay for the chain tests. Kept on purpose: `POST /procurement/purchase-orders` and its `confirm`, the only route that returns a consistency token for read-your-writes and a coherent pair with the legacy order flow. `POST /sales/orders`, `confirm` and `cancel` are still used by the web app. |
| F8  | **Setup a person cannot do yet** | Found on 2026-12-22 by running both chains against the API on a temporary database. (1) Done: `POST /sales/party-customers` creates the Party customer that Order-to-Cash needs (`SAL-CUST-2`), and `tests/chains/http-chains.postgres.test.ts` runs the main path of both chains through the API. The web app still calls `POST /sales/customers`, whose legacy customer has no legal entity and cannot be quoted or invoiced. (2) Routes without a web screen: chart template, registering a product as a stock item, party addresses, default tax codes. A valued receipt fails until the product is registered, and an invoice fails until the customer has a billing address. (3) Done as commands: price lists (create, set a price, assign to a customer), payment terms (create, assign to a party), approval policies and quotation expiry have routes, tested in the same chain test. Price lists (with dated prices and a bulk save, ADR-0181) and payment terms can also be read and changed over HTTP. `GET /approvals/policies` lists the approval policies, and a policy for an unknown subject type is refused. The `situations-worker` process expires quotations on a schedule. What remains are the web screens. |

## 5. Risks and assumptions

- The two chain tests use one fixture shape. Several legal entities per tenant are tested for group
  reads (`org-units-consolidation`, `intercompany-elimination`); concurrent stock
  postings for two entities are tested in `tests/chains/concurrent-commands.postgres.test.ts`;
  multi-currency is untested because there is no multi-currency posting.
- The experiment branch was tested on PostgreSQL 19 in WSL. A code read of the three migrations with
  deferred constraint triggers (`protect_valuation_consistency`, `protect_invoice_open_amounts`,
  `protect_payment_allocations`, 2026-10-24) found them consistent with ADR-0100 and ADR-0102: each
  `SECURITY DEFINER` function pins `search_path`, the checks run at commit and fail closed, and
  posted rows are immutable except the one derived column. Two payments settling the same
  invoice at once are covered by `tests/chains/concurrent-commands.postgres.test.ts`. `TRUNCATE` is
  refused on these tables since 2026-12-23. A human reviewer should still read them;
  `approvals` and the procurement documents add no deferred triggers.
- Server build status is unverified, as the repository reports for every change.
