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

export { defineModule, validateModuleRegistry } from "./src/manifest.ts"

export type {
  DocumentTemplatePoint,
  ExtensionRelease,
  Feature,
  ModuleManifest,
} from "./src/manifest.ts"

export { productVersion } from "./src/product-version.ts"
