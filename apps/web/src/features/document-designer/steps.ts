import type { FormTemplate } from "../../../../../framework/foundation/document-template/mod.ts"
import { type Part, partsOf } from "./model.ts"

/** What one step of the history did, read from the form before and after it. */
export interface Step {
  readonly kind: "added" | "removed" | "changed" | "moved" | "form"
  readonly parts: ReadonlyArray<Part>
}

/** What a part is by itself: a change inside a container is a change of the part in it. */
const itself = (part: Part) => {
  const { children: _, ...own } = { children: [], ...part.value }

  return JSON.stringify("masters" in own ? { ...own, masters: [] } : own)
}

const outer = (parts: ReadonlyArray<Part>) => {
  const ids = new Set(parts.map((part) => part.id))

  return parts.filter((part) => part.parent === null || !ids.has(part.parent))
}

export const stepBetween = (before: FormTemplate, after: FormTemplate): Step => {
  const old = partsOf(before)
  const now = partsOf(after)
  const added = outer([...now.values()].filter((part) => !old.has(part.id)))

  if (added.length > 0) return { kind: "added", parts: added }
  const removed = outer([...old.values()].filter((part) => !now.has(part.id)))

  if (removed.length > 0) return { kind: "removed", parts: removed }

  const same = [...now.values()].flatMap((part) => {
    const was = old.get(part.id)

    return was === undefined || was.value === part.value ? [] : [{ was, part }]
  })

  const changed = same.flatMap(({ was, part }) => (itself(was) === itself(part) ? [] : [part]))

  if (changed.length > 0) return { kind: "changed", parts: changed }

  const moved = [...now.values()].filter((part) => {
    const was = old.get(part.id)

    return was?.parent !== part.parent || was.index !== part.index
  })

  return moved.length > 0 ? { kind: "moved", parts: moved } : { kind: "form", parts: [] }
}
