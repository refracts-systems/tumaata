import { and, asc, count, eq } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import { customerGroups, customers } from "../../../../db/schema/sales.ts"
import {
  Database,
  type DatabaseFailure,
  isDatabaseConstraint,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
  reachingCommand,
  scopedCommand,
} from "../../../../framework/modules/authorization/mod.ts"
import { SalesCapabilities } from "./capabilities.ts"
import { CustomerGroupAlreadyExists, CustomerGroupNotFound, CustomerNotFound } from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())

export const CustomerGroupName = Schema.String.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(60),
  Schema.isTrimmed(),
)

export const CustomerGroup = Schema.Struct({ id: Uuid, tenantId: Uuid, name: CustomerGroupName })

export type CustomerGroup = Schema.Schema.Type<typeof CustomerGroup>

export const CustomerGroupSummary = Schema.Struct({
  ...CustomerGroup.fields,
  customerCount: Schema.Int,
})

/** The one group of a customer, or null. */
export const CustomerGroupMembership = Schema.Struct({
  customerId: Uuid,
  customerGroupId: Schema.NullOr(Uuid),
})

export type CustomerGroupMembership = Schema.Schema.Type<typeof CustomerGroupMembership>

const Scoped = { principal: Principal, tenantId: Uuid }

export const ListCustomerGroupsInput = Schema.Struct(Scoped)

export const GetCustomerGroupInput = Schema.Struct({ ...Scoped, customerGroupId: Uuid })

export const CreateCustomerGroupInput = Schema.Struct({ ...Scoped, name: CustomerGroupName })

export const RenameCustomerGroupInput = Schema.Struct({
  ...Scoped,
  customerGroupId: Uuid,
  name: CustomerGroupName,
})

export const GetGroupOfCustomerInput = Schema.Struct({ ...Scoped, customerId: Uuid })

export const AssignCustomerGroupInput = Schema.Struct({
  ...Scoped,
  ...CustomerGroupMembership.fields,
})

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** Groups of customers and the group each customer is in (SAL-GROUP-1). */
export interface CustomerGroupService {
  readonly listGroups: (
    input: Schema.Codec.Encoded<typeof ListCustomerGroupsInput>,
  ) => Effect.Effect<ReadonlyArray<Schema.Schema.Type<typeof CustomerGroupSummary>>, CommonFailure>
  readonly getGroup: (
    input: Schema.Codec.Encoded<typeof GetCustomerGroupInput>,
  ) => Effect.Effect<CustomerGroup, CustomerGroupNotFound | CommonFailure>
  readonly createGroup: (
    input: Schema.Codec.Encoded<typeof CreateCustomerGroupInput>,
  ) => Effect.Effect<CustomerGroup, CustomerGroupAlreadyExists | CommonFailure>
  readonly renameGroup: (
    input: Schema.Codec.Encoded<typeof RenameCustomerGroupInput>,
  ) => Effect.Effect<
    CustomerGroup,
    CustomerGroupAlreadyExists | CustomerGroupNotFound | CommonFailure
  >
  readonly getGroupOfCustomer: (
    input: Schema.Codec.Encoded<typeof GetGroupOfCustomerInput>,
  ) => Effect.Effect<CustomerGroupMembership, CustomerNotFound | CommonFailure>
  /** Puts a customer in one group, or in none with null. */
  readonly assignGroup: (
    input: Schema.Codec.Encoded<typeof AssignCustomerGroupInput>,
  ) => Effect.Effect<
    CustomerGroupMembership,
    CustomerNotFound | CustomerGroupNotFound | CommonFailure
  >
}

export const CustomerGroupService = Context.Service<CustomerGroupService>(
  "tumaata/CustomerGroupService",
)

const groupSelection = {
  id: customerGroups.id,
  tenantId: customerGroups.tenantId,
  name: customerGroups.name,
}

