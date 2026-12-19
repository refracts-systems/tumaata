import { createSignal, For, Show, untrack, useContext } from "solid-js"
import type { NextStep } from "../../shared/contracts/generated/situations.ts"
import { CommandFeedback, QueryBoundary, reloaded } from "../../shared/request-feedback.tsx"
import { ApiRuntime } from "../../shared/runtime.ts"
import { formatCount } from "../../ui/foundations/format.ts"
import { layout } from "../../ui/foundations/layout.ts"
import { Badge } from "../../ui/primitives/badge.tsx"
import { Button } from "../../ui/primitives/button.tsx"
import { Reference } from "../../ui/primitives/reference.tsx"
import { surface } from "../../ui/recipes/surface.ts"
import { createOpenSituationsQuery, createTakeMutation } from "./queries.ts"
import {
  situationLimit,
  type SituationWithStep,
  takeFailureMessages,
  targetHref,
} from "./service.ts"
import { texts } from "./texts.ts"

// The application is English only until the language choice of ADR-0144 is built, and a screen
// uses one language.
const text = texts.en

// Dates follow the entity's locale, not the interface language (ADR-0144).
const day = new Intl.DateTimeFormat("id-ID", { day: "numeric", month: "short", year: "numeric" })

const dayOf = (instant: string) => day.format(new Date(instant))

const severityTones = { low: "neutral", medium: "warning", high: "danger" } as const

/** The situations listed before the person asks for the rest. */
const shown = 5

const headingId = (situationId: string) => `situation-${situationId}`

function Suggestion(props: { step: NextStep; href: string }) {
  const basis = () => props.step.basis

  return (
    <>
      <p>
        <strong>Suggestion:</strong>{" "}
        <a class={layout.commandLink} href={props.href}>
          {text.steps[props.step.messageCode]}
        </a>
      </p>
      <details>
        <summary>Why suggested?</summary>
        <p>
          {text.basis(
            text.types[basis().type],
            text.severities[basis().severity],
            dayOf(basis().detectedAt),
          )}
        </p>
      </details>
    </>
  )
}

function SituationCard(props: {
  item: SituationWithStep
  busy: boolean
  onTake: (situationId: string) => void
}) {
  const situation = () => props.item.situation

  const suggestion = () => {
    const step = props.item.step
    const href = step === undefined ? undefined : targetHref(step.target)

    return step === undefined || href === undefined ? undefined : { step, href }
  }

  return (
    <article
      class={[surface({ tone: "subtle" }), layout.stack]}
      aria-labelledby={headingId(situation().id)}
    >
      <div class={layout.row}>
        <Badge tone={severityTones[situation().severity]}>
          {text.severities[situation().severity]}
        </Badge>
        <h3 id={headingId(situation().id)} tabindex="-1">
          {text.types[situation().type]}
        </h3>
      </div>
      <p class={layout.muted}>
        Detected {dayOf(situation().detectedAt)} · <Reference id={situation().subjectId} />
      </p>
      <Show when={suggestion()}>
        {(found) => <Suggestion step={found().step} href={found().href} />}
      </Show>
      <Show when={situation().ownerId === null} fallback={<p>Taken by you</p>}>
        <div class={layout.actionRow}>
          <Button
            type="button"
            disabled={props.busy}
            aria-describedby={headingId(situation().id)}
            onClick={() => props.onTake(situation().id)}
          >
            Take it
          </Button>
        </div>
      </Show>
    </article>
  )
}

/**
 * What the system detected and nobody has taken yet, with the next step it suggests. A suggestion
 * only opens a screen; the person decides there.
 */
export default function OpenSituations(props: { userId: string }) {
  const scope = useContext(ApiRuntime)
  const userId = untrack(() => props.userId)
  const query = createOpenSituationsQuery(scope, userId)

  // The button leaves once the situation is taken, so focus goes to the situation.
  const take = createTakeMutation(scope, userId, (id) =>
    document.getElementById(headingId(id))?.focus(),
  )

  const [all, setAll] = createSignal(false)

  return (
    <QueryBoundary label="situations" retry={() => reloaded(query.refetch())}>
      <Show when={query.data}>
        {(open) => (
          <section class={[surface(), layout.stack]} aria-labelledby="situations-heading">
            <h2 id="situations-heading">Situations</h2>
            <Show
              when={open().items.length > 0}
              fallback={<p role="status">No open situation is waiting for an owner.</p>}
            >
              <p role="status">
                {formatCount(open().items.length, "open situation", "open situations")}, most urgent
                first. A suggestion never runs on its own.
              </p>
              <Show when={open().limited}>
                <p>Only the {situationLimit} newest open situations were checked.</p>
              </Show>
              <For
                each={all() ? open().items : open().items.slice(0, shown)}
                keyed={(item) => item.situation.id}
              >
                {(item) => (
                  <SituationCard
                    item={item()}
                    busy={take.isPending}
                    onTake={(id) => {
                      if (!take.isPending) take.mutate(id)
                    }}
                  />
                )}
              </For>
              <Show when={!all() && open().items.length > shown}>
                <div class={layout.actionRow}>
                  <Button type="button" onClick={() => setAll(true)}>
                    Show all {open().items.length} situations
                  </Button>
                </div>
              </Show>
            </Show>
            <CommandFeedback
              error={take.error}
              messages={takeFailureMessages}
              pending={take.isPending}
              success={take.isSuccess}
              successMessage="The situation is yours."
              area="situations"
              reload={() => reloaded(query.refetch())}
              reset={() => take.reset()}
            />
          </section>
        )}
      </Show>
    </QueryBoundary>
  )
}
