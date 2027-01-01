import { applicationEventsOf, eventName } from "../../framework/modules/authorization/mod.ts"
import { ErpModules } from "./modules.gen.ts"
import { objectTypes } from "./objects.ts"

const released = ErpModules.flatMap(({ events }) => [...events])

/** The events of every installed module and extension that applications may be told of (ADR-0312). */
export const applicationEvents = applicationEventsOf(released, objectTypes)

/** The same as the catalog has them, for whoever listens on their behalf. */
export const eventsForApplications = released.filter((event) =>
  applicationEvents.some(({ name }) => name === eventName(event)),
)
