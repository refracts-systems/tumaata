import * as Schema from "effect/Schema"

const Uuid = Schema.String.check(Schema.isUUID())

/** No module released a print layout for this document type. */
export class PrintLayoutDocumentTypeNotReleased extends Schema.TaggedError<PrintLayoutDocumentTypeNotReleased>()(
  "PrintLayoutDocumentTypeNotReleased",
  { tenantId: Uuid, documentType: Schema.String },
) {}

/** A layout names a field or column that the owner did not release, or names one twice. */
export class PrintLayoutOptionNotReleased extends Schema.TaggedError<PrintLayoutOptionNotReleased>()(
  "PrintLayoutOptionNotReleased",
  {
    tenantId: Uuid,
    documentType: Schema.String,
    option: Schema.Literals(["field", "column"]),
    name: Schema.String,
  },
) {}

/** The active version moved since the change was made; reload it and save again. */
export class PrintLayoutVersionConflict extends Schema.TaggedError<PrintLayoutVersionConflict>()(
  "PrintLayoutVersionConflict",
  {
    tenantId: Uuid,
    legalEntityId: Uuid,
    documentType: Schema.String,
    expectedVersion: Schema.Int,
  },
) {}

/** The layout does not exist for this legal entity and document type, or was removed. */
export class PrintLayoutNotFound extends Schema.TaggedError<PrintLayoutNotFound>()(
  "PrintLayoutNotFound",
  { tenantId: Uuid, layoutId: Uuid },
) {}

/**
 * A layout that cannot be created, changed, or used as asked:
 *
 * - `default_missing`: the default layout has to be saved first;
 * - `limit_reached`: the document type already has the most layouts it may have;
 * - `name_taken` or `rule_taken`: another layout has this name or this rule;
 * - `rule_not_released`: the owner does not select layouts by this kind of rule;
 * - `default_fixed`: the default keeps its rule and cannot be removed;
 * - `not_chosen_when_printing`: the layout is selected by its rule, not by hand;
 * - `form_not_published`: the form template it names is not a published one of this document type;
 * - `not_active_at_issue`: the document was issued before the layout existed.
 */
export class PrintLayoutRefused extends Schema.TaggedError<PrintLayoutRefused>()(
  "PrintLayoutRefused",
  {
    tenantId: Uuid,
    documentType: Schema.String,
    reason: Schema.Literals([
      "default_missing",
      "limit_reached",
      "name_taken",
      "rule_taken",
      "rule_not_released",
      "default_fixed",
      "not_chosen_when_printing",
      "form_not_published",
      "not_active_at_issue",
    ]),
  },
) {}
