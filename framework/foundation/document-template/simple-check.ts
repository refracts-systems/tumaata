import { checkTemplate, type TemplateProblem } from "./check.ts"
import { checkLegibility } from "./legibility.ts"
import { roomOf, type SimpleBuild, simpleLimits } from "./simple.ts"
import { byPart } from "./simple-parts.ts"
import { printedColumns, releasedAt, templateOfSimple } from "./simple-template.ts"

/** The millimetres its columns lack on this paper, or zero when they fit. */
export const missingRoom = (build: Omit<SimpleBuild, "ghosts">) => {
  const taken = printedColumns(build).reduce(
    (sum, { width }) => sum + (width ?? simpleLimits.rest),
    0,
  )

  return Math.max(0, Math.ceil(taken - roomOf(build.form)))
}

/** Every reason a simple form cannot be published. */
export const checkSimple = (
  build: Omit<SimpleBuild, "ghosts">,
  images?: ReadonlySet<string>,
): ReadonlyArray<TemplateProblem> => {
  const unknown = (["facts", "columns"] as const).flatMap((place) =>
    build.form[place].flatMap(({ field }): ReadonlyArray<TemplateProblem> =>
      releasedAt(build, place, field) === undefined
        ? [{ kind: "unknown_field", node: `${place}.${field}`, detail: field }]
        : [],
    ),
  )

  const missing = missingRoom(build)
  const template = templateOfSimple(build)

  return [
    ...unknown,
    ...(missing > 0
      ? [{ kind: "too_narrow" as const, node: "lines", detail: String(missing) }]
      : []),
    ...byPart(build.form, [
      ...checkTemplate(build.contract, template, images),
      ...checkLegibility(build.contract, template),
    ]),
  ]
}
