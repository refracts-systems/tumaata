# ADR-0175: Choose Among Print Layouts by Closed Rules

- Status: Accepted
- Date: 2026-12-11
- Implementation: Partial
- Implemented in: `90489e0b` (2026-12-23), `f6ef3a72` (2026-12-24)
- Amends: ADR-0173 (decision 3: the closed settings; decision 4: what an issued document records)
- Compatible with: ADR-0109, ADR-0122, ADR-0144, ADR-0155, ADR-0172
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0235 (decision 9: the form designer), ADR-0237 (decision 4: where the settings of a
  designed document live), ADR-0271 (decision 4: the accent color belongs to the company)
- Changes: `docs/architecture/document-rendering.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Print layouts: [`./0173-let-tenants-configure-print-layouts.md`](./0173-let-tenants-configure-print-layouts.md)
> - Rendering architecture: [`../architecture/document-rendering.md`](../architecture/document-rendering.md)
> - Invoice print rule: [`BIL-PRINT-1`](../../erp/modules/billing/RULES.md#bil-print-1-a-customer-invoice-prints-with-the-layout-it-was-issued-with)
> - Invoice delivery: [`./0155-stage-invoice-delivery-with-restore-reconciliation.md`](./0155-stage-invoice-delivery-with-restore-reconciliation.md)
> - Proposal: [`../proposals/extension-gaps.md`](../proposals/extension-gaps.md)

## Context

ADR-0173 gives a tenant one active print layout per legal entity and document type, with a short
list of closed settings: header and footer text, the owner's optional fields and line columns,
paper size, and later the logo, address block, and document language. The E11c mockup ("Settings ·
print template") tested that list against tenants whose documents are not the usual invoice:

- A government customer expects the amount in words, three copies labelled for the treasurer and
  the archive, and a footer with three signatures.
- An exporter prints in English or in two languages, with two decimals and the currency code.
- A proforma invoice has its own title and a terms page, and is chosen by hand.
- A shop prints on an 80 mm or 58 mm receipt roll; a contractor prints on continuous form.
- A long project invoice groups its lines by installment and carries a subtotal from page to page.
- A customer that pays from its inbox wants the invoice by email, not on paper.

With one layout, these tenants would edit the active layout before each print. Every edit creates a
version, so later documents silently print with whatever the last person chose.

The mockup also showed that closed settings can still produce a page that cannot print: five
columns with two decimals on A5 leave the description too narrow to read, and a three-column footer
with signatures can be taller than an empty page. [`document-rendering.md`](../architecture/document-rendering.md)
§ 10 already requires the renderer to reject content that exceeds the page. Rejecting it only when a
document is printed is too late, because the tenant saved the layout days earlier.

## Decision

1. **A document type has several named layouts, one of them the default.** A tenant keeps at most
   eight layouts per legal entity and document type. Each is versioned on its own as ADR-0173
   decision 4 describes, and exactly one is the default.

2. **Every layout other than the default has one selection rule from a closed list.** The kinds are
   a specific customer, a customer group, a document currency, a party language, or "chosen when
   printing". The owner releases which kinds apply to its document type. Two layouts never share a
   rule, and a save that would make them share one is refused. Rules resolve in a fixed order:
   customer, customer group, currency, party language, then the default. A rule has no
   combinations, comparisons, or formulas (ADR-0109 decision 3).

   A rule kind is released only when the owner records the fact it reads. A specific customer, a
   document currency, and "chosen when printing" can be released now. Party records no customer
   group or language yet, so those two kinds wait until an owner records them.

   When Process Studio releases its pure decision tables
   ([`process-studio.md`](../architecture/process-studio.md)), the choice of layout and channel
   may move into one. The table takes typed facts (customer group, currency, party language, amount,
   status) and returns a layout and a channel. It reads no other data, it has one hit policy, and
   it is checked for gaps and overlaps and simulated against sample documents before it is
   published. That move needs a change to this decision. No second rule engine is built for
   printing.

3. **An issued document records the resolved layout and its version.** This extends ADR-0173
   decision 4. When the owner issues a document, it resolves the rule and records the layout and
   its active version with the issuance facts. Every later print uses that record, even after the
   rule or the layout changes.

   A layout chosen when printing applies to that print only. For an issued document, the print uses
   the version of the chosen layout that was active when the document was issued, so a reprint
   stays the same. A document that is not issued resolves and prints with active versions.

4. **The closed settings grow, and they stay closed.** ADR-0173 decision 3 gains the following
   settings. Each is a choice from a list, a bounded number, or plain text of bounded length:

   - **Paper:**
     - A4, Letter, A5, continuous form (9.5 × 11 in), and 80 mm and 58 mm receipt rolls; a roll
       prints a single stacked column without signatures.
     - Top and bottom margins within a range.
     - Row density in three steps.
   - **Language and formats:**
     - The document in Indonesian, English, both, or the party's language.
     - Column labels renamed per language.
     - Zero or two decimals.
     - The currency as a symbol or an ISO code.
     - One of three date formats.
     - The amount in words in the document's language.
   - **Lines:**
     - Grouping by a key the owner releases (for the invoice: installment, purchase order, product
       category), with a subtotal per group.
     - A subtotal carried from page to page.
     - A per-line note from a field the owner releases.
     - Hiding lines whose amount is zero.
   - **Footer and notes:**
     - A footer of one to three columns, each text, blank, or a signature with a name and role.
     - A note above the footer.
     - Up to three conditional notes.
     - A terms page of up to 3,000 characters.
   - **Copies and marks:**
     - One to four copies, each with a label.
     - A status stamp.
     - A QR code.
   - **Brand:**
     - A style from three: clean, a coloured title band, or ruled lines.
     - Logo size and alignment.
     - An accent colour.
     - A font from three families.

   The editor offers a few named presets that set the style, font, accent, density, and logo
   together. A preset is a starting point: choosing one sets the settings, and nothing records it.

   There is still no HTML, CSS, script, formula, or free binding, and no free positioning.

5. **Conditions, stamps, and QR codes come from the owner's facts, never from typed text.**
   - **Conditional notes.** A conditional note names one condition the owner releases. For the
     invoice these are: a government customer, overdue, a currency other than the legal entity's, an
     amount above a threshold the tenant sets, and draft.
   - **Status stamp.** The stamp is derived from the document's status: draft, paid, or void. A
     tenant cannot type a stamp, so an unpaid invoice can never print "paid".
   - **Payment QR code.** The QR code's content comes from the owner or its payment integration; the
     layout only chooses whether to print one. The owner suppresses a payment code when the
     document cannot be paid that way, for example when it is a draft, paid, void, or in a currency
     the scheme does not accept.
   - **Verification QR code.** A verification code needs a public verification endpoint, which this
     decision does not create. That setting stays unreleased until an ADR creates the endpoint.

6. **A layout names its output channels; the channel never changes the content.**
   - **Channels.** A layout chooses its default channel from a closed list: print, email the PDF to
     the party's billing contact, or both. When the owner records a party's preferred channel, it
     wins over the layout's default. No owner records one yet; until one does, the layout's channel
     applies.
   - **Same document everywhere.** Every channel uses the same layout version and the same content.
     A channel decides only where the document goes.
   - **What is active now.** Print runs on the browser sheet today. PDF and email wait for the
     renderer to pass the ADR-0122 gates and for invoice delivery under ADR-0155. Email sends
     through that delivery path, with its idempotency and evidence, never straight from the editor.
   - **Not a channel.** A regulated export, such as an e-invoice to a tax authority, is not a channel
     of a layout (ADR-0173 decision 6).

7. **A layout must fit its paper before it can be saved.** On save, the layout is validated against
   its paper and the owner's declared widest values: the largest amount, quantity, and code it
   accepts. The rules:
   - Every column is at least as wide as its widest value and the longest word of its header in
     either language.
   - The description keeps a minimum width.
   - Numbers never break across lines. Text wraps between words, with cells aligned to the top.
     Two-language headers stack the second language under the first.
   - A layout is refused if its columns do not fit across the paper, or if its fixed blocks
     (header, totals, notes, and footer) do not fit an empty page. The refusal names the reason and
     a way out, such as hiding a column or using zero decimals.

   The editor shows such a page as impossible and disables saving. The renderer keeps its own
   overflow rejection (§ 10); the save check does not replace it.

8. **Settings are released in slices.** Accepting this decision releases no setting by itself. A
   setting group is released for a document type only when the browser sheet applies it and a test
   covers it, in the order the owner chooses. Each new kind of setting, rule, or condition needs a
   change to this decision.

9. **tumaata plans its own form designer for specialists, and it edits the document AST.** The
   maintainer intends to provide a designer in the style of Adobe LiveCycle Designer as a
   first-party tool, not one that waits for a partner to ask. It is not part of this decision. It
   may ship as a desktop app or as a web app that draws its canvas with WebGPU; its own ADR chooses.
   Either way it is bound by these limits:
   - **Its layout is the renderer's layout.** The designer runs the same layout engine as the
     renderer, for example compiled to WebAssembly, for line breaks, page breaks, and repeated
     headers. The GPU or the desktop toolkit only paints the result. A designer with its own layout
     would show pages the renderer does not print.
   - **Its format is the AST.** It edits the document AST in
     [`document-rendering.md`](../architecture/document-rendering.md) § 4: nodes such as Text,
     Table, Repeat, Condition, QRCode, and Signature, with their pagination rules. It never edits
     HTML or CSS.
   - **It binds only released fields.** It reads only the fields an owner releases, as layouts do.
   - **Its output is a template package.** A package holds three parts:
     - the layout, as an AST;
     - the schema of the released fields it binds, with their types and the owner's release
       version;
     - sample documents that cover the cases it claims to handle.

     The designer binds fields to that schema, never to tables or queries. A specialist can export
     a package, edit it offline, and import it into another tenant or environment.

   - **An import checks the package again.** The schema must still match what the owner releases,
     every sample must fit its paper, and the package is reviewed before tenants can select it.
     A package is versioned and rendered in the isolated renderer.
   - **Its layout flows.** Sections grow with their content and break across pages, as LiveCycle's
     flowed subforms do. Fixed positions are kept for parts with a fixed size, such as a stamp
     box on a preprinted form.
   - **Its users are specialists.** Partners, tumaata's own team, or the tenant's specialists use it,
     not every user, and a capability of its own gates it.
   - **Tenants pick its packages like layouts.** A package reaches tenants as one more layout to
     select under decision 2.

   Its ADR chooses desktop or web and the canvas technology. The designer ships after the renderer
   passes the ADR-0122 gates, because before that there is no layout engine for it to run.

## Alternatives Considered

- **One layout, edited before each print:** rejected. Every edit becomes the active version for
  everyone, and later documents print with the last person's choice.
- **Rule expressions such as "group = government and amount > 100 million":** rejected. That is a
  formula language, which ADR-0109 decision 3 rules out. One rule per layout, in a fixed order,
  covers the cases in the mockup.
- **Free stamp and QR text:** simpler, but a tenant could print "paid" on an unpaid invoice or a
  payment code that pays nobody.
- **Let content overflow and rely on the renderer:** the tenant would learn of the problem only when
  a customer's document fails to print.
- **A free template designer for every user:** rejected by ADR-0173. Decision 9 plans a
  first-party designer for specialists that edits the AST and runs the renderer's layout engine.
- **A rule engine for printing alone, as SAP BRF+ is used for output:** rejected. It would be a
  second rule engine beside Process Studio's decision tables, which decision 2 adopts later.
- **Channel rules separate from layouts, as SAP output determination does:** more flexible, but a
  second rule set beside decision 2. A channel on the layout, overridden by the party's preference,
  covers print and email.

## Consequences

### Positive

- Tenants with government, export, proforma, receipt, or long project documents get their layout
  without code or a consultant, and no longer edit the default before each print.
- The default layout alone still covers the usual invoice, so a tenant that needs nothing more sees
  nothing new.
- A saved layout prints every document its owner accepts.

### Negative

- The settings schema and its validation grow several times larger than ADR-0173's.
- Issuing a document gains a resolution step, and the owner records a layout as well as a version.
- The save check needs text metrics that the editor and the renderer share, and a test matrix
  across papers, languages, decimals, and fonts.

### Risks

- **Tenants cannot tell which layout a document will use.** Mitigation: the editor previews a
  document as a chosen customer, group, currency, language, or status, and names the layout and the
  rule that selected it.
- **The save check's estimate differs from the renderer.** Mitigation: the check is conservative,
  and the renderer still rejects overflow at render.
- **The settings list keeps growing.** Mitigation: decision 8 requires a change to this decision for
  every new kind.

## Validation

- An invoice for a government customer resolves to the government layout, records it at issue, and
  reprints the same after the layout and its rule change.
- A second layout with an existing rule is refused on save.
- A layout chosen when printing an issued invoice prints the version that was active at issue.
- A paid invoice prints the paid stamp and no payment QR code; a draft prints the draft stamp.
- A layout whose columns do not fit its paper, or whose footer cannot fit an empty page, is refused
  on save with its reason.
- An invoice whose customer prefers email goes out by email with the same layout version as its
  printed copy, once email delivery is active.
- The amount in words matches the total in Indonesian and English for zero, the teens, thousands,
  and billions.

## Implementation status

Partially implemented as of 2026-12-24. The current rule is
[`BIL-PRINT-1`](../../erp/modules/billing/RULES.md#bil-print-1-a-customer-invoice-prints-with-the-layout-it-was-issued-with).

- [x] Up to eight named layouts per legal entity and document type, one default (decision 1)
- [x] Selection by a specific customer and "chosen when printing". Several layouts may be chosen when
      printing, as in the E11c mockup, because the person picks one by name (decision 2)
- [ ] Selection by currency: an invoice is always in its legal entity's currency (decision 2)
- [x] Selection by customer group and party language, which Sales and Party record
      ([ADR-0186](./0186-keep-customer-groups-in-sales-and-document-preferences-in-party.md),
      decision 2)
- [x] The issued invoice records the resolved version; a layout chosen when printing uses the
      version active at issue, and one made after the issue is refused (decision 3)
- [ ] The further settings, conditions, stamps, QR codes, channels, and the fit check: each waits
      until the browser sheet applies it (decisions 4 to 8)
- [ ] The form designer: [ADR-0235](./0235-design-documents-with-one-wasm-layout-engine.md) decides it (decision 9)
