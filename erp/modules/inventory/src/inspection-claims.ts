import * as Context from "effect/Context"

import type { DrizzleTransaction } from "../../../../framework/foundation/mod.ts"
import { lockBalance, lockLots, type Units } from "./condition-changes.ts"
import type { StockIdentity } from "./stock-identity.ts"
import { heldIn, type StockCondition } from "./stock-rules.ts"

/** Units in `inspection` that wait for the decision of a document. */
export type InspectionClaim = {
  readonly warehouseId: string
  readonly quantity: string
  readonly identity?: StockIdentity | undefined
}

/**
 * The units of an item that an open inspection decides about (ADR-0197). The quality module answers;
 * without one, nothing is claimed. It reads in the transaction that holds the balance, so an
 * inspection that opens at the same time is seen or waits.
 */
export const InspectionClaims = Context.Reference<
  (
    tx: DrizzleTransaction,
    item: { readonly tenantId: string; readonly itemId: string },
  ) => Promise<ReadonlyArray<InspectionClaim>>
>("tumaata/InspectionClaims", { defaultValue: () => () => Promise.resolve([]) })

export type ReadClaims = typeof InspectionClaims.Service

const total = (claims: ReadonlyArray<InspectionClaim>) =>
  claims.reduce((sum, { quantity }) => sum + BigInt(quantity), 0n)

/** How much of a lot the claims name. */
export const claimedOfLot = (claims: ReadonlyArray<InspectionClaim>, code: string) =>
  claims
    .flatMap(({ identity }) => identity?.lots ?? [])
    .reduce((sum, lot) => (lot.code === code ? sum + BigInt(lot.quantity) : sum), 0n)

/** The claims on an item in one warehouse. */
export const claimsAt = async (
  tx: DrizzleTransaction,
  read: ReadClaims,
  { tenantId, itemId, warehouseId }: Pick<Units, "tenantId" | "itemId" | "warehouseId">,
) => (await read(tx, { tenantId, itemId })).filter((claim) => claim.warehouseId === warehouseId)

type Leaving = Omit<Units, "quantity" | "from" | "to"> & {
  /** Signed as a movement is: only a negative quantity leaves. */
  readonly quantity: bigint
  readonly condition?: StockCondition | undefined
}

/** Whether units that leave `inspection` are some that wait for a decision (INV-COND-4). */
export const takesClaimed = async (
  tx: DrizzleTransaction,
  read: ReadClaims,
  { condition, quantity: signed, ...place }: Leaving,
) => {
  if (condition !== "inspection" || signed >= 0n) return false

  const quantity = String(-signed)
  const units = { ...place, quantity }
  const balance = await lockBalance(tx, units)
  const claims = await claimsAt(tx, read, units)

  if (balance === undefined || claims.length === 0) return false

  if (heldIn(balance, "inspection") + signed < total(claims)) return true

  const serials = new Set(claims.flatMap(({ identity }) => identity?.serials ?? []))

  if (units.identity?.serials?.some((serial) => serials.has(serial)) === true) return true

  const held = await lockLots(tx, { ...units, from: "inspection", to: "available" })
  const leaving = new Map(units.identity?.lots?.map(({ code, quantity }) => [code, quantity]))

  return held.some(
    (lot) =>
      heldIn(lot.balance, "inspection") - BigInt(leaving.get(lot.code) ?? "0") <
      claimedOfLot(claims, lot.code),
  )
}
