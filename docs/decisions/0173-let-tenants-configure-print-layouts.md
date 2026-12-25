# ADR-0173: Let Tenants Configure Print Layouts

- Status: Accepted
- Date: 2026-12-11
- Implementation: Partial
- Implemented in: `e4ddf3c9` (2026-12-11)
- Amends: None
- Compatible with: ADR-0036, ADR-0109, ADR-0122, ADR-0144
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0175 (decision 3: the closed settings; decision 4: what an issued document records), ADR-0235
  (decision 3: a layout may name a form template)
- Changes: `docs/architecture/document-rendering.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Rendering architecture: [`../architecture/document-rendering.md`](../architecture/document-rendering.md)
> - Custom fields: [`./0109-release-custom-fields-as-an-extension-point.md`](./0109-release-custom-fields-as-an-extension-point.md)
> - Staged invoice rendering: [`./0122-stage-invoice-rendering-before-activation.md`](./0122-stage-invoice-rendering-before-activation.md)
> - Proposal, priority 1: [`../proposals/extension-gaps.md`](../proposals/extension-gaps.md)

## Context

A tenant's first request after go-live is usually its own logo, address block, and footer on the
invoice and purchase order. Today the web application prints a fixed browser sheet
(`apps/web/src/features/billing/printable-document.tsx`). The PDF renderer is evaluated but not
active: [`document-rendering.md`](../architecture/document-rendering.md) § 15 and ADR-0122 do not
authorize a template persistence model before the rendering gates pass, and § 2 leaves the owner of
"template selection and immutable template versions" to be decided before anything is persisted.

Two facts shape the decision:

- **An issued document must reprint the same.** § 7 makes issued artifacts immutable. If a layout
  were applied live, changing the logo would change every invoice already sent.
- **This is not the PDF renderer.** A layout is a small set of tenant settings that the browser sheet
  can apply today and the renderer can apply later. It does not need the render job, worker, or
  artifact store that the gates cover.

## Decision

1. **An owner releases a print-layout point per document type**, as ADR-0109 does for custom fields.
   The module declares in its manifest that, for example, `billing.invoice` or
   `procurement.purchase_order` accepts a layout. A document type without the declaration has none.
   The first two are the customer invoice and the purchase order.

2. **The framework documents capability stores layouts; the owner decides where they apply.** This
   decides the § 2 row: a layout is configuration held by `framework/documents`, keyed by tenant,
   legal entity, and document type, never a table in the owner's schema and never a generic document
   authority. The owner exposes the layout of its documents and gates changing it with a capability
   of its own, for example `billing.print_layout.configure`; deny by default.

3. **A layout has closed settings only:**
   - logo, as a tenant-scoped, size-limited, hashed asset (§ 6);
   - header and footer text, and the legal entity's address block;
   - which optional fields appear, chosen from the list the owner releases, including its custom
     fields (ADR-0109);
   - which line columns appear, and in what order, from the owner's list;
   - paper size (A4 or Letter);
   - the document language, per party or per layout (ADR-0144 decision 5).

   There is no HTML, no CSS, no script, no formula, and no free binding to fields the owner did not
   release. Each setting validates on save through an Effect Schema.

4. **A layout is versioned, and an issued document keeps its version.** Saving creates a new
   immutable version; one version per tenant, legal entity, and document type is active. When the
   owner issues a document, it records the active layout version with its issuance facts, and every
   later print of that document uses the recorded version. A document that is not issued, such as a
   draft purchase order, prints with the active version.

5. **The browser sheet applies layouts first; the renderer later applies the same versions.** This
   permits layout persistence in `framework/documents` before the rendering gates pass, and nothing
   else: no render job, artifact, or production PDF route. When the renderer is activated, it takes
   the recorded layout version as part of its input and fingerprint.

6. **Regulated output is not a layout.** A document whose content is fixed by a regulation, such as
   a tax authority's export, follows its localization and accepts no layout.

## Alternatives Considered

- **Each owner stores its own layouts:** rejected; every owner would re-implement versions, assets,
  and the settings screen, and the renderer would read layouts from many places.
- **Apply the layout live, without a recorded version:** simpler, but an invoice reprinted after a
  logo change would differ from the one the customer received.
- **Limit the first release to documents that are never issued:** avoids recording a version, but
  leaves out the invoice, which is the document tenants ask about first.
- **HTML or CSS templates edited by the tenant:** rejected; templates are hostile input (§ 9), and
  they would tie customer layouts to one renderer (§ 1).
- **Wait for the PDF renderer:** keeps the gates simple, but leaves the most visible request
  unanswered until every gate passes.

## Consequences

### Positive

- Tenants change their logo, footer, and visible fields without a release or a consultant.
- The renderer inherits versioned layouts instead of a second configuration model.

### Negative

- Billing and Procurement each record a layout version at issue, which changes their issuance facts.
- `framework/documents` gains its first persisted state before the renderer is active.

### Risks

- Tenants expect a full designer. Mitigation: the closed settings are the contract; a new setting
  needs a change to this decision.
- A large logo slows the browser sheet. Mitigation: the asset size limit and normalization in § 6.

## Validation

- A test prints an issued invoice, changes the layout, and prints it again with the same result.
- A layout naming a field its owner did not release is refused on save.
- A user without the owner's configure capability cannot change a layout.

## Implementation status

Compared with the code on 2026-12-25.

- [x] Layouts of the customer invoice: header and footer, fields, columns, paper size, and versions
- [ ] The logo, the address block, and the document language as settings (decision 3)
- [ ] The purchase order as the second document with layouts (decision 1)
