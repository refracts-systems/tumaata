# Reference: How Other ERPs Answer the Owner's Open Questions

> **Status:** Reference analysis
>
> **Reviewed:** December 24, 2026
>
> **Owns:** What the documentation of SAP, Oracle, Dynamics 365, NetSuite, and Odoo says about 21
> questions the mockups left to the owner, with the sources.
>
> **Does not own:** What tumaata does. The owner agreed to the choices on 24 December 2026; ADR-0195 to
> ADR-0201 hold them, and [`depth-foundations.md`](../../proposals/depth-foundations.md) holds the order.
>
> **Related documents**
>
> - Whole modules, Odoo and SAP: [`../../proposals/erp-module-parity-plan.md`](../../proposals/erp-module-parity-plan.md)
> - Migration-first comparison: [`./migration-first-erp-comparison.md`](./migration-first-erp-comparison.md)

The comparison reads public documentation, not the products. "Not found" means that no official page was
found, not that the product lacks it. Links to a blog or to a tax summary by a third party are marked.

## The choices

| Question | Choice | Decision |
| --- | --- | --- |
| Two approvers disagree | One rejection rejects; a step asks for one person or for everyone | ADR-0195 |
| Response time and pauses | Two clocks; only resolution pauses, with evidence of waiting for the customer | ADR-0198 |
| A target per KPI | Entered by hand per figure, legal entity, and month, in versions | ADR-0201 |
| Change tracking while there is stock | One document gives the counted stock its lots or serials; quantity and value stay | ADR-0196 |
| Quality hold | One quality person releases; an item may require a second from another function | ADR-0197 |
| Proof of delivery | Recorded on the delivery; holds the invoice only for customers who ask for it | ADR-0200 |
| Refund | Starts from a return with a reason and an outcome per line; approval above a limit | ADR-0200 |
| Discount review | Approval above a percent; lapses when the price changes | ADR-0195, ADR-0200 |
| One invoice a month | A setting per customer; a draft is prepared at month end | ADR-0200 |
| Down payment | A liability, deducted from later invoices, refundable | ADR-0200 |
| E-mail provider | An SMTP relay; the owner still chooses the brand | ADR-0141 |
| Reminders in bulk | The system prepares the list, a person reviews it, then it is sent | ADR-0201 |
| Personal e-mail preference | A person may switch a kind off unless the company requires it | ADR-0201 |
| Grants per branch or warehouse | Warehouse first; lists are filtered | ADR-0199 |
| Access review | Each quarter by the manager; what is not answered goes to the administrator | ADR-0199 |
| Emergency access | A temporary role with a reason, reviewed afterwards | ADR-0199 |
| Role templates | Copied by the tenant; a new version does not change the copy | ADR-0199 |
| Sign-in provider | OpenID Connect; administrators need a second factor | ADR-0169 |
| Conflicting duties | The grant is held; it may go on with a reason, an owner, and an end date | ADR-0199 |
| Risk register, printed evidence | Evidence is printed from the frozen approval; the register waits for a pilot with an audit committee | depth-foundations |
| Search and filters | Names by the start of each word; no switch per field for filtering | ADR-0201 |

Two choices differ most from what the pages describe: a pause needs evidence instead of a ticket status,
and stock keeps its movements when it gets an identity. For risk management and access reviews the large
suites are far ahead.

## Approval

