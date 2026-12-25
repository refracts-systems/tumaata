import { Show } from "solid-js"
import { formDesigner as styles } from "../../ui/foundations/form-designer.ts"
import { Dialog, DialogCloseButton } from "../../ui/primitives/dialog.tsx"
import { useSpeech } from "./language.ts"
import type { Storage } from "./storage.ts"

/** What the simple and the advanced screen ask and say about saving. */

export interface AskedProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
}

export function PublishDialog(
  props: AskedProps & {
    readonly storage: Storage
    readonly blocked: boolean
    readonly checked: boolean
  },
) {
  const { t } = useSpeech()

  const reason = () => {
    if (props.blocked) return t("publishBlocked")

    return props.checked ? undefined : t("publishChecking")
  }

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t("publishAsk")}
      description={reason() ?? t("publishNote")}
      footer={
        <>
          <DialogCloseButton label={t("cancel")} />
          <Show when={reason() === undefined}>
            <DialogCloseButton
              label={t("publish")}
              variant="primary"
              onClick={() => void props.storage.publish()}
            />
          </Show>
        </>
      }
    />
  )
}

export function LeaveDialog(props: AskedProps & { readonly onLeave: () => void }) {
  const { t } = useSpeech()

  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t("leaveAsk")}
      description={t("leaveNote")}
      footer={
        <>
          <DialogCloseButton label={t("cancel")} />
          <DialogCloseButton label={t("leave")} variant="danger" onClick={props.onLeave} />
        </>
      }
    />
  )
}

/** The revision, whether it is saved, and what is published of it. */
export function StorageStatus(props: { readonly storage: Storage; readonly mayDesign: boolean }) {
  const { t } = useSpeech()

  const status = () => {
    if (!props.mayDesign) return t("viewOnly")

    if (props.storage.busy()) return t("saving")

    return props.storage.dirty() ? t("unsaved") : t("saved")
  }

  return (
    <p class={styles.barStatus} role="status">
      {t("revision")} {props.storage.kept().revision} · {status()} ·{" "}
      {props.storage.published() === null
        ? t("notPublished")
        : `${t("version")} ${props.storage.published()?.version}`}
    </p>
  )
}
