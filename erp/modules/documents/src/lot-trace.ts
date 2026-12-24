import * as Effect from "effect/Effect"
import * as Schema from "effect/Schema"

import { StockKeepingService } from "../../inventory/mod.ts"
import { SalesDocumentService } from "../../sales/mod.ts"
import type { DocumentsService, LotTrace } from "./contract.ts"
import { LotTraceInput } from "./contract.ts"

type Move = LotTrace["moves"][number]

type Named = Pick<Move, "document" | "number" | "date" | "partyId" | "partyName">

const inside: Named = {
  document: "none",
  number: null,
  date: null,
  partyId: null,
  partyName: null,
}

const denied: Named = { ...inside, document: "denied" }

const pickNamed = ({ number, date, partyId, partyName }: Omit<Named, "document">): Named => ({
  document: "shown",
  number,
  date,
  partyId,
  partyName,
})

/** The documents by which a lot comes from or goes back to a supplier, or goes to and from a customer. */
const outside = {
  supplier: new Set(["procurement.receipt", "procurement.return"]),
  customer: new Set(["sales.delivery", "sales.customer_return_receipt"]),
}

const RETURNED = "sales.customer_return_receipt"
const perRead = 100

const inParts = <A>(values: ReadonlyArray<A>) =>
  Array.from({ length: Math.ceil(values.length / perRead) }, (_, part) =>
    values.slice(part * perRead, (part + 1) * perRead),
  )

/** What each party has, counted in the direction the goods took; who gave all of it back is left out. */
export const partiesOf = (moves: ReadonlyArray<Move>, types: ReadonlySet<string>, sign: 1n | -1n) =>
  Map.groupBy(
    moves.filter(({ source, partyName }) => partyName !== null && types.has(source?.type ?? "")),
    ({ partyId, partyName }) => partyId ?? partyName,
  )
    .values()
    .map((theirs) => ({
      partyId: theirs[0]!.partyId,
      partyName: theirs[0]!.partyName!,
      quantity: theirs.reduce((total, { quantity }) => total + sign * BigInt(quantity), 0n),
    }))
    .filter(({ quantity }) => quantity > 0n)
    .toArray()
    .toSorted(
      (left, right) =>
        Number(right.quantity - left.quantity) || left.partyName.localeCompare(right.partyName),
    )
    .map((party) => ({ ...party, quantity: String(party.quantity) }))

/** Joins what Inventory knows of a lot with the documents and parties behind its movements. */
export const makeLotTrace = Effect.fnUntraced(function* (
  references: DocumentsService["references"],
) {
  const stock = yield* StockKeepingService
  const sales = yield* SalesDocumentService

  type Scope = Pick<Schema.Schema.Type<typeof LotTraceInput>, "principal" | "tenantId">

  type Source = { readonly type: string; readonly id: string }

  const documentsOf = Effect.fnUntraced(function* (scope: Scope, sources: ReadonlyArray<Source>) {
    const answers = yield* Effect.forEach(
      inParts(sources.filter(({ type }) => type !== RETURNED)),
      (part) => references({ ...scope, references: part }),
    )

    return answers
      .flat()
      .map(({ id, access, document }): readonly [string, Named] => [
        id,
        access !== "shown" || document === null
          ? access === "unsupported"
            ? inside
            : denied
          : pickNamed(document),
      ])
  })

  /** A chain has no step for goods that came back, so Sales is asked for them itself. */
  const returnsOf = Effect.fnUntraced(function* (scope: Scope, sources: ReadonlyArray<Source>) {
    const ids = sources.flatMap(({ type, id }) => (type === RETURNED ? [id] : []))

    const answers = yield* Effect.forEach(inParts(ids), (part) =>
      sales
        .findReferences({ ...scope, type: RETURNED, ids: part })
        .pipe(Effect.catchTag("AuthorizationDenied", () => Effect.succeed([]))),
    )

    return answers.flat().map((row): readonly [string, Named] => [row.id, pickNamed(row)])
  })

  return Effect.fn("DocumentsService.lotTrace")(function* (
    input: Schema.Codec.Encoded<typeof LotTraceInput>,
  ) {
    const { principal, tenantId, ...lot } = yield* Schema.decodeUnknownEffect(LotTraceInput)(input)
    const scope = { principal, tenantId }
    const trace = yield* stock.traceLot({ ...scope, ...lot })

    if (trace === null) return null

    const sources = new Map(
      trace.moves.flatMap(({ source }) => (source === null ? [] : [[source.id, source] as const])),
    )

    const wanted = [...sources.values()]

    const named = new Map([
      ...(yield* documentsOf(scope, wanted)),
      ...(yield* returnsOf(scope, wanted)),
    ])

    const moves = trace.moves.map(({ source, reason, warehouseName, quantity, movedAt }): Move => ({
      source,
      reason,
      warehouseName,
      quantity,
      movedAt,
      ...(source === null ? inside : (named.get(source.id) ?? denied)),
    }))

    return {
      ...trace,
      moves,
      suppliers: partiesOf(moves, outside.supplier, 1n),
      customers: partiesOf(moves, outside.customer, -1n),
      unknownParties: moves.some(
        ({ source, partyName }) =>
          partyName === null &&
          source !== null &&
          (outside.supplier.has(source.type) ||
            outside.customer.has(source.type) ||
            source.type === "inventory.reservation"),
      ),
    } satisfies LotTrace
  })
})
