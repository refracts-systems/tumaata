import * as Schema from "effect/Schema"

import { editRefusals, formLevels } from "../../../foundation/document-template/mod.ts"

const Uuid = Schema.String.check(Schema.isUUID())

/** No module released fields for templates of this document type. */
export class DocumentTemplateTypeNotReleased extends Schema.TaggedError<DocumentTemplateTypeNotReleased>()(
  "DocumentTemplateTypeNotReleased",
  { tenantId: Uuid, documentType: Schema.String },
) {}

/** The template or version does not exist for this tenant and document type. */
export class DocumentTemplateNotFound extends Schema.TaggedError<DocumentTemplateNotFound>()(
  "DocumentTemplateNotFound",
  { tenantId: Uuid, templateId: Uuid },
) {}

/** Another template of this document type has the name. */
export class DocumentTemplateNameTaken extends Schema.TaggedError<DocumentTemplateNameTaken>()(
  "DocumentTemplateNameTaken",
  { tenantId: Uuid, documentType: Schema.String, name: Schema.String },
) {}

/** The draft was saved since this copy of it was read; reload it and apply the change again. */
export class DocumentTemplateRevisionConflict extends Schema.TaggedError<DocumentTemplateRevisionConflict>()(
  "DocumentTemplateRevisionConflict",
  { tenantId: Uuid, templateId: Uuid, expectedRevision: Schema.Int },
) {}

/** A simple form stays simple and an advanced one advanced; this asked for the other. */
export class DocumentTemplateLevelFixed extends Schema.TaggedError<DocumentTemplateLevelFixed>()(
  "DocumentTemplateLevelFixed",
  { tenantId: Uuid, templateId: Uuid, level: Schema.Literals(formLevels) },
) {}

/** The draft cannot print a document of its type; every reason names the part it is about. */
export class DocumentTemplateInvalid extends Schema.TaggedError<DocumentTemplateInvalid>()(
  "DocumentTemplateInvalid",
  {
    tenantId: Uuid,
    problems: Schema.Array(
      Schema.Struct({ kind: Schema.String, node: Schema.String, detail: Schema.String }),
    ),
  },
) {}

/** One edit could not be applied, so none was; `node` is the id it named. */
export class DocumentTemplateEditRefused extends Schema.TaggedError<DocumentTemplateEditRefused>()(
  "DocumentTemplateEditRefused",
  {
    tenantId: Uuid,
    templateId: Uuid,
    kind: Schema.Literals(editRefusals),
    node: Schema.String,
    detail: Schema.String,
  },
) {}

/**
 * The bytes cannot be a template image: not a PNG or JPEG, larger than 500 kB or 4000 pixels, or
 * one more than a document type may have.
 */
export class DocumentTemplateImageRefused extends Schema.TaggedError<DocumentTemplateImageRefused>()(
  "DocumentTemplateImageRefused",
  { tenantId: Uuid, reason: Schema.Literals(["format", "size", "limit_reached"]) },
) {}

/** No image of this document type has the name. */
export class DocumentTemplateImageNotFound extends Schema.TaggedError<DocumentTemplateImageNotFound>()(
  "DocumentTemplateImageNotFound",
  { tenantId: Uuid, documentType: Schema.String, name: Schema.String },
) {}
