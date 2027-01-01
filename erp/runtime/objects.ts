import { ApprovalObjects } from "../../framework/modules/approvals/mod.ts"
import { AuthorizationObjects } from "../../framework/modules/authorization/mod.ts"
import { IdentityObjects } from "../../framework/modules/identity/mod.ts"
import type { ObjectType } from "../../framework/modules/module/mod.ts"
import { ErpModules } from "./modules.gen.ts"

/** Of the framework, whose modules have no manifest. */
export const frameworkObjects = [...ApprovalObjects, ...AuthorizationObjects, ...IdentityObjects]

/** Every kind of thing in the installed product, each under its one name (ADR-0313). */
export const objectTypes: ReadonlyArray<ObjectType> = [
  ...frameworkObjects,
  ...ErpModules.flatMap(({ objects = [] }) => [...objects]),
]
