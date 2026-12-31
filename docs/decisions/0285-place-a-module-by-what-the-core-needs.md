# ADR-0285: Place a Module by What the Core Needs

- Status: Accepted
- Implementation: Partial (the four extensions stand where the rule puts them; the first gap below is open, ADR-0286 closed the second)
- Date: 2026-12-31
- Amends: ADR-0091 (decision 1, `extensions/` holds tumaata's own modules too), ADR-0132 (why Helpdesk is an extension)
- Compatible with: ADR-0109, ADR-0133, ADR-0134, ADR-0136, ADR-0172, ADR-0174, ADR-0197, ADR-0202, ADR-0232
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0286 (the second gap)
- Changes: `extensions/README.md`, `ARCHITECTURE.md`, `docs/proposals/erp-module-parity-plan.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Framework, ERP, and extensions: [`./0091-adopt-framework-and-flagship-erp.md`](./0091-adopt-framework-and-flagship-erp.md)
> - Helpdesk: [`./0132-adopt-a-helpdesk-extension-for-work-without-a-document.md`](./0132-adopt-a-helpdesk-extension-for-work-without-a-document.md)
> - Migration chains of extensions: [`./0136-adopt-per-extension-migration-chains.md`](./0136-adopt-per-extension-migration-chains.md)
> - Localizations: [`./0172-keep-localizations-in-extensions.md`](./0172-keep-localizations-in-extensions.md)
> - Human resources and payroll: [`../proposals/extension-gaps.md`](../proposals/extension-gaps.md#placement-of-hr-and-payroll)

## Context

ADR-0091 describes `extensions/` as a place for the modules of other developers and customers. Four modules are in it, and
tumaata wrote all of them: Helpdesk, Governance, Quality, and the Indonesian localization. Only the localization has a
written reason (ADR-0172).

ADR-0132 gives two reasons for Helpdesk. It proves the path for extensions, and a ticket is work without a document. The
second no longer holds in full: a ticket can name a customer, and an agreement with that customer has targets and hours
(ADR-0198, ADR-0232). Neither reason says how to place the next module, such as human resources.

## Decision

1. **Two questions place a new business module.**
   - Would selling, buying, stock, or the books be wrong or stop without it, for a company in any country?
   - Would a core module have to read its facts to decide something, with no harmless answer when it is absent?

   One yes puts the module in `erp/modules/`. Two times no puts it in `extensions/`.
2. **An extension is not a lesser module.** Extensions of tumaata are released, migrated, tested, and supported with it, as
   ADR-0172 says of the Indonesian localization. The place says who may depend on whom, not who wrote the module or
   how good it is.
3. **What is separated is the module and its rules, not the data store.** An extension uses the same database and keeps the
   identifier of a core record. It copies no customer, product, or employee, so there is nothing to synchronize.
4. **When the core has to ask, it releases a place to answer, with a harmless default.** Inventory asks which units wait
   for an inspection, Quality answers, and without Quality the answer is none (`InspectionClaims`, ADR-0197). A question
   without a harmless default is a yes to the second question.
5. **The modules in `erp/modules/` stay.** Insights, Onboarding, Documents, and Communication would get two times no. They
   read or serve most of the core modules, and moving them would gain nothing. The questions are for a module that is
   about to be added.

## The questions, answered

| Module | Core flows wrong or stopped without it? | Read by the core, with no harmless default? | Place |
| --- | --- | --- | --- |
| Helpdesk | No. No sale, purchase, or entry waits for a ticket | No. It gives its situations to Situations (ADR-0202) | Extension |
| Quality | No. Goods arrive available. The condition of stock belongs to Inventory | No. Inventory asks, and the default is none | Extension |
| Governance | No. A decision of the board changes no fact of another module | No | Extension |
| Indonesian localization | No for a company elsewhere. An Indonesian company needs it, so it is released with tumaata | No. It contributes charts, schemes, and rates | Extension |
| Human resources (not built) | No. Payroll reaches the books as an entry | No, as long as the core keeps the facts it needs: the employee as a party role, teams, and the manager on the membership (ADR-0174) | Extension |

If an approval ever has to wait for a leave balance, the last row is asked again.

## Seven considerations

What the others do, read on 2026-12-31. A cell marked "own knowledge" was not confirmed in their documentation.

| Consideration | Odoo | SAP | Dynamics 365 | tumaata |
| --- | --- | --- | --- | --- |
| 1. Place of the helpdesk | An app in the same database, [part of the Enterprise edition](https://www.odoo.com/forum/help-1/helpdesk-module-on-community-version-156593) (a forum answer) | [Service Cloud, a separate system](https://learning.sap.com/learning-journeys/implementing-and-using-sap-service-cloud-version-2/integrating-sap-customer-service-service-operations-and-field-service_e5f97ac5-bf5c-4297-85eb-ebc505a0fc3e) | Customer Service on Dataverse, a separate app (own knowledge) | An extension in the same database |
| 2. The ERP runs without it | Yes (own knowledge) | Yes | Yes (own knowledge) | The flows do. The code still names it (gap 1) |
| 3. Customer data | One record (own knowledge) | Replicated both ways | [Two places, kept in step by dual-write](https://learn.microsoft.com/en-us/dynamics365/fin-ops-core/dev-itpro/data-entities/dual-write/dual-write-overview) | One record. A ticket keeps its identifier |
| 4. From a ticket to a document | [Return, credit note, repair](https://www.odoo.com/documentation/18.0/applications/services/helpdesk/advanced/after_sales.html) | Opens the service order screen of S/4HANA | [A return from a work order](https://learn.microsoft.com/en-us/dynamics365/field-service/process-return), in Field Service | A customer return (ADR-0286) |
| 5. Working time in a contract | [Lowers the hours left on the sales order](https://www.odoo.com/documentation/17.0/applications/services/helpdesk/advanced/track_and_bill.html) | Not found in a page that could be read | [Goes down when the case is resolved](https://learn.microsoft.com/en-us/troubleshoot/dynamics-365/customer-service/entitlements/decrementing-entitlement-terms) | Computed from the time recorded (ADR-0232). A person charges the excess |
| 6. How an extension reaches the core | [Changes a model of another module in place](https://odoo-master.readthedocs.io/en/latest/reference/orm.html) | [Four levels](https://news.sap.com/2025/08/extend-sap-s4hana-cloud-right-way-clean-clear/), and the cleanest uses public interfaces only | [Microsoft's code cannot be overlaid](https://learn.microsoft.com/en-sg/dynamics365/fin-ops-core/dev-itpro/extensibility/app-sealing-faq) | Public entry points only, checked in continuous integration |
| 7. Place of human resources | An app in the same database (own knowledge) | [A separate system that replicates employees](https://learning.sap.com/courses/sap-successfactors-employee-central-integration-with-sap-hcm-for-sap-s-4hana/setting-up-sap-successfactors-for-replication) | Was on its own infrastructure, then [merged into that of the ERP](https://learn.microsoft.com/en-us/dynamics365/human-resources/hr-infrastructure-merge) | An extension, not built |

Rows 3 and 7 are why the data store is not separated. Two of the three carry a synchronization between helpdesk and ERP, and
Microsoft took the separate infrastructure of human resources back. Row 6 is why the boundary is strict: changing the core in place
is quick to write and is what breaks on an upgrade.

## Gaps

1. **An extension still needs lines in the core.** This holds for every one of the four:
   - its capabilities and their owner are listed in `framework/modules/authorization/src/capabilities.ts`, and its roles in
     `role-templates.ts`;
   - its types of situation are listed in `erp/modules/situations`, on purpose (ADR-0202 decision 2);
   - its services are composed by hand in `erp/runtime/layers.ts`.

   So Helpdesk proved the import boundary and the migration chain, not that a partner can add a module without changing
   tumaata. It is closed when there is a partner with a module to add. Until then a mechanism would be a guess (ADR-0091
   decision 4).
2. **A ticket opened no document.** Closed by ADR-0286. Somebody who reported a broken item got a ticket, and a colleague
   started the return elsewhere. An extension may call the public entry point of the module that owns returns, so this needs no change of
   place. It must keep ADR-0132 decision 5: a ticket never stands for a document.

## Alternatives Considered

- **Add the reason to ADR-0132 only.** Human resources and the module after it would raise the same question again.
- **Place by who wrote it,** as ADR-0091 words it. Then the four present extensions would be core, and the core would be
  free to depend on them.
- **Place by whether every customer uses it.** It changes with each customer, and says nothing about dependencies.
- **Helpdesk in `erp/modules/`.** Sales or Billing could then import it, and a company without a service desk would carry it.
- **A separate system,** as at SAP. It needs a copy of customers and products and a way to keep them equal.

## Consequences

- The next module has a place before its first table.
- A core module that wants a fact of an extension has to release a place for the answer, which is more work than an import.
- The questions need judgment: "wrong" and "harmless" are answered by a person in the decision of the module.

## Validation

- `pnpm run boundary:lint` refuses an import of `extensions/` from `erp/modules/` or `framework/`.
- The decision that adds a module answers the two questions.
