import { and, asc, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { StockConditionService } from "../../../erp/modules/inventory/mod.ts"
import { ProductCategories } from "../../../erp/modules/product/mod.ts"
import { Database, omitNullish, omitUndefined, uuidv7 } from "../../../framework/foundation/mod.ts"
import { ApprovalService, useApproval } from "../../../framework/modules/approvals/mod.ts"
import {
  AuthorizationService,
  reachingWarehouses,
  scopedCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { CustomFieldReferences } from "../../../framework/modules/custom-fields/mod.ts"
import { NumberingService } from "../../../framework/modules/numbering/mod.ts"
import { inspectionDecisionParts, inspectionDecisions, inspections } from "../db/schema.ts"
import { QualityCapabilities } from "./capabilities.ts"
import {
  ClearCategoryRuleInput,
  ClearItemRuleInput,
  DecideInspectionInput,
  type Inspection,
  type InspectionDecision,
  InspectionInput,
  InspectionReleaseSubject,
  ItemRuleInput,
  ListInspectionRulesInput,
  ListInspectionsInput,
  ListSupplierLevelsInput,
  OpenInspectionInput,
  QualityService,
  SetCategoryRuleInput,
  SetInspectionRuleInput,
} from "./contract.ts"
import {
  InspectionCategoryUnknown,
  InspectionDecisionInvalid,
  InspectionInvalidState,
  InspectionNotFound,
  InspectionReleaseRequired,
  InspectionSupplierRefused,
  SecondReleaseNotConfigured,
} from "./errors.ts"
import { makeRuleStore } from "./rules.ts"
import { levelOf } from "./sampling.ts"
import { INSPECTION_TYPE, makeInspectionStore } from "./store.ts"
import { makeSupplierRecords } from "./supplier-records.ts"
import { accepted, acceptedLots, type Decide, factsOf, judge, type Judged } from "./verdict.ts"

export const makeQualityService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const approvals = yield* ApprovalService
  const conditions = yield* StockConditionService
  const store = makeInspectionStore(database, yield* NumberingService)
  const categories = yield* ProductCategories
  const rules = makeRuleStore(database, categories)
  const records = makeSupplierRecords(database)
  const parties = (yield* CustomFieldReferences).target("party.party")

  // The application registers Party's documents; without them nobody can be named.
  if (parties === undefined) return yield* Effect.die("party.party is not referenceable")

  const authorized = scopedCommand(authorization)
  const reaching = reachingWarehouses(authorization)

  /** Refuses a supplier that is not an active party of the legal entity. */
  const requireSupplier = Effect.fnUntraced(function* ({
    tenantId,
    legalEntityId,
    supplierPartyId,
  }: Record<"tenantId" | "legalEntityId" | "supplierPartyId", string>) {
    const [supplier] = yield* parties.resolve(tenantId, [supplierPartyId], { legalEntityId })

    if (supplier?.active !== true) {
      return yield* Effect.fail(new InspectionSupplierRefused({ tenantId, supplierPartyId }))
    }
  })

  const listRules = Effect.fn("QualityService.listRules")(function* (
    input: Schema.Codec.Encoded<typeof ListInspectionRulesInput>,
  ) {
    // Items are shared by every warehouse, so their rules are too.
    const { decoded } = yield* reaching(
      ListInspectionRulesInput,
      QualityCapabilities.inspectionRead,
    )(input)

    return yield* rules.list(decoded.tenantId)
  })

  const listCategoryRules = Effect.fn("QualityService.listCategoryRules")(function* (
    input: Schema.Codec.Encoded<typeof ListInspectionRulesInput>,
  ) {
    const { decoded } = yield* reaching(
      ListInspectionRulesInput,
      QualityCapabilities.inspectionRead,
    )(input)

    return yield* rules.listCategories(decoded.tenantId)
  })

  const appliedRule = Effect.fnUntraced(function* (tenantId: string, itemId: string) {
    const applied = (yield* rules.appliedTo(tenantId, [itemId])).get(itemId)
    const category = (yield* categories.categoriesOf(tenantId, [itemId])).get(itemId) ?? null

    return { itemId, category, from: applied?.from ?? "none", rule: applied?.rule ?? null } as const
  })

  const getRule = Effect.fn("QualityService.getRule")(function* (
    input: Schema.Codec.Encoded<typeof ItemRuleInput>,
  ) {
    const { decoded } = yield* reaching(ItemRuleInput, QualityCapabilities.inspectionRead)(input)

    return yield* appliedRule(decoded.tenantId, decoded.itemId)
  })

  const setRule = Effect.fn("QualityService.setRule")(function* (
    input: Schema.Codec.Encoded<typeof SetInspectionRuleInput>,
  ) {
    const {
      principal,
      tenantId,
      itemId,
      sampling = null,
      supplierLevels = null,
      reason,
      reference,
      ...asked
    } = yield* authorized(SetInspectionRuleInput, QualityCapabilities.ruleConfigure)(input)

    return yield* rules.set(
      { tenantId, itemId },
      { ...asked, sampling, supplierLevels, updatedBy: principal.userAccountId },
      { reason, reference },
    )
  })

  const clearRule = Effect.fn("QualityService.clearRule")(function* (
    input: Schema.Codec.Encoded<typeof ClearItemRuleInput>,
  ) {
    const { principal, tenantId, itemId, ...note } = yield* authorized(
      ClearItemRuleInput,
      QualityCapabilities.ruleConfigure,
    )(input)

    yield* rules.clear({ tenantId, itemId }, principal.userAccountId, note)

    return yield* appliedRule(tenantId, itemId)
  })

  const setCategoryRule = Effect.fn("QualityService.setCategoryRule")(function* (
    input: Schema.Codec.Encoded<typeof SetCategoryRuleInput>,
  ) {
    const {
      principal,
      tenantId,
      category,
      sampling = null,
      supplierLevels = null,
      reason,
      reference,
      ...asked
    } = yield* authorized(SetCategoryRuleInput, QualityCapabilities.ruleConfigure)(input)

    if (!(yield* categories.inUse(tenantId, category))) {
      return yield* Effect.fail(new InspectionCategoryUnknown({ tenantId, category }))
    }

    return yield* rules.setCategory(
      { tenantId, category },
      { ...asked, sampling, supplierLevels, updatedBy: principal.userAccountId },
      { reason, reference },
    )
  })

  const clearCategoryRule = Effect.fn("QualityService.clearCategoryRule")(function* (
    input: Schema.Codec.Encoded<typeof ClearCategoryRuleInput>,
  ) {
    const { principal, tenantId, category, ...note } = yield* authorized(
      ClearCategoryRuleInput,
      QualityCapabilities.ruleConfigure,
    )(input)

    yield* rules.clearCategory({ tenantId, category }, principal.userAccountId, note)
  })

  const list = Effect.fn("QualityService.list")(function* (
    input: Schema.Codec.Encoded<typeof ListInspectionsInput>,
  ) {
    const { decoded, within } = yield* reaching(
      ListInspectionsInput,
      QualityCapabilities.inspectionRead,
    )(input)

    const { tenantId, status, itemId, warehouseId, limit = 100 } = decoded

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(inspections)
          .where(
            and(
              eq(inspections.tenantId, tenantId),
              within({ id: inspections.warehouseId, legalEntityId: inspections.legalEntityId }),
              status === undefined ? undefined : eq(inspections.status, status),
              itemId === undefined ? undefined : eq(inspections.itemId, itemId),
              warehouseId === undefined ? undefined : eq(inspections.warehouseId, warehouseId),
            ),
          )
          // The states are declared in the order of the work, so what still waits comes first.
          .orderBy(asc(inspections.status), asc(inspections.createdAt), asc(inspections.id))
          .limit(limit),
      "quality.inspection.list",
    )

    return yield* store.withDecisions(rows)
  })

  const listSupplierLevels = Effect.fn("QualityService.listSupplierLevels")(function* (
    input: Schema.Codec.Encoded<typeof ListSupplierLevelsInput>,
  ) {
    // A record covers every warehouse, so reading it needs a grant for the tenant.
    const { tenantId, itemId, supplierPartyId } = yield* authorized(
      ListSupplierLevelsInput,
      QualityCapabilities.inspectionRead,
    )(input)

    const found = yield* records.list(tenantId, omitUndefined({ itemId, supplierPartyId }))
    const applied = yield* rules.appliedTo(tenantId, [...new Set(found.map((row) => row.itemId))])

    return found.map(({ verdicts, ...record }) => {
      const levels = applied.get(record.itemId)?.rule.supplierLevels ?? null

      return { ...record, level: levels === null ? "normal" : levelOf(levels, verdicts) }
    })
  })

  /** Loads and locks an inspection the caller may work on; another warehouse's does not exist. */
  const reach = (
    capability: (typeof QualityCapabilities)[keyof typeof QualityCapabilities],
    input: Schema.Codec.Encoded<typeof InspectionInput>,
    load = store.lock,
  ) =>
    Effect.gen(function* () {
      const { decoded, require } = yield* reaching(InspectionInput, capability)(input)
      const { tenantId, inspectionId } = decoded
      const inspection = yield* load(tenantId, inspectionId)

      if (inspection === undefined) {
        return yield* Effect.fail(new InspectionNotFound({ tenantId, inspectionId }))
      }

      yield* require({ id: inspection.warehouseId, legalEntityId: inspection.legalEntityId })

      return inspection
    })

  const get = Effect.fn("QualityService.get")(function* (
    input: Schema.Codec.Encoded<typeof InspectionInput>,
  ) {
    return yield* reach(QualityCapabilities.inspectionRead, input, store.find)
  })

  const open = Effect.fn("QualityService.open")(function* (
    input: Schema.Codec.Encoded<typeof OpenInspectionInput>,
  ) {
    const { decoded, require } = yield* reaching(
      OpenInspectionInput,
      QualityCapabilities.inspectionPerform,
    )(input)

    const { inspectionId, from, supplierPartyId, ...asked } = decoded
    const { principal, tenantId, warehouseId, itemId, quantity, identity, reason } = asked

    return yield* database.withTransaction(
      Effect.gen(function* () {
        // The change has the id of the inspection, so a repeated request is the same fact.
        const { legalEntityId } = yield* conditions.change({
          ...asked,
          changeId: inspectionId,
          from,
          to: "inspection",
          source: { type: INSPECTION_TYPE, id: inspectionId },
        })

        yield* require({ id: warehouseId, legalEntityId })

        if (supplierPartyId !== undefined) {
          yield* requireSupplier({ tenantId, legalEntityId, supplierPartyId })
        }

        const applied = yield* rules.appliedTo(tenantId, [itemId])

        return yield* store.create(
          {
            ...omitUndefined({ identity, supplierPartyId }),
            id: inspectionId,
            tenantId,
            legalEntityId,
            warehouseId,
            itemId,
            quantity,
            reason,
            openedBy: principal.userAccountId,
          },
          applied.get(itemId)?.rule,
        )
      }),
      "quality.inspection.open",
    )
  })

  /**
   * Whether nobody has to answer the decision that waits, so that another one may take its place
   * (QC-REL-1). It asks for a release of its own.
   */
  const answered = Effect.fnUntraced(function* (
    { principal, tenantId }: Pick<Decide, "principal" | "tenantId">,
    proposal: InspectionDecision,
  ) {
    const approval = yield* approvals.getForSubject({
      principal,
      tenantId,
      subjectType: InspectionReleaseSubject.subjectType,
      subjectId: proposal.id,
    })

    return approval?.status !== "pending"
  })

  /** Changes the stock as the decision says, and closes the inspection. */
  const apply = Effect.fnUntraced(function* (
    { principal, tenantId }: Pick<Decide, "principal" | "tenantId">,
    inspection: Inspection,
    decision: InspectionDecision,
  ) {
    const { warehouseId, itemId } = inspection
    const source = { type: INSPECTION_TYPE, id: inspection.id }

    for (const { outcome, quantity, ...part } of decision.parts) {
      yield* conditions.change({
        principal,
        tenantId,
        changeId: uuidv7(),
        warehouseId,
        itemId,
        quantity,
        from: "inspection",
        to: outcome === "accept" ? "available" : "blocked",
        reason: part.reason ?? `Accepted by ${inspection.number}`,
        source,
        ...omitNullish({ identity: part.identity, reasonCode: part.reasonCode }),
      })
    }

    // What was tested is a sample of the lot, so the outcome holds for the lot wherever it is.
    if (decision.retestOn !== null) {
      for (const code of acceptedLots(decision.parts)) {
        yield* conditions.renewLot({
          principal,
          tenantId,
          itemId,
          code,
          retestOn: decision.retestOn,
          reason: `Tested by ${inspection.number}`,
          source,
        })
      }
    }

    yield* database.query(
      (db) =>
        db
          .update(inspectionDecisions)
          .set({ appliedAt: new Date(), appliedBy: principal.userAccountId })
          .where(
            and(
              eq(inspectionDecisions.tenantId, tenantId),
              eq(inspectionDecisions.id, decision.id),
            ),
          ),
      "quality.decision.apply",
    )
    yield* setStatus(tenantId, inspection.id, "decided")
  })

  const setStatus = (tenantId: string, inspectionId: string, status: Inspection["status"]) =>
    database.query(
      (db) =>
        db
          .update(inspections)
          .set({ status, updatedAt: new Date() })
          .where(and(eq(inspections.tenantId, tenantId), eq(inspections.id, inspectionId))),
      "quality.inspection.status",
    )

  /** Records a decision with its parts and gives the inspection as it is then. */
  const record = Effect.fnUntraced(function* (decided: Decide, { results, passed }: Judged) {
    const { principal, tenantId, inspectionId, checkedQuantity, parts } = decided
    const { defectiveQuantity, note, retestOn } = decided
    const id = uuidv7()

    yield* database.transaction(async (tx) => {
      await tx.insert(inspectionDecisions).values({
        id,
        tenantId,
        inspectionId,
        checkedQuantity,
        passed,
        results,
        ...omitUndefined({ defectiveQuantity, note, retestOn }),
        decidedBy: principal.userAccountId,
        decidedAt: new Date(),
      })
      await tx
        .insert(inspectionDecisionParts)
        .values(parts.map((part, position) => ({ tenantId, decisionId: id, position, ...part })))
    }, "quality.decision.record")

    return (yield* store.lock(tenantId, inspectionId))!
  })

  /** Asks the second function when the item or the policy wants one; false when nobody has to. */
  const askRelease = Effect.fnUntraced(function* (
    { principal, tenantId, parts }: Decide,
    inspection: Inspection,
    judged: Judged,
  ) {
    // Refusing goods needs no release.
    if (accepted(parts) === 0n) return false

    const { subjectType } = InspectionReleaseSubject
    const facts = factsOf(inspection, judged, parts)
    const scope = { principal, tenantId, subjectType }

    if (!(yield* approvals.isRequired({ ...scope, ...facts }))) {
      return inspection.secondRelease
        ? yield* Effect.fail(
            new SecondReleaseNotConfigured({ tenantId, inspectionId: inspection.id }),
          )
        : false
    }

    // The inspector asks, so Approvals never lets them decide.
    yield* approvals.submit({
      ...scope,
      ...facts,
      subjectId: inspection.decisions[0]!.id,
      legalEntityId: inspection.legalEntityId,
      reason: `Release ${accepted(parts)} of ${inspection.quantity} units of ${inspection.number}`,
    })

    return true
  })

  const decide = Effect.fn("QualityService.decide")(function* (
    input: Schema.Codec.Encoded<typeof DecideInspectionInput>,
  ) {
    const decoded = yield* Schema.decodeUnknownEffect(DecideInspectionInput)(input)
    const { principal, tenantId, inspectionId } = decoded

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const inspection = yield* reach(QualityCapabilities.inspectionPerform, {
          principal,
          tenantId,
          inspectionId,
        })

        const { status, decisions } = inspection

        const mayDecide =
          status === "open" || (status === "proposed" && (yield* answered(decoded, decisions[0]!)))

        if (!mayDecide) {
          return yield* Effect.fail(new InspectionInvalidState({ tenantId, inspectionId, status }))
        }

        const judged = judge(inspection, decoded)

        if ("problem" in judged) {
          const { problem } = judged

          return yield* Effect.fail(
            new InspectionDecisionInvalid({ tenantId, inspectionId, problem }),
          )
        }

        // The proposal that this one replaces keeps its answer: taking that back would ask about nothing.
        if (status === "proposed") {
          yield* approvals.closeForSubject({
            principal,
            tenantId,
            subjectType: InspectionReleaseSubject.subjectType,
            subjectId: decisions[0]!.id,
          })
        }

        const recorded = yield* record(decoded, judged)

        if (yield* askRelease(decoded, recorded, judged)) {
          yield* setStatus(tenantId, inspectionId, "proposed")
        } else {
          yield* apply(decoded, recorded, recorded.decisions[0]!)
        }

        return (yield* store.lock(tenantId, inspectionId))!
      }),
      "quality.inspection.decide",
    )
  })

  const complete = Effect.fn("QualityService.complete")(function* (
    input: Schema.Codec.Encoded<typeof InspectionInput>,
  ) {
    const { principal, tenantId, inspectionId } = input

    return yield* database.withTransaction(
      Effect.gen(function* () {
        const inspection = yield* reach(QualityCapabilities.inspectionPerform, input)
        const { status, decisions } = inspection

        // A repeated request finds the work done.
        if (status === "decided") return inspection

        if (status === "open") {
          return yield* Effect.fail(new InspectionInvalidState({ tenantId, inspectionId, status }))
        }

        const approval = yield* approvals.getForSubject({
          principal,
          tenantId,
          subjectType: InspectionReleaseSubject.subjectType,
          subjectId: decisions[0]!.id,
        })

        // Its approver may take it back until this transaction changes the stock (ADR-0276).
        const waits = yield* useApproval(approvals, { principal, tenantId }, approval)

        if (waits !== undefined) {
          return yield* Effect.fail(
            new InspectionReleaseRequired({ tenantId, inspectionId, status: waits ?? "withdrawn" }),
          )
        }

        yield* apply(input, inspection, decisions[0]!)

        return (yield* store.lock(tenantId, inspectionId))!
      }),
      "quality.inspection.complete",
    )
  })

  return {
    listRules,
    getRule,
    setRule,
    clearRule,
    listCategoryRules,
    setCategoryRule,
    clearCategoryRule,
    list,
    listSupplierLevels,
    get,
    open,
    decide,
    complete,
  } satisfies QualityService
})

export const QualityLive = Layer.effect(QualityService, makeQualityService)
