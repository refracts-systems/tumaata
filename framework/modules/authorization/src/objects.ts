import type { ObjectType } from "../../module/mod.ts"
import { AuthorizationCapabilities } from "./capabilities.ts"

/** What this module keeps that others point at by name (ADR-0313). */
export const AuthorizationObjects: ReadonlyArray<ObjectType> = [
  {
    type: "authorization.access_request",
    words: { id: "Permintaan akses", en: "Access request" },
    read: AuthorizationCapabilities.roleAssign,
  },
  {
    type: "authorization.access_review",
    words: { id: "Tinjauan akses", en: "Access review" },
    read: AuthorizationCapabilities.accessReviewOpen,
  },
  {
    type: "authorization.access_reviews",
    words: { id: "Jadwal tinjauan akses", en: "Schedule of access reviews" },
    read: AuthorizationCapabilities.accessReviewOpen,
  },
  {
    type: "authorization.duty_exception",
    words: { id: "Pengecualian pemisahan tugas", en: "Duty exception" },
    read: AuthorizationCapabilities.dutyRuleRead,
  },
  {
    type: "authorization.emergency_access",
    words: { id: "Akses darurat", en: "Emergency access" },
    read: AuthorizationCapabilities.emergencyReview,
  },
  {
    type: "authorization.emergency_sign_in",
    words: { id: "Masuk darurat", en: "Emergency sign-in" },
    read: AuthorizationCapabilities.emergencySignInReview,
  },
  {
    type: "authorization.sign_in_history",
    words: { id: "Riwayat masuk", en: "Sign-in history" },
    read: AuthorizationCapabilities.signInHistoryRead,
  },
  {
    type: "authorization.upkeep_check",
    words: { id: "Pemeriksaan perawatan", en: "Upkeep check" },
    read: AuthorizationCapabilities.upkeepRead,
  },
]
