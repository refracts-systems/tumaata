import { sql } from "drizzle-orm"
import {
  boolean,
  check,
  customType,
  date,
  index,
  foreignKey,
  integer,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core"

import { tenants } from "./auth.ts"
import { createdAt, id, updatedAt } from "./common.ts"
import { userAccounts } from "./identity.ts"

export const partySchema = pgSchema("party")
export const partyKind = partySchema.enum("party_kind", ["person", "organization"])

export const partyRole = partySchema.enum("party_role", [
  "customer",
  "supplier",
  "employee",
  "partner",
])

export const parties = partySchema.table(
  "parties",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    kind: partyKind("kind").notNull(),
    name: text("name").notNull(),
    // How the party wants its documents (ADR-0186); null leaves it to the document's own settings.
    documentLanguage: text("document_language", { enum: ["id", "en"] }),
    sendChannel: text("send_channel", { enum: ["print", "email", "both"] }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("parties_tenant_id_id_key").on(table.tenantId, table.id),
    // How a name is searched: by the start of its words (ADR-0201).
    index("parties_search_idx").using("gin", sql`system.search_vector(${table.name})`),
    check("parties_document_language_check", sql`${table.documentLanguage} in ('id', 'en')`),
    check("parties_send_channel_check", sql`${table.sendChannel} in ('print', 'email', 'both')`),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "parties_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

export const partyRepresentations = partySchema.table(
  "party_representations",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    userAccountId: uuid("user_account_id").notNull(),
    partyId: uuid("party_id").notNull(),
    kind: text("kind").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("party_representations_tenant_id_id_key").on(table.tenantId, table.id),
    unique("party_representations_tenant_user_account_party_kind_key").on(
      table.tenantId,
      table.userAccountId,
      table.partyId,
      table.kind,
    ),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "party_representations_tenant_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.userAccountId],
      foreignColumns: [userAccounts.id],
      name: "party_representations_user_account_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "party_representations_party_fkey",
    }).onDelete("cascade"),
    check("party_representations_kind_check", sql`${table.kind} ~ '[^[:space:]]'`),
  ],
)

export const legalEntities = partySchema.table(
  "legal_entities",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    organizationPartyId: uuid("organization_party_id").notNull(),
    /** The clock its days are read by (ADR-0192); null follows the tenant's time zone. */
    timeZone: text("time_zone"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("legal_entities_tenant_id_id_key").on(table.tenantId, table.id),
    unique("legal_entities_tenant_organization_party_key").on(
      table.tenantId,
      table.organizationPartyId,
    ),
    foreignKey({
      columns: [table.tenantId, table.organizationPartyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "legal_entities_tenant_organization_party_fkey",
    }),
  ],
)

/** The color of the printed documents of a legal entity from that moment on (ADR-0271); rows are only added. */
export const legalEntityDocumentColors = partySchema.table(
  "legal_entity_document_colors",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    /** Null gives the color back to each form. */
    color: text("color"),
    setBy: text("set_by").notNull(),
    setAt: timestamp("set_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("legal_entity_document_colors_latest_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.setAt,
    ),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "legal_entity_document_colors_entity_fkey",
    }),
    check("legal_entity_document_colors_color_check", sql`${table.color} ~ '^#[0-9a-f]{6}$'`),
    check("legal_entity_document_colors_set_by_check", sql`${table.setBy} ~ '[^[:space:]]'`),
  ],
)

/** A place of business with the number an authority gave it (ADR-0205). Only its end is ever added. */
export const registeredPlaces = partySchema.table(
  "registered_places",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    partyId: uuid("party_id").notNull(),
    scheme: text("scheme").notNull(),
    value: text("value").notNull(),
    name: text("name").notNull(),
    validFrom: date("valid_from").notNull(),
    validUntil: date("valid_until"),
    recordedBy: text("recorded_by").notNull(),
    endedBy: text("ended_by"),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (table) => [
    unique("registered_places_tenant_key").on(table.tenantId, table.id),
    // An authority gives a number to one place only.
    unique("registered_places_number_key").on(table.tenantId, table.scheme, table.value),
    index("registered_places_party_idx").on(table.tenantId, table.partyId),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "registered_places_party_fkey",
    }),
    check(
      "registered_places_text_check",
      sql`${table.scheme} ~ '^[A-Z][A-Z0-9_-]*$' and ${table.value} ~ '^\\S(.*\\S)?$' and ${table.name} ~ '\\S' and ${table.recordedBy} ~ '\\S'`,
    ),
    check(
      "registered_places_end_check",
      sql`(${table.validUntil} is null) = (${table.endedBy} is null) and (${table.validUntil} is null) = (${table.endedAt} is null) and ${table.validUntil} >= ${table.validFrom}`,
    ),
  ],
)

