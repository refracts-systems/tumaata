import { createHash } from "node:crypto"
import { and, asc, desc, eq, isNull } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Result from "effect/Result"
import * as Schema from "effect/Schema"

import {
  documentTemplateImages,
  documentTemplates,
  documentTemplateVersions,
} from "../../../../db/schema/document-templates.ts"
import {
  applyEdits,
  checkDraft,
  draftSchemas,
  familiesOf,
  FormDraft,
  imagesOf,
  isSimple,
  levelOf,
  readDraft,
  resolveTemplate,
  templateOfSimple,
} from "../../../foundation/document-template/mod.ts"
import { Database, isDatabaseConstraint } from "../../../foundation/mod.ts"
import type { Principal } from "../../auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  Capability,
  type CapabilityType,
  reachingCommand,
  scopedCommand,
} from "../../authorization/mod.ts"
import type { ModuleManifest } from "../../module/mod.ts"
import {
  AddTemplateImageInput,
  CheckDraftInput,
  CreateTemplateInput,
  DevelopTemplateInput,
  DocumentTemplate,
  DocumentTemplatePoints,
  DocumentTemplateService,
  DocumentTemplateSummary,
  DocumentTemplateVersion,
  EditTemplateDraftInput,
  PrintedForm,
  type PrintFormInput,
  PublishTemplateInput,
  type ReleasedTemplates,
  SaveTemplateDraftInput,
  TemplateImageInput,
  TemplateInput,
  TemplateScopeInput,
  TemplateTypesInput,
  TemplateVersionInput,
} from "./contract.ts"
import {
  DocumentTemplateEditRefused,
  DocumentTemplateImageNotFound,
  DocumentTemplateImageRefused,
  DocumentTemplateInvalid,
  DocumentTemplateLevelFixed,
  DocumentTemplateNameTaken,
  DocumentTemplateNotFound,
  DocumentTemplateRevisionConflict,
  DocumentTemplateTypeNotReleased,
} from "./errors.ts"
import { maxImageBytes, maxImageSide, readImageHeader } from "./image.ts"

/** The most images one document type keeps; none is ever deleted, because a version may name it. */
const maxImages = 100

type TemplateRow = typeof documentTemplates.$inferSelect

type VersionRow = typeof documentTemplateVersions.$inferSelect

interface Scope {
  readonly tenantId: string
  readonly documentType: string
}

interface ScopedInput extends Scope {
  readonly principal: Principal
}

const scopeOf = ({ tenantId, documentType }: Scope): Scope => ({ tenantId, documentType })

const inScope = (scope: Scope) =>
  and(
    eq(documentTemplates.tenantId, scope.tenantId),
    eq(documentTemplates.documentType, scope.documentType),
    isNull(documentTemplates.archivedAt),
  )

const publishedOf = (row: VersionRow) => ({
  id: row.id,
  version: row.version,
  publishedBy: row.publishedBy,
  publishedAt: row.publishedAt.toISOString(),
})

/** An advanced form names the simple one it started from, also after that one was archived. */
const originOf = (row: TemplateRow, name: string | null | undefined) =>
  row.originId === null || name == null
    ? null
    : { id: row.originId, name, revision: row.originRevision }

const summaryOf = (
  row: TemplateRow,
  newest: VersionRow | null | undefined,
  originName: string | null | undefined,
) => ({
  id: row.id,
  name: row.name,
  revision: row.revision,
  level: row.level,
  origin: originOf(row, originName),
  updatedBy: row.updatedBy,
  updatedAt: row.updatedAt.toISOString(),
  published: newest == null ? null : publishedOf(newest),
})

/** The template a draft prints with. */
const builtFrom = ({ contract, frame }: ReleasedTemplates, draft: FormDraft) =>
  isSimple(draft) ? templateOfSimple({ contract, frame, form: draft }) : draft

const origins = alias(documentTemplates, "origins")

/** What the header of an image refuses, or its size and kind. */
const acceptedImage = (content: Uint8Array) => {
  if (content.length > maxImageBytes) return "size"
  const header = readImageHeader(content)

  if (header === undefined) return "format"
  const { width, height } = header

  return Math.min(width, height) < 1 || Math.max(width, height) > maxImageSide ? "size" : header
}

