# ADR-0176: Let Custom Fields Reference Released Documents

- Status: Accepted
- Date: 2026-12-11
- Implementation: Partial
- Implemented in: `1369ecf7` (2026-12-23), `a1c56290` (2026-12-24)
- Amends: ADR-0109 (decision 3: the closed kinds; consequences: values are not filtered)
- Compatible with: ADR-0015, ADR-0091, ADR-0094, ADR-0173, ADR-0175
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0288 (decision 12: numbers, dates, "is not", and "is empty")
- Changes: `docs/architecture/plugin-architecture.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Custom fields: [`./0109-release-custom-fields-as-an-extension-point.md`](./0109-release-custom-fields-as-an-extension-point.md)
> - Print layouts: [`./0175-choose-among-print-layouts-by-closed-rules.md`](./0175-choose-among-print-layouts-by-closed-rules.md)
> - Extension points: [`../architecture/plugin-architecture.md`](../architecture/plugin-architecture.md)
> - Scopes: [`../architecture/authorization.md`](../architecture/authorization.md)
> - Proposal: [`../proposals/extension-gaps.md`](../proposals/extension-gaps.md)

## Context

ADR-0109 lets a tenant add fields of five closed kinds to a document whose owner released them:
text, number, date, boolean, and a choice from a list. Tenants ask for two things those kinds do not
give:

- **A field that points at another business document.** A sales customer's account manager, its
  default warehouse, or the product a customer usually reorders. As text, the value cannot be
  checked, does not follow a rename, and cannot be printed with the current name.
- **A choice list that a module owns.** A tenant should be able to pick from a module's own codes,
  such as delivery statuses, without copying them into a list it then has to maintain.

The choice kind also lacks two things a long-lived list needs. Its stored value is the label, so
renaming an option changes old values. And an option cannot be withdrawn without making old values
invalid.

SAP's key-user Custom Fields app covers these needs with three kinds: a code list, a code list
based on a CDS view, and an association to a business object. Publishing a field there adds columns
to the owner's table and locks the document's transactions while it runs, and a CDS-based list needs
a developer to write and release a view. tumaata does not change owner tables (ADR-0015, ADR-0091)
and does not run tenant queries, so it needs the same reach with a different shape.

## Decision

1. **An owner can release a document type as referenceable.** A module declares a `reference`
   extension point in its manifest, next to `custom-fields` and `print-layout`. Declaring it is a
   released, versioned contract. A document type that is not declared cannot be referenced. With
   the declaration the owner provides a reference target with three operations:
   - **resolve:** given ids in one tenant, return each id's label and whether it is active;
   - **search:** given text, return candidates for a picker, each with id, label, and active;
   - **read capability:** the capability a caller needs to see a label.

   The framework keeps a registry of targets, built from manifests at the composition root, as it
   does for custom-field points. A referencing module never imports the target's module. The
   framework calls the target through the registry.

2. **A sixth kind, `reference`, names one target.** A definition of kind `reference` names one
   referenceable document type, for example `party.party`. The value is the target document's id.
   Kinds stay closed at six: text, number, date, boolean, choice, and reference. There are still no
   formulas, no scripts, and no logic between fields.

3. **A write is checked against the target.** Setting a reference value calls resolve. An unknown
   id, or one whose target is inactive, fails with the existing `CustomFieldValueInvalid`, and its
   message says what the value must be: the id of an active document of that type. A value already
   stored stays valid when its target later becomes inactive. It cannot be chosen again for a new
   value.

4. **A read shows labels only to those who may see them.** Reading values resolves labels in one
   call per target type. A caller who lacks the target's read capability sees that a value is set,
   but not its label. Search results are candidates for a picker, never evidence of authorization.

5. **A choice option has a code, a label, and a retired flag.** The stored value is the code, so a
   renamed label changes no stored value. Retiring an option keeps old values valid and stops new
   writes from choosing it. Options are never deleted, which keeps ADR-0109's rule that values are
   never orphaned. Existing choices migrate with code and label both equal to today's label.

6. **A module's own code list is a reference target, not a new kind.** A module that wants tenants to
   pick from its codes releases that list as a referenceable document type, with resolve, search,
   and read. There is no tenant-defined value source and no view or query written for a field. This
   covers what SAP does with a CDS-based code list.

7. **One description serves people and agents.** For each released document type, the owner's
   existing `/<module>/custom-fields` endpoint describes every field with its kind, its options with
   codes, and its target. The description can be read as a JSON Schema. A failed write names the
   field and what its value must be. The web app and agents use the same endpoints. Setting values
   merges, so repeating a request gives the same result.

8. **An issued document freezes the labels it shows.** When an owner renders an issued document that
   shows a reference value or a choice, the label at issue goes into the render snapshot. A later
   rename of the target or the option does not change a reprint. This applies to fields from other
   documents that a print layout shows (ADR-0175).

9. **The first targets are Party and Product.** Party releases `party.party`, and Product releases
   `product.product`. A product is active when its `active` flag is set. A party has no flag of its
   own: it is active for a referencing document when it has an active relationship in that
   document's legal entity, and for a document without a legal entity when any of its
   relationships is active. Other owners add targets when a tenant needs them, as they do for
   custom-field points.

10. **Candidates follow the referencing document's scope, never another field.** A target declares
    which scope keys it understands, from four of the scopes in
    [`authorization.md`](../architecture/authorization.md): tenant, legal entity, branch, and
    warehouse. When a referencing document carries one of those keys, the
    framework passes it to search and resolve, and both return only documents in that scope. A
    write outside the scope fails like an unknown id. A definition cannot make one field's
    candidates depend on another custom field's value: that is logic between fields, which ADR-0109
    rules out. A document whose own scope is a legal entity already narrows a branch reference to
    that legal entity's branches.

11. **A reference field may hold several documents.** A `reference` definition may set `many`. Its
    value is an ordered list of at most 20 distinct ids of the same target. Each id is checked as in
    decision 3, and a write replaces the whole list. A choice field stays single.

12. **Owner lists filter by choice, reference, and boolean fields, by exact value only.** An owner
    may let its list query filter documents by one or more of these fields: a choice by code, a
    reference by id, and a boolean by true or false. The framework keeps an index on tenant,
    document type, field key, and value for these three kinds. A filter is an equality, never a
    range, a pattern, or full text. Text, number, and date fields are not filterable, and no custom
    field enters search projections
    ([`search-architecture.md`](../architecture/search-architecture.md)). The owner decides whether
    its list offers these filters, and its read capability applies as for the list itself.

    The values stay in the custom-fields schema, which an owner never joins. The custom-fields
    service answers a filter with the ids of matching documents in the caller's tenant, at most
    1,000 per call, and says when there are more. The owner applies those ids to its own query.
    When the answer is cut off, the owner tells the caller to narrow the list instead of paging
    through a partial result.

## Alternatives Considered

- **Store a reference as text:** rejected. The value cannot be checked, does not follow a rename, and
  prints a stale name.
- **A foreign key from the value table into the target's table:** rejected. It crosses module
  ownership (ADR-0015), and the framework would depend on every target's schema.
- **A value source written as a view or query per field, as SAP's CDS-based code lists are:**
  rejected. It is a tenant or developer query, which tumaata does not run, and it bypasses the
  owner's authorization. Decision 6 gives the same result through the owner.
- **A separate kind for a module's code list:** rejected. It would be the same contract as a
  reference under another name.
- **A candidate filter bound to another field, as in dependent dropdowns:** rejected. It is logic
  between fields. Decision 10 narrows by the document's own scope instead.
- **Range, pattern, or full-text filters on custom values:** rejected for now. They need per-kind
  indexes and search projections; decision 12 covers the lookups tenants ask for.
- **Store the label in a choice value, as today:** rejected for new options. A renamed option would
  change every old value.

## Consequences

### Positive

- Tenants link documents to each other with checked values, without a table change or a publish step.
- The kinds stay closed. Reference targets and custom-field points are separate: any released
  document type can take fields, and any referenceable type can be their target.
- A print layout can show the current name of a related document, frozen at issue.
- Agents read one description per document type and get errors that say how to fix the value.
- A list can be narrowed to, for example, customers of one account manager or products with one code.

### Negative

- Reading values costs one resolve call per target type, in addition to ADR-0109's query by document
  id.
- Each target owner implements and tests resolve and search, including the scope keys it declares.
- The index in decision 12 grows with every filterable value; text, number, and date values stay
  unindexed.
- A value whose target is later deleted keeps its id with no label. Owners should deactivate rather
  than delete referenceable documents.

## Validation

- Defining a `reference` field whose target is not declared referenceable is refused with a tagged
  error that names the target type.
- Setting a reference to an unknown or inactive id fails with `CustomFieldValueInvalid` and names the
  target type.
- A stored reference stays readable after its target is deactivated, and a new write of that id
  fails.
- A caller without the target's read capability sees the value as set, with no label.
- Retiring a choice option keeps old values valid and rejects new writes of that code.
- Renaming an option or a target leaves a reprint of an issued document unchanged.
- A reference outside the referencing document's legal entity or branch fails like an unknown id.
- A party with no active relationship in the document's legal entity cannot be set as a new
  reference value.
- A filter that matches more than 1,000 documents tells the caller to narrow the list.
- A `many` reference rejects a 21st id, a repeated id, and an id of another target type.
- An owner list filtered by a choice code, a reference id, or a boolean returns only matching
  documents in the caller's scope; a filter on a text, number, or date field is refused.
- No module imports a target module to resolve a reference: `boundary:lint` passes.

## Implementation status

Partially implemented as of 2026-12-23. The current contract is in
[`plugin-architecture.md`](../architecture/plugin-architecture.md).

- [x] The `reference` extension point and kind, checked on write, for one or up to 20 documents
      (decisions 1, 2, 3, and 11)
- [x] Labels only with the target's read capability, and a candidate search (decision 4)
- [x] Choice options with a code, a label, and a retired flag (decision 5)
- [ ] A module's own code list as a target: no module releases one yet (decision 6)
- [x] One description of the fields for people and agents (decision 7)
- [x] That description as a JSON Schema document, `GET …/custom-fields/schema` (decision 7)
- [ ] Frozen labels on an issued document: no print layout shows a custom field yet (decision 8)
- [x] `party.party` and `product.product` as targets (decision 9)
- [x] Candidates in the scope of the referencing document. Legal entity is the only scope key a
      target uses (decision 10)
- [x] Customer and product lists filter by exact choice, reference, and boolean values
      (decision 12)
