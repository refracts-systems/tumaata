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
