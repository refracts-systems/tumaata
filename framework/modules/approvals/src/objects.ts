import type { ObjectType } from "../../module/mod.ts"
import { ApprovalCapabilities } from "./capabilities.ts"

/** What this module keeps that others point at by name (ADR-0313). */
export const ApprovalObjects: ReadonlyArray<ObjectType> = [
  {
    type: "approvals.request",
    words: { id: "Permintaan persetujuan", en: "Approval request" },
    read: ApprovalCapabilities.requestRead,
  },
]
