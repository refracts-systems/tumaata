import type { JSX } from "@solidjs/web"
import { createSignal, For, onSettled, Show, snapshot, useContext } from "solid-js"
import type { RenderProblem } from "../../../../../framework/platform/document-engine/mod.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { Dialog } from "../../ui/primitives/dialog.tsx"
import { failureMessage } from "../api.ts"
import { ApiRuntime } from "../runtime.ts"
import { EngineUnavailable, openEngine, PrintRefused } from "./client.ts"
import { PdfView } from "./pdf-view.tsx"
import { jobOf, type PrintedForm } from "./printed-form.ts"

const reasons: Record<RenderProblem["kind"], string> = {
  overflow: "Some content is taller than the frame the form gives it.",
  outside_page: "Some content leaves the page.",
  missing_glyph: "The font of the form has no shape for a character.",
  barcode: "A value does not fit the barcode the form draws it in.",
  engine: "The form could not be laid out.",
}

type Outcome =
  | { readonly kind: "waiting" }
  | { readonly kind: "ready"; readonly pdf: Uint8Array<ArrayBuffer> }
  /** No layout of the document's owner names a form. */
  | { readonly kind: "formless" }
  | { readonly kind: "refused"; readonly problems: ReadonlyArray<RenderProblem> }
  | { readonly kind: "failed"; readonly reason: string }

const outcomeOf = <Failure,>(error: Failure): Outcome => {
  if (error instanceof PrintRefused) return { kind: "refused", problems: error.problems }

  return {
    kind: "failed",
    reason:
      error instanceof EngineUnavailable
        ? "The print engine could not start. Check the connection and try again."
        : failureMessage(error),
  }
}

const refusalText = ({ kind, detail }: RenderProblem) =>
  detail === "" ? reasons[kind] : `${reasons[kind]} (${detail})`

/** Opens the document as the PDF its tenant's form makes, to look at, print, or save. */
export function PrintDialog(props: {
  readonly label: string
  readonly title: string
  /** Without its extension. */
  readonly fileName: string
  readonly documentType: string
  /** Asked again each time the dialog opens, so an owner can record each copy. */
  readonly load: () => Promise<PrintedForm | null>
  /** What to say when the document has no form. */
  readonly formless?: JSX.Element
}) {
  const scope = useContext(ApiRuntime)
  const engine = openEngine()
  const [open, setOpen] = createSignal(false)
  const [outcome, setOutcome] = createSignal<Outcome>({ kind: "waiting" })
  let turn = 0

  onSettled(() => engine.close)

  const make = async (): Promise<Outcome> => {
    const form = await props.load()

    if (form === null) return { kind: "formless" }

    // A form from the query cache is a store, which cannot be sent to the engine's thread.
    const job = await jobOf(scope, props.documentType, snapshot(form))

    return { kind: "ready", pdf: await engine.pdf(job) }
  }

  const show = async () => {
    const mine = ++turn
    setOutcome({ kind: "waiting" })
    setOpen(true)
    const made = await make().catch(outcomeOf)

    // An answer for a dialog that was opened again since belongs to nobody.
    if (mine === turn) setOutcome(made)
  }

  const as = <Kind extends Outcome["kind"]>(kind: Kind) => {
    const now = outcome()

    // SAFETY: the discriminant was just compared, which TypeScript does not carry to the generic.
    return now.kind === kind ? (now as Extract<Outcome, { kind: Kind }>) : undefined
  }

  return (
    <>
      <Button type="button" onClick={() => void show()}>
        {props.label}
      </Button>
      <Dialog
        wide={as("ready") !== undefined}
        title={props.title}
        open={open()}
        onOpenChange={setOpen}
      >
        <Show when={as("waiting")}>
          <p role="status" aria-busy="true">
            Laying out the document…
          </p>
        </Show>
        <Show when={as("ready")}>
          {(ready) => (
            <PdfView
              pdf={ready().pdf}
              title={props.title}
              download="Download PDF"
              noViewer="This browser does not show PDF files in a page. Download the file to open or print it."
              fileName={`${props.fileName}.pdf`}
            />
          )}
        </Show>
        <Show when={as("formless")}>{props.formless}</Show>
        <Show when={as("refused")}>
          {(refused) => (
            <div role="alert">
              <p>
                This document was not printed, because its form would lose part of it. Correct the
                form and publish it again.
              </p>
              <ul>
                <For each={refused().problems}>{(problem) => <li>{refusalText(problem)}</li>}</For>
              </ul>
            </div>
          )}
        </Show>
        <Show when={as("failed")}>
          {(failed) => (
            <>
              <p role="alert">{failed().reason}</p>
              <div>
                <Button type="button" onClick={() => void show()}>
                  Try again
                </Button>
              </div>
            </>
          )}
        </Show>
      </Dialog>
    </>
  )
}