export const makeDocumentTemplateService = Effect.gen(function* () {
  const database = yield* Database
  const points = yield* DocumentTemplatePoints

  const authorization = yield* AuthorizationService
  const scoped = scopedCommand(authorization)
  const reaching = reachingCommand(authorization)
  const released = new Map(points.all.map((point) => [point.documentType, point]))

  const pointOf = (scope: Scope) => {
    const point = released.get(scope.documentType)

    return point === undefined
      ? Effect.fail(new DocumentTemplateTypeNotReleased(scopeOf(scope)))
      : Effect.succeed(point)
  }

  /** Decodes a command and asks for the capability its document type's owner named for it. */
  const authorized = Effect.fnUntraced(function* <T extends ScopedInput>(
    schema: Schema.Decoder<T>,
    gate: "read" | "design" | "publish",
    input: Schema.Codec.Encoded<typeof schema>,
  ) {
    const named = yield* Schema.decodeUnknownEffect(schema)(input)
    const point = yield* pointOf(named)

    // A reader of one legal entity's documents prints them too, so any reach allows a read.
    if (gate === "read") yield* reaching(schema, point.read)(input)
    else yield* scoped(schema, point[gate])(input)

    return { input: named, scope: scopeOf(named), actor: named.principal.userAccountId, point }
  })

  const notFound = (scope: Scope, templateId: string) =>
    new DocumentTemplateNotFound({ tenantId: scope.tenantId, templateId })

  const nameTaken =
    (scope: Scope, name: string) =>
    <E>(error: E) =>
      isDatabaseConstraint(error, "document_templates_name_key")
        ? new DocumentTemplateNameTaken({ ...scopeOf(scope), name })
        : error

  const load = Effect.fnUntraced(function* (scope: Scope, templateId: string) {
    const [row] = yield* database.query(
      (db) =>
        db
          .select()
          .from(documentTemplates)
          .where(and(inScope(scope), eq(documentTemplates.id, templateId))),
      "document_templates.template.get",
    )

    return row ?? (yield* Effect.fail(notFound(scope, templateId)))
  })

  const versionsOf = (scope: Scope, templateId: string) =>
    database.query(
      (db) =>
        db
          .select()
          .from(documentTemplateVersions)
          .where(
            and(
              eq(documentTemplateVersions.tenantId, scope.tenantId),
              eq(documentTemplateVersions.templateId, templateId),
            ),
          )
          .orderBy(desc(documentTemplateVersions.version)),
      "document_templates.version.list",
    )

  const detail = Effect.fnUntraced(function* (scope: Scope, row: TemplateRow) {
    const versions = yield* versionsOf(scope, row.id)
    const { originId } = row

    const [origin] =
      originId === null
        ? []
        : yield* database.query(
            (db) =>
              db
                .select({ name: origins.name })
                .from(origins)
                .where(and(eq(origins.tenantId, scope.tenantId), eq(origins.id, originId))),
            "document_templates.origin.get",
          )

    return yield* Schema.decodeUnknownEffect(DocumentTemplate)({
      ...summaryOf(row, versions[0], origin?.name),
      draft: row.draft,
      versions: versions.map(publishedOf),
    })
  })

  const toVersion = (row: VersionRow, name: string) =>
    Schema.decodeUnknownEffect(DocumentTemplateVersion)({
      ...publishedOf(row),
      templateId: row.templateId,
      name,
      documentType: row.documentType,
      content: row.content,
    })

  const fields = Effect.fn("DocumentTemplateService.fields")(function* (
    input: Schema.Codec.Encoded<typeof TemplateScopeInput>,
  ) {
    const { point } = yield* authorized(TemplateScopeInput, "design", input)

    return { contract: point.contract, frame: point.frame, starters: point.starters }
  })

  const list = Effect.fn("DocumentTemplateService.list")(function* (
    input: Schema.Codec.Encoded<typeof TemplateScopeInput>,
  ) {
    const { scope } = yield* authorized(TemplateScopeInput, "read", input)

    const rows = yield* database.query(
      (db) =>
        db
          .selectDistinctOn([documentTemplates.id], {
            template: documentTemplates,
            version: documentTemplateVersions,
            originName: origins.name,
          })
          .from(documentTemplates)
          .leftJoin(
            origins,
            and(
              eq(origins.tenantId, documentTemplates.tenantId),
              eq(origins.id, documentTemplates.originId),
            ),
          )
          .leftJoin(
            documentTemplateVersions,
            and(
              eq(documentTemplateVersions.tenantId, documentTemplates.tenantId),
              eq(documentTemplateVersions.templateId, documentTemplates.id),
            ),
          )
          .where(inScope(scope))
          .orderBy(asc(documentTemplates.id), desc(documentTemplateVersions.version)),
      "document_templates.template.list",
    )

    return yield* Schema.decodeUnknownEffect(Schema.Array(DocumentTemplateSummary))(
      rows.map((row) => summaryOf(row.template, row.version, row.originName)),
    )
  })

  const get = Effect.fn("DocumentTemplateService.get")(function* (
    input: Schema.Codec.Encoded<typeof TemplateInput>,
  ) {
    const { scope, input: named } = yield* authorized(TemplateInput, "design", input)

    return yield* detail(scope, yield* load(scope, named.templateId))
  })

  const insert = Effect.fnUntraced(function* (
    scope: Scope,
    values: Omit<typeof documentTemplates.$inferInsert, "tenantId" | "documentType" | "revision">,
  ) {
    const [row] = yield* database
      .query(
        (db) =>
          db
            .insert(documentTemplates)
            .values({ ...values, ...scope, revision: 1 })
            .returning(),
        "document_templates.template.create",
      )
      .pipe(Effect.mapError(nameTaken(scope, values.name)))

    return yield* detail(scope, row!)
  })

  const create = Effect.fn("DocumentTemplateService.create")(function* (
    input: Schema.Codec.Encoded<typeof CreateTemplateInput>,
  ) {
    const { scope, actor, input: named } = yield* authorized(CreateTemplateInput, "design", input)

    return yield* insert(scope, { name: named.name, draft: named.draft, updatedBy: actor })
  })

  const revisionConflict = (scope: Scope, templateId: string, expectedRevision: number) =>
    new DocumentTemplateRevisionConflict({ tenantId: scope.tenantId, templateId, expectedRevision })

  const develop = Effect.fn("DocumentTemplateService.develop")(function* (
    input: Schema.Codec.Encoded<typeof DevelopTemplateInput>,
  ) {
    const {
      scope,
      actor,
      point,
      input: named,
    } = yield* authorized(DevelopTemplateInput, "design", input)

    const { templateId, expectedRevision, name } = named
    const row = yield* load(scope, templateId)
    const form = yield* Schema.decodeUnknownEffect(FormDraft)(row.draft)

    if (!isSimple(form)) {
      return yield* Effect.fail(
        new DocumentTemplateLevelFixed({
          tenantId: scope.tenantId,
          templateId,
          level: "advanced",
        }),
      )
    }

    if (row.revision !== expectedRevision) {
      return yield* Effect.fail(revisionConflict(scope, templateId, expectedRevision))
    }

    return yield* insert(scope, {
      name,
      draft: templateOfSimple({ contract: point.contract, frame: point.frame, form }),
      updatedBy: actor,
      originId: templateId,
      originRevision: expectedRevision,
    })
  })

  const saveDraft = Effect.fn("DocumentTemplateService.saveDraft")(function* (
    input: Schema.Codec.Encoded<typeof SaveTemplateDraftInput>,
  ) {
    const {
      scope,
      actor,
      input: named,
    } = yield* authorized(SaveTemplateDraftInput, "design", input)

    const { templateId, expectedRevision, name, draft } = named

    const [row] = yield* database
      .query(
        (db) =>
          db
            .update(documentTemplates)
            .set({
              name,
              draft,
              revision: expectedRevision + 1,
              updatedBy: actor,
              updatedAt: new Date(),
            })
            .where(
              and(
                inScope(scope),
                eq(documentTemplates.id, templateId),
                eq(documentTemplates.revision, expectedRevision),
                eq(documentTemplates.level, levelOf(draft)),
              ),
            )
            .returning(),
        "document_templates.draft.save",
      )
      .pipe(Effect.mapError(nameTaken(scope, name)))

    if (row === undefined) {
      // Fails first when there is no such template at all.
      const { level } = yield* load(scope, templateId)

      return yield* Effect.fail(
        level === levelOf(draft)
          ? revisionConflict(scope, templateId, expectedRevision)
          : new DocumentTemplateLevelFixed({ tenantId: scope.tenantId, templateId, level }),
      )
    }

    return yield* detail(scope, row)
  })

  const imageNames = (scope: Scope) =>
    database.query(
      (db) =>
        db
          .select({
            name: documentTemplateImages.name,
            label: documentTemplateImages.label,
            width: documentTemplateImages.width,
            height: documentTemplateImages.height,
          })
          .from(documentTemplateImages)
          .where(
            and(
              eq(documentTemplateImages.tenantId, scope.tenantId),
              eq(documentTemplateImages.documentType, scope.documentType),
            ),
          )
          .orderBy(desc(documentTemplateImages.createdAt)),
      "document_templates.image.list",
    )

  const problemsOf = (scope: Scope, point: ReleasedTemplates, draft: FormDraft) =>
    Effect.map(imageNames(scope), (images) =>
      checkDraft(point, draft, new Set(images.map(({ name }) => name))),
    )

  const schemas = Effect.fn("DocumentTemplateService.schemas")(function* (
    input: Schema.Codec.Encoded<typeof TemplateScopeInput>,
  ) {
    const { point } = yield* authorized(TemplateScopeInput, "design", input)

    return draftSchemas(point)
  })

  const check = Effect.fn("DocumentTemplateService.check")(function* (
    input: Schema.Codec.Encoded<typeof CheckDraftInput>,
  ) {
    const { scope, point, input: named } = yield* authorized(CheckDraftInput, "design", input)
    const draft = readDraft(named.draft)

    return Result.isFailure(draft)
      ? [draft.failure]
      : yield* problemsOf(scope, point, draft.success)
  })

  const editDraft = Effect.fn("DocumentTemplateService.editDraft")(function* (
    input: Schema.Codec.Encoded<typeof EditTemplateDraftInput>,
  ) {
    const {
      scope,
      point,
      input: named,
    } = yield* authorized(EditTemplateDraftInput, "design", input)

    const { principal, templateId, expectedRevision, edits } = named
    const row = yield* load(scope, templateId)

    if (row.revision !== expectedRevision) {
      return yield* Effect.fail(revisionConflict(scope, templateId, expectedRevision))
    }

    const edited = applyEdits(yield* Schema.decodeUnknownEffect(FormDraft)(row.draft), edits)

    if (Result.isFailure(edited)) {
      return yield* Effect.fail(
        new DocumentTemplateEditRefused({
          tenantId: scope.tenantId,
          templateId,
          ...edited.failure,
        }),
      )
    }

    // The save asks for the same revision again, so a change made meanwhile is not lost.
    const template = yield* saveDraft({
      ...scope,
      principal,
      templateId,
      expectedRevision,
      name: row.name,
      draft: edited.success,
    })

    return { template, problems: yield* problemsOf(scope, point, edited.success) }
  })

  const publish = Effect.fn("DocumentTemplateService.publish")(function* (
    input: Schema.Codec.Encoded<typeof PublishTemplateInput>,
  ) {
    const {
      scope,
      actor,
      point,
      input: named,
    } = yield* authorized(PublishTemplateInput, "publish", input)

    const { templateId, expectedRevision } = named

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // The lock makes two publications of one template number their versions one after the other.
        const [row] = yield* database.query(
          (db) =>
            db
              .select()
              .from(documentTemplates)
              .where(and(inScope(scope), eq(documentTemplates.id, templateId)))
              .for("update"),
          "document_templates.template.lock",
        )

        if (row === undefined) return yield* Effect.fail(notFound(scope, templateId))

        if (row.revision !== expectedRevision) {
          return yield* Effect.fail(revisionConflict(scope, templateId, expectedRevision))
        }

        const draft = yield* Schema.decodeUnknownEffect(FormDraft)(row.draft)
        const problems = yield* problemsOf(scope, point, draft)

        if (problems.length > 0) {
          return yield* Effect.fail(
            new DocumentTemplateInvalid({ tenantId: scope.tenantId, problems }),
          )
        }

        const [newest] = yield* versionsOf(scope, templateId)

        const [version] = yield* database.query(
          (db) =>
            db
              .insert(documentTemplateVersions)
              .values({
                ...scope,
                templateId,
                version: (newest?.version ?? 0) + 1,
                content: builtFrom(point, draft),
                publishedBy: actor,
              })
              .returning(),
          "document_templates.version.create",
        )

        return yield* toVersion(version!, row.name)
      }),
      "document_templates.publish",
    )
  })

  const archive = Effect.fn("DocumentTemplateService.archive")(function* (
    input: Schema.Codec.Encoded<typeof TemplateInput>,
  ) {
    const { scope, input: named } = yield* authorized(TemplateInput, "publish", input)
    const { templateId } = named

    const archived = yield* database.query(
      (db) =>
        db
          .update(documentTemplates)
          .set({ archivedAt: new Date(), updatedAt: new Date() })
          .where(and(inScope(scope), eq(documentTemplates.id, templateId)))
          .returning({ id: documentTemplates.id }),
      "document_templates.template.archive",
    )

    if (archived.length === 0) yield* Effect.fail(notFound(scope, templateId))
  })

  const findVersion = Effect.fnUntraced(function* (scope: Scope, versionId: string) {
    const [row] = yield* database.query(
      (db) =>
        db
          .select({ version: documentTemplateVersions, name: documentTemplates.name })
          .from(documentTemplateVersions)
          .innerJoin(
            documentTemplates,
            and(
              eq(documentTemplates.tenantId, documentTemplateVersions.tenantId),
              eq(documentTemplates.id, documentTemplateVersions.templateId),
            ),
          )
          .where(
            and(
              eq(documentTemplateVersions.tenantId, scope.tenantId),
              eq(documentTemplateVersions.documentType, scope.documentType),
              eq(documentTemplateVersions.id, versionId),
            ),
          ),
      "document_templates.version.get",
    )

    return row
  })

  const version = Effect.fn("DocumentTemplateService.version")(function* (
    input: Schema.Codec.Encoded<typeof TemplateVersionInput>,
  ) {
    const { scope, input: named } = yield* authorized(TemplateVersionInput, "read", input)
    const row = yield* findVersion(scope, named.versionId)

    return row === undefined
      ? yield* Effect.fail(notFound(scope, named.versionId))
      : yield* toVersion(row.version, row.name)
  })

  /** The owner of the document authorized the reader, and a layout named the version. */
  const print = Effect.fn("DocumentTemplateService.print")(
    function* ({ versionId, data, mark, identity, issuedAt, accent, ...scope }: PrintFormInput) {
      const { contract } = yield* pointOf(scope)
      const row = yield* findVersion(scope, versionId)

      if (row === undefined) return yield* Effect.fail(notFound(scope, versionId))
      const { content, ...published } = yield* toVersion(row.version, row.name)

      return yield* Schema.decodeUnknownEffect(PrintedForm)({
        versionId,
        version: published.version,
        name: published.name,
        document: resolveTemplate(contract, content, data, {
          ...(mark === undefined ? undefined : { mark }),
          ...(accent === undefined ? undefined : { accent }),
        }),
        identity,
        issuedAt,
        fonts: [...familiesOf(content)],
        images: [...imagesOf(content)],
      })
    },
    // A foreign key keeps the version a layout names, and a published version was decoded before.
    Effect.catchTags({
      DocumentTemplateNotFound: Effect.die,
      DocumentTemplateTypeNotReleased: Effect.die,
      SchemaError: Effect.die,
    }),
  )

  const listImages = Effect.fn("DocumentTemplateService.listImages")(function* (
    input: Schema.Codec.Encoded<typeof TemplateScopeInput>,
  ) {
    const { scope } = yield* authorized(TemplateScopeInput, "design", input)

    return yield* imageNames(scope)
  })

  const addImage = Effect.fn("DocumentTemplateService.addImage")(function* (
    input: Schema.Codec.Encoded<typeof AddTemplateImageInput>,
  ) {
    const { scope, actor, input: named } = yield* authorized(AddTemplateImageInput, "design", input)
    const { label, content } = named

    const refuse = (reason: DocumentTemplateImageRefused["reason"]) =>
      Effect.fail(new DocumentTemplateImageRefused({ tenantId: scope.tenantId, reason }))

    const header = acceptedImage(content)

    if (header === "size" || header === "format") return yield* refuse(header)
    const { width, height, extension } = header
    const name = `${createHash("sha256").update(content).digest("hex")}.${extension}`
    const kept = yield* imageNames(scope)
    const known = kept.find((image) => image.name === name)

    if (known !== undefined) return known

    if (kept.length >= maxImages) return yield* refuse("limit_reached")

    yield* database.query(
      (db) =>
        db
          .insert(documentTemplateImages)
          .values({
            ...scope,
            name,
            label,
            width,
            height,
            content: Buffer.from(content),
            addedBy: actor,
          })
          .onConflictDoNothing(),
      "document_templates.image.create",
    )

    return { name, label, width, height }
  })

  const image = Effect.fn("DocumentTemplateService.image")(function* (
    input: Schema.Codec.Encoded<typeof TemplateImageInput>,
  ) {
    const { scope, input: named } = yield* authorized(TemplateImageInput, "read", input)

    const [row] = yield* database.query(
      (db) =>
        db
          .select({ content: documentTemplateImages.content })
          .from(documentTemplateImages)
          .where(
            and(
              eq(documentTemplateImages.tenantId, scope.tenantId),
              eq(documentTemplateImages.documentType, scope.documentType),
              eq(documentTemplateImages.name, named.name),
            ),
          ),
      "document_templates.image.get",
    )

    return row === undefined
      ? yield* Effect.fail(new DocumentTemplateImageNotFound({ ...scope, name: named.name }))
      : row.content
  })

  const documents = Effect.fn("DocumentTemplateService.documents")(function* (
    input: Schema.Codec.Encoded<typeof TemplateTypesInput>,
  ) {
    const { principal, tenantId } = yield* Schema.decodeUnknownEffect(TemplateTypesInput)(input)

    const allowed = <A, E>(check: Effect.Effect<A, E | AuthorizationDenied>) =>
      check.pipe(
        Effect.as(true),
        Effect.catchTag("AuthorizationDenied", () => Effect.succeed(false)),
      )

    const found = yield* Effect.forEach(points.all, (point) =>
      Effect.gen(function* () {
        const ask = (capability: CapabilityType) =>
          allowed(authorization.authorize({ principal, tenantId, capability }))

        return {
          documentType: point.documentType,
          label: point.contract.label,
          mayRead: yield* allowed(
            authorization.legalEntityReach({ principal, tenantId, capability: point.read }),
          ),
          mayDesign: yield* ask(point.design),
          mayPublish: yield* ask(point.publish),
        }
      }),
    )

    return found.flatMap(({ mayRead, ...document }) => (mayRead ? [document] : []))
  })

  return {
    documents,
    fields,
    list,
    get,
    create,
    develop,
    saveDraft,
    schemas,
    check,
    editDraft,
    publish,
    archive,
    version,
    print,
    listImages,
    addImage,
    image,
  } satisfies DocumentTemplateService
})

export const DocumentTemplatesLive = Layer.effect(
  DocumentTemplateService,
  makeDocumentTemplateService,
)

const Gates = Schema.Struct({ read: Capability, design: Capability, publish: Capability })

const gatesOf = Schema.decodeUnknownSync(Gates)

/** The templates these modules released, for the runtime and for tests (ADR-0094). */
export const documentTemplatePointsOf = (manifests: ReadonlyArray<ModuleManifest>) =>
  Layer.succeed(DocumentTemplatePoints, {
    all: manifests.flatMap((manifest) =>
      (manifest.extensionPoints ?? []).flatMap((point) =>
        point.kind === "document-template" ? [{ ...point, ...gatesOf(point) }] : [],
      ),
    ),
  })
