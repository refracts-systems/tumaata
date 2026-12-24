import { and, asc, eq } from "drizzle-orm"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { StockConditionService } from "../../../erp/modules/inventory/mod.ts"
import { Database, omitNullish, omitUndefined, uuidv7 } from "../../../framework/foundation/mod.ts"
import { ApprovalService } from "../../../framework/modules/approvals/mod.ts"
import {
  AuthorizationService,
  reachingWarehouses,
  scopedCommand,
} from "../../../framework/modules/authorization/mod.ts"
import { NumberingService } from "../../../framework/modules/numbering/mod.ts"
import {
  inspectionDecisionParts,
  inspectionDecisions,
  inspectionRules,
  inspections,
} from "../db/schema.ts"
import { QualityCapabilities } from "./capabilities.ts"
import { evaluate, type InspectionResult } from "./characteristics.ts"
import {
  DecideInspectionInput,
  type Inspection,
  type InspectionDecision,
  InspectionInput,
  InspectionReleaseSubject,
  ListInspectionRulesInput,
  ListInspectionsInput,
  OpenInspectionInput,
  QualityService,
  SetInspectionRuleInput,
} from "./contract.ts"
import {
  InspectionDecisionInvalid,
  InspectionInvalidState,
  InspectionNotFound,
  InspectionReleaseRequired,
  SecondReleaseNotConfigured,
} from "./errors.ts"
import { partitionProblem } from "./partition.ts"
import { INSPECTION_TYPE, makeInspectionStore, toRule } from "./store.ts"

type Decide = Schema.Schema.Type<typeof DecideInspectionInput>

const failed = (results: ReadonlyArray<InspectionResult>) => results.some(({ passed }) => !passed)

const accepted = (parts: Decide["parts"]) =>
  parts.reduce(
    (total, { outcome, quantity }) => (outcome === "accept" ? total + BigInt(quantity) : total),
    0n,
  )

/** The results, or why the decision does not fit the inspection (QC-DEC-1). */
const judge = (inspection: Inspection, decision: Decide) => {
  const { quantity, identity, characteristics } = inspection

  if (BigInt(decision.checkedQuantity) > BigInt(quantity)) {
    return { problem: "more units were checked than there are" }
  }

  const problem = partitionProblem({ quantity, identity: identity ?? undefined }, decision.parts)

  if (problem !== undefined) return { problem }

  const evaluated = evaluate(characteristics, decision.findings)

  if ("problem" in evaluated) return evaluated

  return failed(evaluated.results) && accepted(decision.parts) > 0n && decision.note === undefined
    ? { problem: "a note says why goods are accepted although a characteristic failed" }
    : evaluated
}

/** What the second function decides about; its approval stands for exactly this. */
const factsOf = (
  inspection: Inspection,
  results: ReadonlyArray<InspectionResult>,
  parts: Decide["parts"],
) => ({
  amount: "0.00",
  measures: {
    second_release: inspection.secondRelease ? "yes" : "no",
    failed_results: failed(results) ? "yes" : "no",
    accepted_quantity: String(accepted(parts)),
  },
})

export const makeQualityService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const approvals = yield* ApprovalService
  const conditions = yield* StockConditionService
  const store = makeInspectionStore(database, yield* NumberingService)
  const authorized = scopedCommand(authorization)
  const reaching = reachingWarehouses(authorization)

  const listRules = Effect.fn("QualityService.listRules")(function* (
    input: Schema.Codec.Encoded<typeof ListInspectionRulesInput>,
  ) {
    // Items are shared by every warehouse, so their rules are too.
    const { decoded } = yield* reaching(
      ListInspectionRulesInput,
      QualityCapabilities.inspectionRead,
    )(input)

    const rows = yield* database.query(
      (db) =>
        db
          .select()
          .from(inspectionRules)
          .where(eq(inspectionRules.tenantId, decoded.tenantId))
          .orderBy(asc(inspectionRules.itemId)),
      "quality.rule.list",
    )

    return rows.map(toRule)
  })

  const setRule = Effect.fn("QualityService.setRule")(function* (
    input: Schema.Codec.Encoded<typeof SetInspectionRuleInput>,
  ) {
    const { principal, tenantId, itemId, ...asked } = yield* authorized(
      SetInspectionRuleInput,
      QualityCapabilities.ruleConfigure,
    )(input)

    const rule = { ...asked, updatedBy: principal.userAccountId }

    const [row] = yield* database.query(
      (db) =>
        db
          .insert(inspectionRules)
          .values({ tenantId, itemId, ...rule })
          .onConflictDoUpdate({
            target: [inspectionRules.tenantId, inspectionRules.itemId],
            set: { ...rule, updatedAt: new Date() },
          })
          .returning(),
      "quality.rule.set",
    )

    return toRule(row!)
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

    const { inspectionId, from, ...asked } = decoded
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

        const rules = yield* store.rulesOf(tenantId, [itemId])

        return yield* store.create(
          {
            ...omitUndefined({ identity }),
            id: inspectionId,
            tenantId,
            legalEntityId,
            warehouseId,
            itemId,
            quantity,
            reason,
            openedBy: principal.userAccountId,
          },
          rules.get(itemId),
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
        source: { type: INSPECTION_TYPE, id: inspection.id },
        ...omitNullish({ identity: part.identity, reasonCode: part.reasonCode }),
      })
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
  const record = Effect.fnUntraced(function* (
    decided: Decide,
    results: ReadonlyArray<InspectionResult>,
  ) {
    const { principal, tenantId, inspectionId, checkedQuantity, note, parts } = decided
    const id = uuidv7()

    yield* database.transaction(async (tx) => {
      await tx.insert(inspectionDecisions).values({
        id,
        tenantId,
        inspectionId,
        checkedQuantity,
        results,
        ...omitUndefined({ note }),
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
    results: ReadonlyArray<InspectionResult>,
  ) {
    // Refusing goods needs no release.
    if (accepted(parts) === 0n) return false

    const { subjectType } = InspectionReleaseSubject
    const facts = factsOf(inspection, results, parts)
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

        const recorded = yield* record(decoded, judged.results)

        if (yield* askRelease(decoded, recorded, judged.results)) {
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

        if (approval?.status !== "approved") {
          return yield* Effect.fail(
            new InspectionReleaseRequired({
              tenantId,
              inspectionId,
              status: approval?.status ?? "withdrawn",
            }),
          )
        }

        yield* apply(input, inspection, decisions[0]!)

        return (yield* store.lock(tenantId, inspectionId))!
      }),
      "quality.inspection.complete",
    )
  })

  return { listRules, setRule, list, get, open, decide, complete } satisfies QualityService
})

export const QualityLive = Layer.effect(QualityService, makeQualityService)