const makeCustomerGroupService = Effect.gen(function* () {
  const database = yield* Database
  const authorization = yield* AuthorizationService
  const authorized = scopedCommand(authorization)

  const nameTaken = (tenantId: string, name: string) => (error: DatabaseFailure) =>
    isDatabaseConstraint(error, "customer_groups_name_key")
      ? new CustomerGroupAlreadyExists({ tenantId, name })
      : error

  return {
    listGroups: Effect.fn("CustomerGroupService.listGroups")(function* (
      input: Schema.Codec.Encoded<typeof ListCustomerGroupsInput>,
    ) {
      const { tenantId } = yield* authorized(
        ListCustomerGroupsInput,
        SalesCapabilities.customerRead,
      )(input)

      return yield* database.query(
        (db) =>
          db
            .select({ ...groupSelection, customerCount: count(customers.id) })
            .from(customerGroups)
            .leftJoin(
              customers,
              and(
                eq(customers.tenantId, customerGroups.tenantId),
                eq(customers.customerGroupId, customerGroups.id),
              ),
            )
            .where(eq(customerGroups.tenantId, tenantId))
            .groupBy(customerGroups.id)
            .orderBy(asc(customerGroups.name)),
        "sales.customer_group.list",
      )
    }),
    getGroup: Effect.fn("CustomerGroupService.getGroup")(function* (
      input: Schema.Codec.Encoded<typeof GetCustomerGroupInput>,
    ) {
      const { tenantId, customerGroupId } = yield* authorized(
        GetCustomerGroupInput,
        SalesCapabilities.customerRead,
      )(input)

      const [group] = yield* database.query(
        (db) =>
          db
            .select(groupSelection)
            .from(customerGroups)
            .where(
              and(eq(customerGroups.tenantId, tenantId), eq(customerGroups.id, customerGroupId)),
            ),
        "sales.customer_group.get",
      )

      return group ?? (yield* Effect.fail(new CustomerGroupNotFound({ tenantId, customerGroupId })))
    }),
    createGroup: Effect.fn("CustomerGroupService.createGroup")(function* (
      input: Schema.Codec.Encoded<typeof CreateCustomerGroupInput>,
    ) {
      const { tenantId, name } = yield* authorized(
        CreateCustomerGroupInput,
        SalesCapabilities.customerGroupConfigure,
      )(input)

      const rows = yield* database
        .query(
          (db) => db.insert(customerGroups).values({ tenantId, name }).returning(groupSelection),
          "sales.customer_group.create",
        )
        .pipe(Effect.mapError(nameTaken(tenantId, name)))

      return rows[0]!
    }),
    renameGroup: Effect.fn("CustomerGroupService.renameGroup")(function* (
      input: Schema.Codec.Encoded<typeof RenameCustomerGroupInput>,
    ) {
      const { tenantId, customerGroupId, name } = yield* authorized(
        RenameCustomerGroupInput,
        SalesCapabilities.customerGroupConfigure,
      )(input)

      const [group] = yield* database
        .query(
          (db) =>
            db
              .update(customerGroups)
              .set({ name, updatedAt: new Date() })
              .where(
                and(eq(customerGroups.tenantId, tenantId), eq(customerGroups.id, customerGroupId)),
              )
              .returning(groupSelection),
          "sales.customer_group.rename",
        )
        .pipe(Effect.mapError(nameTaken(tenantId, name)))

      return group ?? (yield* Effect.fail(new CustomerGroupNotFound({ tenantId, customerGroupId })))
    }),
    getGroupOfCustomer: Effect.fn("CustomerGroupService.getGroupOfCustomer")(function* (
      input: Schema.Codec.Encoded<typeof GetGroupOfCustomerInput>,
    ) {
      const { decoded, require } = yield* reachingCommand(authorization)(
        GetGroupOfCustomerInput,
        SalesCapabilities.customerRead,
      )(input)

      const { tenantId, customerId } = decoded

      const [customer] = yield* database.query(
        (db) =>
          db
            .select({
              membership: { customerId: customers.id, customerGroupId: customers.customerGroupId },
              legalEntityId: customers.legalEntityId,
            })
            .from(customers)
            .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId))),
        "sales.customer.group",
      )

      if (customer === undefined) {
        return yield* Effect.fail(new CustomerNotFound({ tenantId, customerId }))
      }

      yield* require(customer.legalEntityId)

      return customer.membership
    }),
    assignGroup: Effect.fn("CustomerGroupService.assignGroup")(function* (
      input: Schema.Codec.Encoded<typeof AssignCustomerGroupInput>,
    ) {
      const { tenantId, customerId, customerGroupId } = yield* authorized(
        AssignCustomerGroupInput,
        SalesCapabilities.customerGroupConfigure,
      )(input)

      const [customer] = yield* database
        .query(
          (db) =>
            db
              .update(customers)
              .set({ customerGroupId, updatedAt: new Date() })
              .where(and(eq(customers.tenantId, tenantId), eq(customers.id, customerId)))
              .returning({
                customerId: customers.id,
                customerGroupId: customers.customerGroupId,
              }),
          "sales.customer.assign_group",
        )
        .pipe(
          Effect.mapError((error) =>
            customerGroupId !== null &&
            isDatabaseConstraint(error, "customers_customer_group_fkey", "23503")
              ? new CustomerGroupNotFound({ tenantId, customerGroupId })
              : error,
          ),
        )

      return customer ?? (yield* Effect.fail(new CustomerNotFound({ tenantId, customerId })))
    }),
  } satisfies CustomerGroupService
})

export const CustomerGroupsLive = Layer.effect(CustomerGroupService, makeCustomerGroupService)