export const branches = partySchema.table(
  "branches",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    name: text("name").notNull(),
    timezone: text("timezone"),
    localTaxRegistration: text("local_tax_registration"),
    dedicatedJournalCode: text("dedicated_journal_code"),
    /** The registered place it works from, always one of its own legal entity (ADR-0205). */
    placeId: uuid("place_id"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("branches_tenant_id_id_key").on(table.tenantId, table.id),
    unique("branches_tenant_legal_entity_name_key").on(
      table.tenantId,
      table.legalEntityId,
      table.name,
    ),
    unique("branches_tenant_legal_entity_id_key").on(table.tenantId, table.legalEntityId, table.id),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "branches_tenant_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.placeId],
      foreignColumns: [registeredPlaces.tenantId, registeredPlaces.id],
      name: "branches_place_fkey",
    }),
    index("branches_place_idx").on(table.tenantId, table.placeId),
  ],
)

export const partyRoles = partySchema.table(
  "party_roles",
  {
    tenantId: uuid("tenant_id").notNull(),
    partyId: uuid("party_id").notNull(),
    role: partyRole("role").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.partyId, table.role] }),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "party_roles_tenant_party_fkey",
    }).onDelete("cascade"),
  ],
)

export const partyRelationships = partySchema.table(
  "party_relationships",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    partyId: uuid("party_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    kind: partyRole("kind").notNull(),
    active: boolean("active").notNull().default(true),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("party_relationships_tenant_id_id_key").on(table.tenantId, table.id),
    unique("party_relationships_tenant_party_legal_entity_kind_key").on(
      table.tenantId,
      table.partyId,
      table.legalEntityId,
      table.kind,
    ),
    // The parties that a legal entity has in one role, such as its suppliers.
    index("party_relationships_list_idx").on(
      table.tenantId,
      table.legalEntityId,
      table.kind,
      table.partyId,
    ),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "party_relationships_tenant_party_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "party_relationships_tenant_legal_entity_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.partyId, table.kind],
      foreignColumns: [partyRoles.tenantId, partyRoles.partyId, partyRoles.role],
      name: "party_relationships_tenant_party_role_fkey",
    }).onDelete("cascade"),
  ],
)

export const relatedPartyPaths = partySchema
  .view("related_party_paths", {
    tenantId: uuid("tenant_id").notNull(),
    sourcePartyId: uuid("source_party_id").notNull(),
    targetPartyId: uuid("target_party_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    relationshipId: uuid("relationship_id").notNull(),
    relationshipKind: partyRole("relationship_kind").notNull(),
    depth: integer("depth").notNull(),
  })
  .existing()

export const partyIdentifiers = partySchema.table(
  "party_identifiers",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    partyId: uuid("party_id").notNull(),
    provider: text("provider").notNull(),
    scheme: text("scheme").notNull(),
    scope: text("scope").notNull(),
    legalEntityId: uuid("legal_entity_id"),
    value: text("value").notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    uniqueIndex("party_identifiers_tenant_provider_scope_value_uq")
      .on(table.tenantId, table.provider, table.scheme, table.scope, table.value)
      .where(sql`${table.legalEntityId} is null`),
    uniqueIndex("party_identifiers_tenant_provider_entity_scope_value_uq")
      .on(
        table.tenantId,
        table.provider,
        table.legalEntityId,
        table.scheme,
        table.scope,
        table.value,
      )
      .where(sql`${table.legalEntityId} is not null`),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "party_identifiers_tenant_party_fkey",
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "party_identifiers_tenant_legal_entity_fkey",
    }).onDelete("cascade"),
    check(
      "party_identifiers_provider_check",
      sql`${table.provider} <> '' and ${table.provider} = upper(trim(${table.provider}))`,
    ),
    check(
      "party_identifiers_scheme_check",
      sql`${table.scheme} <> '' and ${table.scheme} = upper(trim(${table.scheme}))`,
    ),
    check(
      "party_identifiers_scope_check",
      sql`${table.scope} <> '' and ${table.scope} = trim(${table.scope})`,
    ),
    check(
      "party_identifiers_value_check",
      sql`${table.value} <> '' and ${table.value} = trim(${table.value})`,
    ),
  ],
)

export const addressPurpose = partySchema.enum("address_purpose", [
  "billing",
  "shipping",
  "registered",
])

/** Postal addresses of a party; at most one primary address per purpose. */
export const partyAddresses = partySchema.table(
  "party_addresses",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    partyId: uuid("party_id").notNull(),
    purpose: addressPurpose("purpose").notNull(),
    line1: text("line1").notNull(),
    line2: text("line2"),
    city: text("city").notNull(),
    region: text("region"),
    postalCode: text("postal_code"),
    countryCode: text("country_code").notNull(),
    primary: boolean("is_primary").notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("party_addresses_tenant_id_id_key").on(table.tenantId, table.id),
    uniqueIndex("party_addresses_primary_purpose_key")
      .on(table.tenantId, table.partyId, table.purpose)
      .where(sql`${table.primary}`),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "party_addresses_party_fkey",
    }).onDelete("cascade"),
    check("party_addresses_country_code_check", sql`${table.countryCode} ~ '^[A-Z]{2}$'`),
    check(
      "party_addresses_text_check",
      sql`${table.line1} = btrim(${table.line1}) and ${table.line1} ~ '[^[:space:]]' and
      ${table.city} = btrim(${table.city}) and ${table.city} ~ '[^[:space:]]'`,
    ),
  ],
)

