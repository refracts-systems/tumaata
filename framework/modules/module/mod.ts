export {
  ActionCompensationSchema,
  ActionIdempotencySchema,
  CatalogStabilitySchema,
  CompatibilityRangeSchema,
  defineActionCatalogEntry,
  defineEventCatalogEntry,
} from "./src/catalog.ts"

export type {
  ActionCatalogEntry,
  ActionCompensation,
  ActionEffect,
  ActionIdempotency,
  ActionPrecondition,
  ActionTransactionSemantics,
  CatalogSchema,
  CatalogStability,
  CompatibilityRange,
  DomainActionCatalogEntry,
  DomainEventCatalogEntry,
  EventCatalogEntry,
  EventDeliveryExpectation,
  EventSensitivity,
} from "./src/catalog.ts"

export { defineModule, objectFailures, validateModuleRegistry } from "./src/manifest.ts"

export type {
  DocumentTemplatePoint,
  ExtensionRelease,
  Feature,
  ModuleManifest,
  ObjectType,
} from "./src/manifest.ts"

export { productVersion } from "./src/product-version.ts"
