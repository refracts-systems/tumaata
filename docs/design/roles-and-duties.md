# Roles, Duties, and Grants of an Example Company

> **Status:** Hypothesis, not a rule and not seed data. The example is the trading company C3 of the
> [org charts](./company-org-charts.md). The capabilities exist in the code (checked 24 December 2026);
> who holds them, how often, and on which device is a guess that no user has confirmed.
>
> **Used by:** the role homes (S7) and the role templates of
> [ADR-0199](../decisions/0199-compose-access-from-scope-time-and-exception.md), in
> `framework/modules/authorization/src/role-templates.ts`. The templates split posting journals from closing
> periods, so an accountant is a role of its own there.
>
> **Related:** [`refusals-on-screen.md`](./refusals-on-screen.md) ·
> [`../architecture/authorization.md`](../architecture/authorization.md)

## Roles

Depth is the word of the org charts: operate runs the steps, own answers for the flow, oversee watches
across flows. Scope is the intended one: `[LE]` legal entity, `[WH]` warehouse, `[T]` tenant. A grant can
be limited to a legal entity or a warehouse. A role is limited only as far as its widest capability, so the
templates split what a role shares with everybody (`shared_records`), sets for the whole company
(`price_manager`, `party_records`, `finance_policies`), or posts in the books (`warehouse_documents`) from its daily work.

| Role | Depth | Main work | Often, on | Capabilities |
| --- | --- | --- | --- | --- |
| Sales | Operate | Quotations, orders, where a delivery is | Daily, desktop; phone to look | `sales.quotation.create`, `.send`, `.decide`, `sales.order.create`, `.confirm`, `sales.order_advance.request` `[LE]` |
| Sales manager | Own | Price lists, cancelling orders, customers | Weekly, desktop | `sales.price_list.configure`, `sales.order.cancel`, `sales.customer.create`, `sales.customer_return.request` `[LE]` |
| Buyer | Operate | Purchase orders and what is still to arrive | Daily, desktop | `procurement.purchase_order.create`, `.confirm`, `procurement.purchase_return.create` `[LE]` |
| Purchasing manager | Own | Suppliers and their prices, cancelling orders | Weekly, desktop | `procurement.supplier_account.create`, `procurement.supplier_price.configure`, `procurement.purchase_order.cancel` `[LE]` |
| Warehouse staff | Operate | Receive, deliver, return, count, transfer | Daily, tablet and phone | `procurement.purchase_receipt.receive`, `sales.delivery.record`, `sales.delivery_proof.record`, `sales.customer_return.receive`, `inventory.stock.count`, `inventory.stock_transfer.create` `[WH]` |
| Warehouse manager | Own | Adjustments, transfers, reservations | Daily, desktop and tablet | `inventory.stock.adjust`, `inventory.stock_transfer.confirm` `[WH]` |
| Receivables | Operate | Invoices, receipts, bank matching, credit notes | Daily, desktop | `billing.customer_invoice.create`, `billing.credit_note.create`, `communication.reminder_run.start`, `localization_id.tax_invoice.export`, `settlement.payment.receive`, `settlement.bank_statement.reconcile` `[LE]` |
| Company records | Operate | Customers and suppliers with their addresses, contacts, and bank accounts | Weekly, desktop | `party.create`, `party.party_address.add`, `party.party_contact.add`, `party.party_bank_account.add` `[T]` |
| Payables | Operate | Supplier bills and payments | Daily, desktop | `billing.supplier_bill.create`, `billing.missing_goods.clear`, `localization_id.withholding.record`, `settlement.payment.make` `[LE]` |
| Finance manager | Own | Approvals, periods, credit limits, payment terms | Daily, desktop | `procurement.purchase_order.approve`, `accounting.journal.post`, `accounting.period.open`, `.close`, `sales.credit_limit.configure`, `settlement.payment_term.configure`, `settlement.payment.approve`, `billing.missing_goods.approve` `[LE]` |
| Finance director | Own | Large approvals, policies, reports, opening balances | Weekly, desktop; phone to approve | `procurement.purchase_order.approve`, `settlement.payment.approve`, `billing.missing_goods.approve`, `billing.bill_control.configure`, `accounting.opening_balance.post`, `accounting.migration.sign_off` `[LE]`, `approvals.policy.configure`, `insights.kpi_target.set`, `party.party_bank_account.confirm` `[T]` |
| Service agent | Operate | Answering and resolving tickets | Daily, desktop | `helpdesk.ticket.create`, `.read`, `.resolve` `[LE]` |
| Service manager | Own | Who works what, targets, and agreements with customers | Weekly, desktop | `helpdesk.ticket.assign`, `helpdesk.target.configure`, `helpdesk.service_agreement.configure` `[LE]` |
| President director | Oversee | One summary and the rare large decision | Weekly, phone | read capabilities only `[LE]` |
| IT | none | Accounts, access, imports | Weekly, desktop | `identity.user_account.create`, `communication.email_requirement.configure`, `onboarding.import.apply` `[T]`, and granting access |

Until users say otherwise, three home screens cover these roles: a queue of actions (finance manager), a
work queue on a tablet (warehouse), and one status page (president director).

## Duties one person should not combine

The code refuses the first five. The others are proposals for a company's own duty rules (ADR-0191), which
stop a grant that would open a conflict (ADR-0199).

| Duties | Why | State |
| --- | --- | --- |
| Raise and approve a purchase order | Nobody approves their own request | refused |
| Enter a bill that differs from its order and approve paying it | Same | refused |
| Ask to claim or write off goods that never came and approve it | Same; without a policy nobody can | refused |
| Ask for a payment and approve it | Same; it applies where the company has a policy for payments | refused |
| Enter a party's bank account and confirm it | The second look would be the first one again | refused |
| Enter a supplier's bank account and pay it | One person could pay themselves | proposal, and found on the payment (`SET-PAYEE-1`) |
| Receive goods and enter the supplier's bill | One person could pay for goods that never came | proposal |
| Pay and reconcile the bank | The payer would confirm their own payment | proposal |
| Post manual journals and close the period | The last journal would have no second look | proposal |
| Count stock and adjust it | The counter would approve their own difference | proposal |
| Ask for a customer's return and credit it | One person could credit goods that were kept | proposal |
| Credit a customer and send the money back | One person could pay out a credit nobody checked | proposal |
| Take in money and undo the receipt | One person could keep the money and open the invoice again | proposal |
| Grant access and hold a finance capability | A person could give themselves the missing half | proposal |

## Questions for the first pilot

1. Do these roles exist there, or does one person hold several?
2. Which five tasks does each person name first, and how often do they do them?
3. Who really uses a phone, and for what? The guess: approving and looking, not entering.
4. Who decides outside working hours, and who stands in during leave?
5. Does the president director open the application, or only receive a report?
6. Should a person see that an action exists when they may not take it, for example to ask someone else?