/** Contact persons of a party. */
export const partyContacts = partySchema.table(
  "party_contacts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    partyId: uuid("party_id").notNull(),
    name: text("name").notNull(),
    jobTitle: text("job_title"),
    email: text("email"),
    phone: text("phone"),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    unique("party_contacts_tenant_id_id_key").on(table.tenantId, table.id),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "party_contacts_party_fkey",
    }).onDelete("cascade"),
    // Who writes from an address (ADR-0317).
    index("party_contacts_email_idx")
      .on(table.tenantId, table.email)
      .where(sql`${table.email} is not null`),
    check(
      "party_contacts_name_check",
      sql`${table.name} = btrim(${table.name}) and ${table.name} ~ '[^[:space:]]'`,
    ),
    check(
      "party_contacts_email_check",
      sql`${table.email} is null or ${table.email} = lower(btrim(${table.email}))`,
    ),
  ],
)

/** Bank accounts a party pays from or is paid into. */
export const partyBankAccounts = partySchema.table(
  "party_bank_accounts",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    partyId: uuid("party_id").notNull(),
    bankName: text("bank_name").notNull(),
    accountNumber: text("account_number").notNull(),
    accountHolder: text("account_holder").notNull(),
    currency: text("currency").notNull(),
    /** Null when it was entered before tumaata kept who did (ADR-0199). */
    createdBy: text("created_by"),
    /** A second person who compared the account with what the party sent; the paying module asks for it. */
    confirmedBy: text("confirmed_by"),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (table) => [
    check(
      "party_bank_accounts_confirmation_check",
      sql`(${table.confirmedBy} is null) = (${table.confirmedAt} is null) and ${table.confirmedBy} <> ${table.createdBy}`,
    ),
    unique("party_bank_accounts_tenant_id_id_key").on(table.tenantId, table.id),
    unique("party_bank_accounts_party_bank_number_key").on(
      table.tenantId,
      table.partyId,
      table.bankName,
      table.accountNumber,
    ),
    foreignKey({
      columns: [table.tenantId, table.partyId],
      foreignColumns: [parties.tenantId, parties.id],
      name: "party_bank_accounts_party_fkey",
    }).onDelete("cascade"),
    check("party_bank_accounts_currency_check", sql`${table.currency} ~ '^[A-Z]{3}$'`),
    check(
      "party_bank_accounts_number_check",
      sql`${table.accountNumber} ~ '^[A-Za-z0-9 -]+$' and ${table.accountNumber} = btrim(${table.accountNumber})`,
    ),
  ],
)

/** The ltree type of PostgreSQL, for the path of a strict hierarchy (ADR-0005, ADR-0130). */
const ltree = customType<{ data: string }>({ dataType: () => "ltree" })

export const orgUnitKind = partySchema.enum("org_unit_kind", ["group", "business_unit"])

/**
 * A node of the organization tree above legal entities (ADR-0130). It only selects legal entities
 * for reads; commands never run in a unit. The path is kept by a trigger, so it is never written.
 */
export const orgUnits = partySchema.table(
  "org_units",
  {
    id: id(),
    tenantId: uuid("tenant_id").notNull(),
    kind: orgUnitKind("kind").notNull(),
    name: text("name").notNull(),
    parentId: uuid("parent_id"),
    path: ltree("path")
      .notNull()
      .default(sql`''::ltree`),
    // The currency of a root group, inherited by the units under it.
    currency: text("currency"),
    createdAt: createdAt(),
  },
  (table) => [
    unique("org_units_tenant_id_id_key").on(table.tenantId, table.id),
    index("org_units_tenant_path_idx").on(table.tenantId, table.path),
    check("org_units_name_check", sql`${table.name} ~ '[^[:space:]]'`),
    check(
      "org_units_root_check",
      sql`(${table.parentId} is null and ${table.kind} = 'group' and ${table.currency} ~ '^[A-Z]{3}$') or
      (${table.parentId} is not null and ${table.currency} is null)`,
    ),
    foreignKey({
      columns: [table.tenantId, table.parentId],
      foreignColumns: [table.tenantId, table.id],
      name: "org_units_parent_fkey",
    }),
    foreignKey({
      columns: [table.tenantId],
      foreignColumns: [tenants.id],
      name: "org_units_tenant_id_fkey",
    }).onDelete("cascade"),
  ],
)

/** A legal entity belongs to at most one unit. */
export const orgUnitMembers = partySchema.table(
  "org_unit_members",
  {
    tenantId: uuid("tenant_id").notNull(),
    legalEntityId: uuid("legal_entity_id").notNull(),
    unitId: uuid("unit_id").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.tenantId, table.legalEntityId] }),
    foreignKey({
      columns: [table.tenantId, table.legalEntityId],
      foreignColumns: [legalEntities.tenantId, legalEntities.id],
      name: "org_unit_members_legal_entity_fkey",
    }),
    foreignKey({
      columns: [table.tenantId, table.unitId],
      foreignColumns: [orgUnits.tenantId, orgUnits.id],
      name: "org_unit_members_unit_fkey",
    }),
  ],
)