| System | How a step with several people works |
| --- | --- |
| Dynamics 365 | [Four policies per step](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/organization-administration/configure-approval-step-workflow): one person, majority, percentage, or everyone. In its example of two people who disagree, the document is rejected and returns to the requester |
| Oracle Fusion | [Serial, consensus, or first responder wins](https://docs.oracle.com/en/cloud/saas/procurement/26b/oapro/various-aspects-of-approval-rules.html) |
| SAP S/4HANA | [The effect of a rejection is configurable](https://learning.sap.com/courses/implementing-sap-s-4hana-cloud-public-edition-sourcing-and-procurement/defining-workflows-in-sourcing-and-procurement_a17030df-33b7-4c0e-a8c6-31ec490618e9) in the purchase order workflow |
| Odoo | [An approver can be required](https://www.odoo.com/documentation/20.0/applications/hr/approvals.html); one refusal makes the request Refused |

Majority and percentage matter for committees, and no board asks for them.

## Service time

| System | Two clocks | What stops the clock |
| --- | --- | --- |
| Dynamics 365 | [Yes](https://learn.microsoft.com/en-us/dynamics365/customer-service/administer/define-service-level-agreements) | [Statuses chosen by the administrator](https://learn.microsoft.com/en-us/dynamics365/customer-service/administer/set-pause-conditions-sla), which may differ per clock; the due time is [updated on resume](https://learn.microsoft.com/en-us/dynamics365/customer-service/use/customer-service-hub-user-guide-case-sla) |
| Oracle Fusion | [Yes](https://docs.oracle.com/en/cloud/saas/fusion-service/fahdg/set-up-milestones-for-hr-help-desk.html) | [Start, pause, and completion conditions](https://docs.oracle.com/en/cloud/saas/fusion-service/farhd/add-the-milestone-to-the-manage-service-milestone-configuration.html) per milestone |
| SAP Service Cloud | [Yes](https://answers.sap.com/t5/crm-and-cx-blogs-by-members/set-up-service-level-in-sap-service-cloud-v2/ba-p/13578106) (blog of a community member) | Time in "customer action" is added to the resolution due time only |
| Odoo | Through several SLA policies | [Excluded stages](https://www.odoo.com/documentation/17.0/applications/services/helpdesk/overview/sla.html) |

## KPI targets

| System | Who sets a target, and for what |
| --- | --- |
| Dynamics 365 Sales | [A goal has an owner and a period](https://learn.microsoft.com/en-us/dynamics365/sales/create-edit-goal-sales); only some roles create it, and goals roll up to a parent |
| SAP S/4HANA | [Usually set by management](https://learning.sap.com/courses/discovering-sap-s-4hana-embedded-analytics/working-with-smart-business-kpis_aa722ae8-5aa9-47db-b2d4-7252da8014da), shown as green, yellow, or red |
| Oracle | [Thresholds entered by the user](https://docs.oracle.com/en/cloud/saas/otbi/otbi-user/how-are-kpis-evaluated.html) |
| NetSuite | [Can be a formula](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N612785.html), such as sales against quota |

No comparable Odoo page was found.

## Stock

**Changing how an item is tracked while it has stock.**

| System | Allowed? |
| --- | --- |
| SAP | No; [stock must be zero](https://userapps.support.sap.com/sap/support/knowledge/en/2477095) in this and the previous period |
| Dynamics 365 | No; [stock must be zero](https://learn.microsoft.com/en-us/dynamics365/supply-chain/cost-management/inventory-costing-faq) and its transactions financially closed |
| Oracle Fusion | Not for serials [while there is stock or a pending transaction](https://docs.oracle.com/en/cloud/saas/supply-chain-and-manufacturing/25d/fapim/what-are-the-checks-performed-for-attribute-changes.html) |
| Odoo | [Official steps](https://www.odoo.com/documentation/master/applications/inventory_and_mrp/inventory/product_management/product_tracking/reassign.html): set stock to zero, switch tracking on, enter it again with lots |

All four make people record stock leaving and entering that never moved.

**Releasing a quality hold.**

| System | How |
| --- | --- |
| SAP | [One usage decision](https://learning.sap.com/courses/implementing-sap-s-4hana-quality-management/perfoming-usage-decisions_e926fbdd-a525-472d-8dfe-f34ebdc0849f) by a quality engineer moves stock to unrestricted or blocked |
| Dynamics 365 | Direct validation, or [an approval workflow](https://learn.microsoft.com/en-us/dynamics365/supply-chain/inventory/quality-orders) |
| Oracle Fusion | [Electronic signatures](https://docs.oracle.com/en/cloud/saas/supply-chain-and-manufacturing/26d/fauqm/electronic-signatures-and-electronic-records-for-quality.html) with approvers set by rules |

The Odoo quality page could not be opened.

## Sales

- **Proof of delivery.** SAP marks [customers who need it](https://help.sap.com/saphelp_46C/helpdata/EN/c4/13c0da0f9011d3b47f006094b9b9dd/content.htm)
  and invoices the confirmed quantity. Oracle can [hold an order before billing](https://docs.oracle.com/en/cloud/saas/supply-chain-and-manufacturing/25d/faiom/get-delivery-dates-from-shipping.html)
  until the delivery date arrives. Not found for Odoo and Dynamics 365.
- **Refund.** Dynamics 365 uses [a return number and disposition codes](https://learn.microsoft.com/en-us/dynamics365/supply-chain/sales-marketing/sales-returns),
  including credit without goods. SAP chooses [a refund per item](https://learning.sap.com/courses/functions-innovations-in-sap-s-4hana-sales/managing-customer-returns_f224d287-07ad-41fe-9897-2eb2ee4b33dc)
  and can [approve a credit below a limit by itself](https://learning.sap.com/courses/functions-innovations-in-sap-s-4hana-sales/using-workflow-functionality-in-sap-s-4hana-sales_e32920ef-799a-4656-92f9-80f273222581).
- **Discount review.** Oracle documents [the same case](https://docs.oracle.com/en/cloud/saas/supply-chain-and-manufacturing/26c/faiom/overview-of-setting-up-approval.html):
  a limit of 10%, and a discount of 20% goes to the order manager. SAP asks for approval of
  [a changed price](https://learning.sap.com/courses/functions-innovations-in-sap-s-4hana-sales/using-workflow-functionality-in-sap-s-4hana-sales_e32920ef-799a-4656-92f9-80f273222581).

| System | One invoice for a month |
| --- | --- |
| Oracle Receivables | [A monthly cycle in the customer profile](https://docs.oracle.com/en/cloud/saas/financials/25d/fairp/example-of-setting-up-balance-forward-billing.html), with exceptions |
| SAP | [Collective billing](https://learning.sap.com/courses/implementing-sap-s-4hana-cloud-public-edition-sales-advanced-business-processes/sales-order-processing-with-invoice-list-and-collective-billing-bkz-_f2edf72d-9d99-476f-ab9b-e49d12d5b918) of one customer's deliveries |
| Dynamics 365 | [Orders combined by invoice account](https://learn.microsoft.com/en-us/dynamics365/finance/accounts-receivable/configure-customer-invoices) at posting |

| System | Down payment |
| --- | --- |
| NetSuite | [A customer deposit](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N1296349.html) is a liability until applied, and can be refunded |
| SAP | [A down payment request](https://learning.sap.com/courses/project-financials-control-in-sap-s-4hana/performing-milestone-billing-with-down-payments) posts nothing; the final invoice deducts what remains |
| Dynamics 365 | [A prepayment invoice](https://learn.microsoft.com/en-us/dynamics365/finance/accounts-receivable/customer-prepayment-invoice) carries tax and is applied to the final invoice |
| Odoo | [A percent or a fixed amount](https://www.odoo.com/documentation/18.0/applications/sales/sales/invoicing/down_payment.html), deducted in the final invoice |

**Indonesian tax, to be confirmed by a tax adviser before anything is built.** Both rules come from
summaries by third parties. A combined tax invoice covers
[one buyer in one calendar month](https://ortax.org/ketentuan-terbaru-dalam-membuat-faktur-pajak-gabungan)
and is due by the end of that month, so the draft must be ready before the month turns. A tax invoice for
an advance is made [when the advance is received](https://dudiwahyudi.id/2026/09/15/saat-pembuatan-faktur-pajak/),
for the amount paid.

## Outgoing messages

- **Provider.** Dynamics 365 offers [Microsoft Graph or SMTP](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/organization-administration/configure-email),
  with a separate provider for batch mail and a limit per minute.
- **Personal preference.** In Oracle Fusion Sales the company sets the default and
  [each person may still refuse e-mail](https://docs.oracle.com/en/cloud/saas/sales/fasqa/how-do-i-stop-users-from-being-spammed-with-reminders.html).
  Dynamics 365 chooses e-mail [per alert rule](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/get-started/alert-email-notifications).

| System | Reminders reviewed first? | Exceptions |
| --- | --- | --- |
| SAP | Yes, [the proposal can be changed](https://learning.sap.com/courses/configuring-additional-settings-in-financial-accounting-in-sap-s-4hana/executing-the-dunning-program) | By changing the proposal |
| NetSuite | [A manual queue](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_4047184180.html), or automatic | [Paused](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_4026576646.html) while a customer disputes an invoice |
| Odoo | [Manual or automatic](https://www.odoo.com/documentation/17.0/applications/finance/accounting/payments/follow_up.html), per level and customer | A customer can be left out |
| Dynamics 365 | [A preview](https://learn.microsoft.com/en-us/dynamics365/finance/accounts-receivable/collections-process-automate) before the automatic run | Small balances, and days between messages |

## Access

| System | How data is limited |
| --- | --- |
| Oracle Fusion | [Person, role, and data](https://docs.oracle.com/en/cloud/saas/applications-common/26d/facsa/data-access.html) are joined; an inventory organization is one kind of data |
| NetSuite | [Per location on the role](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N265799.html), optionally view only |
| SAP | [Organization values in the role](https://learning.sap.com/courses/implementing-sap-s-4hana-cloud-public-edition/defining-restrictions-for-business-roles_c9db7dc6-142e-4082-bed0-87ba818a3ede) |
| Dynamics 365 | [Data policies](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/sysadmin/security-architecture) remove rows |
| Odoo | [Record rules](https://www.odoo.com/documentation/20.0/applications/general/users/access_rights.html) per user group |

- **Review.** Microsoft Entra offers [the manager as reviewer](https://learn.microsoft.com/en-us/entra/id-governance/create-access-review)
  and warns that removing access by itself can remove everyone's when a reviewer does not answer. Oracle
  uses [approve, remove, or investigate](https://docs.oracle.com/en/cloud/saas/risk-management-and-compliance/fauac/using-access-certifications.pdf).
  SAP Access Control asks [the manager or the role owner](https://learning.sap.com/courses/exploring-the-fundamentals-of-sap-system-security/describing-sap-access-control_d8e2aac1-e2ff-4d2e-ae86-d06fcfaa1f85).
- **Emergency.** SAP Access Control has firefighter accounts with an owner, a controller, and a log (same
  page). Microsoft advises [two emergency accounts](https://learn.microsoft.com/en-us/entra/identity/role-based-access-control/security-planning)
  for when administrators are locked out.
- **Role templates.** In NetSuite a customized standard role is
  [a new role](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/bridgehead_N286284.html).
  SAP has an application to review role changes after an upgrade (the page on restrictions above).
- **Sign-in.** Dynamics 365 uses Microsoft Entra ID (the page on data policies above). NetSuite supports
  [SAML and OpenID Connect](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/chapter_4369651411.html)
  and always asks administrators for a second factor.
- **Conflicting duties.** Dynamics 365 [shows an error](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/sysadmin/identify-resolve-conflicts-segregation-duties),
  and the administrator refuses or allows it with a reason. SAP Access Control checks before access is
  given and can attach a compensating control.

## Governance

- **Risk register.** SAP sells it as [a separate product](https://www.sap.com/products/financial-management/risk-management.html).
  Oracle has [a matrix of risks and controls](https://docs.oracle.com/en/cloud/saas/risk-management-and-compliance/26b/fafrc/financial-compliance-reports.html)
  that also prints control assessments as PDF. In Dynamics 365 only
  [cases from audit policy violations](https://learn.microsoft.com/en-us/dynamics365/finance/general-ledger/audit-policy-violations-cases) were found.
- **Printed evidence.** Dynamics 365 shows [the approval history of a document](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/fin-ops/organization-administration/tasks/view-workflow-history) on screen.

## Search and filters

| System | Name | Number |
| --- | --- | --- |
| NetSuite | [Part of a word](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N637092.html) by default | Exact by default |
| Business Central | [Part of a word](https://learn.microsoft.com/en-us/dynamics365/business-central/ui-enter-criteria-filters) in the old search, start of a word in the new one | Same as a name |
| SAP Fiori | [Set per attribute by a developer](https://www.sap.com/design-system/fiori-design-web/v1-148/foundations/integration-and-services/sap-fiori-launchpad/enterprise-search), including similar matches | Same as a name |

Business Central filters on every field, also hidden ones (same page). Odoo has
[custom filters](https://www.odoo.com/documentation/17.0/applications/essentials/search.html) that can be
saved and shared. NetSuite has [a switch per custom field](https://docs.oracle.com/en/cloud/saas/netsuite/ns-online-help/section_N640579.html),
for global search and not for list filters.
