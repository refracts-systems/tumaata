import * as Result from "effect/Result"
import * as Schema from "effect/Schema"
import { createSignal, Show } from "solid-js"
import {
  type FormDraft,
  levelOf,
  readDraft,
} from "../../../../../framework/foundation/document-template/mod.ts"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Button } from "../../ui/primitives/button.tsx"
import { Dialog, DialogCloseButton } from "../../ui/primitives/dialog.tsx"
import { AreaField } from "./controls.tsx"
import type { AskedProps } from "./dialogs.tsx"
import { useSpeech } from "./language.ts"

/**
 * The whole form as text (ADR-0238): one place where a program that works on the screen, or a person
 * who asked one for help, reads the form and puts a changed one back.
 */

interface SourceProps extends AskedProps {
  readonly draft: FormDraft
  readonly mayDesign: boolean
  readonly onApply: (draft: FormDraft) => void
}

const parse = Schema.decodeUnknownResult(Schema.fromJsonString(Schema.Json))

/** The form in the text, or why it cannot take the place of the one that is open. */
const formIn = (text: string, open: FormDraft): Result.Result<FormDraft, string> => {
  const read = parse(text).pipe(
    Result.mapError(({ message }) => message),
    Result.flatMap((value) => Result.mapError(readDraft(value), ({ detail }) => detail)),
  )

  return Result.flatMap(read, (draft) => {
    if (levelOf(draft) !== levelOf(open)) return Result.fail("level")

    return draft.contract.type === open.contract.type
      ? Result.succeed(draft)
      : Result.fail("contract")
  })
}

const known = new Map([
  ["level", "levelFixed"],
  ["contract", "importFailed"],
] as const)

export function SourceDialog(props: SourceProps) {
  const { t } = useSpeech()
  const [text, setText] = createSignal<string | null>(null)
  const [refusal, setRefusal] = createSignal<string | null>(null)
  const shown = () => text() ?? JSON.stringify(props.draft, undefined, 2)

  const turn = (open: boolean) => {
    setText(null)
    setRefusal(null)
    props.onOpenChange(open)
  }

  const apply = () => {
    const form = formIn(shown(), props.draft)

    if (Result.isFailure(form)) {
      setRefusal(form.failure)

      return
    }

    props.onApply(form.success)
    turn(false)
  }

  const reason = (why: string) => {
    const word = [...known].find(([kind]) => kind === why)?.[1]

    return word === undefined ? why : t(word)
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={turn}
      title={t("formSource")}
      description={t("formSourceNote")}
      footer={
        <>
          <DialogCloseButton label={t("cancel")} />
          <Show when={props.mayDesign}>
            <Button variant="primary" onClick={apply}>
              {t("apply")}
            </Button>
          </Show>
        </>
      }
    >
      <AreaField label={t("formSource")} rows={16} code value={shown()} onChange={setText} />
      <Show when={refusal()}>
        {(why) => (
          <p role="alert" class={styles.refusal}>
            {reason(why())}
          </p>
        )}
      </Show>
    </Dialog>
  )
}
