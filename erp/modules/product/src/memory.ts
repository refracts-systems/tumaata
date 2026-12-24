import * as Effect from "effect/Effect"

import { uuidv7, matchesWords } from "../../../../framework/foundation/mod.ts"
import { changed, differs } from "./changes.ts"
import type { Product, ProductChange } from "./contract.ts"
import { ProductAlreadyExists } from "./errors.ts"
import type { ProductStore } from "./store.ts"

const matches = (record: Product, search?: string) =>
  search === undefined ||
  record.code.toLowerCase() === search.trim().toLowerCase() ||
  matchesWords(search, record.code, record.name)

/** Deterministic test store with the same tenant-scoped unique-code invariant. */
export const makeProductMemoryStore = (): ProductStore => {
  const records: Product[] = []
  const history = new Map<string, ReadonlyArray<ProductChange>>()

  return {
    listProducts: (command) =>
      Effect.sync(() => {
        return records
          .filter((record) => record.tenantId === command.tenantId)
          .filter((record) => command.type === undefined || record.type === command.type)
          .filter((record) => command.ids?.includes(record.id) ?? true)
          .filter(
            (record) => command.category === undefined || record.category === command.category,
          )
          .filter(
            (record) =>
              command.afterCode === undefined || record.code.localeCompare(command.afterCode) > 0,
          )
          .filter((record) => matches(record, command.search))
          .toSorted((left, right) => left.code.localeCompare(right.code))
          .slice(0, command.limit ?? 200)
      }),
    listCategories: (tenantId) =>
      Effect.sync(() =>
        [
          ...new Set(
            records.flatMap(({ category, ...record }) =>
              record.tenantId === tenantId && category !== null ? [category] : [],
            ),
          ),
        ].toSorted((left, right) => left.localeCompare(right)),
      ),
    findByCodes: (tenantId, codes) =>
      Effect.sync(() =>
        records.flatMap((record) =>
          record.tenantId === tenantId && codes.includes(record.code)
            ? [{ id: record.id, code: record.code }]
            : [],
        ),
      ),
    getProduct: (tenantId, productId) =>
      Effect.sync(() =>
        records.find((record) => record.tenantId === tenantId && record.id === productId),
      ),
    listChanges: (_tenantId, productId) => Effect.sync(() => history.get(productId) ?? []),
    changeProduct: ({ tenantId, productId, reason, changedBy, ...asked }) =>
      Effect.sync(() => {
        const index = records.findIndex(
          (record) => record.tenantId === tenantId && record.id === productId,
        )

        const before = records[index]

        if (before === undefined) return false
        const after = changed(before, asked)

        if (differs(before, after)) {
          records[index] = after
          history.set(productId, [
            {
              id: uuidv7(),
              before: { name: before.name, category: before.category, active: before.active },
              reason,
              changedBy,
              changedAt: new Date().toISOString(),
            },
            ...(history.get(productId) ?? []),
          ])
        }

        return true
      }),
    createProduct: (command) =>
      Effect.suspend(() => {
        const duplicate = records.some(
          (record) => record.tenantId === command.tenantId && record.code === command.code,
        )

        if (duplicate) {
          return Effect.fail(
            new ProductAlreadyExists({ tenantId: command.tenantId, code: command.code }),
          )
        }

        const record: Product = {
          id: uuidv7(),
          tenantId: command.tenantId,
          code: command.code,
          name: command.name,
          type: command.type,
          category: command.category ?? null,
          unitOfMeasure: command.unitOfMeasure ?? "EA",
          active: true,
        }

        records.push(record)

        return Effect.succeed(record)
      }),
  }
}
