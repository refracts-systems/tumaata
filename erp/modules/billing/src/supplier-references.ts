import { and, asc, desc, eq, inArray, or, sql } from "drizzle-orm"
import { alias } from "drizzle-orm/pg-core"
import * as Effect from "effect/Effect"

import {
  billLookalikeRules,
  billLookalikes,
  invoices,
  supplierReferences,
} from "../../../../db/schema/billing.ts"
import {
  type DatabaseService,
  formatSignedMinor,
  requireExactMajorToMinor,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { changeRule, type RuleChangeNote } from "../../../../framework/modules/authorization/mod.ts"
import type { BillExceptions } from "./bill-exceptions.ts"
import type { BillLookalike, BillLookalikeRules } from "./contract.ts"
import { SupplierInvoiceAlreadyBilled } from "./errors.ts"
import { type LookalikeAction, LookalikeKind } from "./lookalikes.ts"
import { makeSourceLock } from "./sources.ts"

/** Capital letters and spaces make no difference between two spellings of one number (BIL-BILL-4). */
export const referenceKey = (reference: string) => reference.replaceAll(/\s/gu, "").toUpperCase()

/** The number without punctuation and leading zeros: INV-001/26 and INV 1 26 look alike. */
export const looseKey = (reference: string) => {
  const key = referenceKey(reference)

  const bare = key
    .replaceAll(/[^\p{L}\p{N}]+/gu, " ")
    .replaceAll(/(^|[^0-9])0+(?=[0-9])/g, "$1")
    .replaceAll(" ", "")

  return bare === "" ? key : bare
}

/** Whether two numbers differ by one character that is another one, is missing, or is too many. */
export const oneCharacterApart = (left: string, right: string) => {
  const [short, long] = left.length <= right.length ? [left, right] : [right, left]
  let start = 0

  while (start < short.length && short[start] === long[start]) start += 1

  return (
    left !== right &&
    long.length - short.length <= 1 &&
    short.slice(start + 1 - (long.length - short.length)) === long.slice(start + 1)
  )
}

/** What the numbers of two bills say about each other, given whether date and total are the same. */
export const lookalikeKind = (
  left: string,
  right: string,
  sameDayAndTotal: boolean,
): LookalikeKind | null => {
  if (referenceKey(left) === referenceKey(right)) return "same_number"

  if (looseKey(left) === looseKey(right)) return "other_writing"

  if (!sameDayAndTotal) return null

  return oneCharacterApart(referenceKey(left), referenceKey(right))
    ? "one_character"
    : "same_day_total"
}

/** A starting point until a legal entity sets its own (ADR-0261). */
const defaultRules: BillLookalikeRules = {
  sameNumber: "refuse",
  otherWriting: "hold",
  oneCharacter: "hold",
  sameDayTotal: "warn",
}

const ruleOf = {
  same_number: "sameNumber",
  other_writing: "otherWriting",
  one_character: "oneCharacter",
  same_day_total: "sameDayTotal",
} as const satisfies Record<LookalikeKind, keyof BillLookalikeRules>

const strictness = { refuse: 0, hold: 1, warn: 2 } as const satisfies Record<
  LookalikeAction,
  number
>

/** A supplier with many equal deliveries in a day would fill the list with warnings that say nothing new. */
const MAX_WARNINGS = 5

type SupplierNumber = {
  readonly tenantId: string
  readonly legalEntityId: string
  readonly partyId: string
  readonly supplierReference: string
}

type SupplierBill = SupplierNumber & { readonly invoiceId: string }

type SupplierPaper = SupplierNumber & { readonly invoiceDate: string; readonly total: string }

/** Which standing bill holds each number of a supplier, and which bills look alike (ADR-0259, ADR-0261). */
export const makeSupplierReferences = (
  database: DatabaseService,
  /** Opening items follow no setting, so they have none (BIL-BILL-5). */
  exceptionOf: BillExceptions["current"] = () => Effect.succeed(undefined),
) => {
  const lockSource = makeSourceLock(database)

  const rules = Effect.fnUntraced(function* (tenantId: string, legalEntityId: string) {
    const [set] = yield* database.query(
      (db) =>
        db
          .select()
          .from(billLookalikeRules)
          .where(
            and(
              eq(billLookalikeRules.tenantId, tenantId),
              eq(billLookalikeRules.legalEntityId, legalEntityId),
            ),
          )
          .orderBy(desc(billLookalikeRules.id))
          .limit(1),
      "billing.bill_lookalike_rules.get",
    )

    return set === undefined
      ? { ...defaultRules, configuredBy: null, configuredAt: null }
      : {
          sameNumber: set.sameNumber,
          otherWriting: set.otherWriting,
          oneCharacter: set.oneCharacter,
          sameDayTotal: set.sameDayTotal,
          configuredBy: set.configuredBy,
          configuredAt: set.configuredAt.toISOString(),
        }
  })

  /** Adds a row, so who allowed what and since when stays readable. */
  const setRules = (
    tenantId: string,
    legalEntityId: string,
    configuredBy: string,
    {
      sameNumber,
      otherWriting,
      oneCharacter,
      sameDayTotal,
      reason,
      reference,
    }: BillLookalikeRules & RuleChangeNote,
  ) =>
    changeRule(database, {
      tenantId,
      changedBy: configuredBy,
      rule: "billing.bill_lookalikes",
      legalEntityId,
      note: { reason, reference },
      read: rules(tenantId, legalEntityId).pipe(
        Effect.map(({ configuredBy: _by, configuredAt: _at, ...counting }) => counting),
      ),
      write: database.query(
        (db) =>
          db.insert(billLookalikeRules).values({
            id: uuidv7(),
            tenantId,
            legalEntityId,
            sameNumber,
            otherWriting,
            oneCharacter,
            sameDayTotal,
            configuredBy,
          }),
        "billing.bill_lookalike_rules.set",
      ),
    })

  /** The standing bills of the supplier that this one looks like, the strictest first and then the earliest. */
  const lookalikes = Effect.fnUntraced(function* (paper: SupplierPaper) {
    const { tenantId, legalEntityId, partyId, supplierReference, invoiceDate, total } = paper
    const sameDayAndTotal = and(eq(invoices.invoiceDate, invoiceDate), eq(invoices.total, total))

    const others = yield* database.query(
      (db) =>
        db
          .select({
            billId: invoices.id,
            number: invoices.number,
            supplierReference: invoices.supplierReference,
            referenceKey: supplierReferences.referenceKey,
            sameDayAndTotal: sql<boolean>`${sameDayAndTotal}`,
          })
          .from(supplierReferences)
          .innerJoin(
            invoices,
            and(
              eq(invoices.tenantId, supplierReferences.tenantId),
              eq(invoices.id, supplierReferences.invoiceId),
            ),
          )
          .where(
            and(
              eq(supplierReferences.tenantId, tenantId),
              eq(supplierReferences.legalEntityId, legalEntityId),
              eq(supplierReferences.partyId, partyId),
              or(eq(supplierReferences.looseKey, looseKey(supplierReference)), sameDayAndTotal),
            ),
          )
          .orderBy(asc(invoices.createdAt), asc(invoices.id)),
      "billing.supplier_reference.lookalikes",
    )

    if (others.length === 0) return []

    const exception = yield* exceptionOf(paper)
    const counting = { ...(yield* rules(tenantId, legalEntityId)), ...exception?.overrides }

    const found = others.flatMap((other): ReadonlyArray<BillLookalike> => {
      const kind = lookalikeKind(supplierReference, other.referenceKey, other.sameDayAndTotal)

      if (kind === null) return []

      return [
        {
          billId: other.billId,
          number: other.number,
          supplierReference: other.supplierReference,
          kind,
          action: counting[ruleOf[kind]],
          exceptionId: exception?.overrides[ruleOf[kind]] === undefined ? null : exception.id,
        },
      ]
    })

    const strictest = found.toSorted(
      (left, right) =>
        strictness[left.action] - strictness[right.action] ||
        LookalikeKind.literals.indexOf(left.kind) - LookalikeKind.literals.indexOf(right.kind),
    )

    const warnings = strictest.filter(({ action }) => action === "warn")

    return [
      ...strictest.filter(({ action }) => action !== "warn"),
      ...warnings.slice(0, MAX_WARNINGS),
    ]
  })

  const refuse = ({ tenantId, partyId, supplierReference }: SupplierNumber, other: BillLookalike) =>
    Effect.fail(
      new SupplierInvoiceAlreadyBilled({
        tenantId,
        partyId,
        supplierReference,
        kind: other.kind,
        billId: other.billId,
        number: other.number,
      }),
    )

  /** Two bills of one supplier wait for each other, or neither would see that they look alike. */
  const lockSupplier = ({ tenantId, partyId }: SupplierNumber) =>
    lockSource(tenantId, "billing.supplier", partyId)

  const insert = (bill: SupplierBill, repeated: boolean) =>
    database.query(
      (db) =>
        db.insert(supplierReferences).values({
          tenantId: bill.tenantId,
          legalEntityId: bill.legalEntityId,
          partyId: bill.partyId,
          referenceKey: referenceKey(bill.supplierReference),
          looseKey: looseKey(bill.supplierReference),
          invoiceId: bill.invoiceId,
          repeated,
        }),
      "billing.supplier_reference.take",
    )

  return {
    rules,
    setRules,
    lookalikes,
    /** Takes the number for a bill that is new here, as the rules allow; returns the bill whose likeness holds it. */
    enter: Effect.fnUntraced(function* (bill: SupplierBill & SupplierPaper) {
      yield* lockSupplier(bill)
      const alike = yield* lookalikes(bill)
      const [strictest] = alike

      if (strictest?.action === "refuse") return yield* refuse(bill, strictest)

      yield* insert(
        bill,
        alike.some(({ kind }) => kind === "same_number"),
      )

      if (strictest === undefined) return null

      yield* database.query(
        (db) =>
          db.insert(billLookalikes).values(
            alike.flatMap(({ billId, kind, action, exceptionId }) =>
              action === "refuse"
                ? []
                : [
                    {
                      tenantId: bill.tenantId,
                      invoiceId: bill.invoiceId,
                      earlierInvoiceId: billId,
                      kind,
                      action,
                      exceptionId,
                    },
                  ],
            ),
          ),
        "billing.bill_lookalike.record",
      )

      return strictest.action === "hold" ? strictest.billId : null
    }),
    /** Takes the number for an opening item, which is refused whenever a standing bill has it. */
    take: Effect.fnUntraced(function* (bill: SupplierBill & SupplierPaper) {
      yield* lockSupplier(bill)
      const same = (yield* lookalikes(bill)).find(({ kind }) => kind === "same_number")

      if (same !== undefined) return yield* refuse(bill, same)

      yield* insert(bill, false)
    }),
    /** The posted bills that looked like an earlier one, the newest first. */
    recorded: (tenantId: string, legalEntityId: string, billId: string | undefined) => {
      const earlier = alias(invoices, "earlier")

      return database
        .query(
          (db) =>
            db
              .select({
                billId: invoices.id,
                number: invoices.number,
                partyId: invoices.partyId,
                supplierReference: invoices.supplierReference,
                total: invoices.total,
                earlier: {
                  billId: earlier.id,
                  number: earlier.number,
                  supplierReference: earlier.supplierReference,
                  kind: billLookalikes.kind,
                  action: billLookalikes.action,
                  exceptionId: billLookalikes.exceptionId,
                },
              })
              .from(billLookalikes)
              .innerJoin(
                invoices,
                and(
                  eq(invoices.tenantId, billLookalikes.tenantId),
                  eq(invoices.id, billLookalikes.invoiceId),
                ),
              )
              .innerJoin(
                earlier,
                and(
                  eq(earlier.tenantId, billLookalikes.tenantId),
                  eq(earlier.id, billLookalikes.earlierInvoiceId),
                ),
              )
              .where(
                and(
                  eq(billLookalikes.tenantId, tenantId),
                  eq(invoices.legalEntityId, legalEntityId),
                  billId === undefined ? undefined : eq(billLookalikes.invoiceId, billId),
                ),
              )
              .orderBy(desc(billLookalikes.createdAt), asc(earlier.createdAt))
              .limit(500),
          "billing.bill_lookalike.list",
        )
        .pipe(
          Effect.map((rows) =>
            rows.map((row) => ({
              ...row,
              total: formatSignedMinor(requireExactMajorToMinor(row.total, 2), 2),
            })),
          ),
        )
    },
    /** Frees the number of a bill that is credited in full, so the right bill can take it. */
    free: (tenantId: string, invoiceId: string) =>
      database.query(
        (db) =>
          db
            .delete(supplierReferences)
            .where(
              and(
                eq(supplierReferences.tenantId, tenantId),
                eq(supplierReferences.invoiceId, invoiceId),
              ),
            ),
        "billing.supplier_reference.free",
      ),
    /** The held numbers among these, for a dry run. */
    held: (tenantId: string, references: ReadonlyArray<string>) =>
      references.length === 0
        ? Effect.succeed([])
        : database.query(
            (db) =>
              db
                .select()
                .from(supplierReferences)
                .where(
                  and(
                    eq(supplierReferences.tenantId, tenantId),
                    inArray(supplierReferences.referenceKey, [
                      ...new Set(references.map(referenceKey)),
                    ]),
                  ),
                ),
            "billing.supplier_reference.held",
          ),
  }
}
