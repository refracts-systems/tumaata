import type { ObjectType } from "../../module/mod.ts"
import { IdentityCapabilities } from "./capabilities.ts"

/** What this module keeps that others point at by name (ADR-0313). */
export const IdentityObjects: ReadonlyArray<ObjectType> = [
  {
    type: "identity.user_account",
    words: { id: "Akun pengguna", en: "User account" },
    read: IdentityCapabilities.userAccountRead,
  },
]
