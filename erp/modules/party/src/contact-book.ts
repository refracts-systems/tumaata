import type { CapabilityType } from "../../../../framework/modules/authorization/mod.ts"
import { and, asc, eq, inArray, isNull } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Effect from "effect/Effect"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  parties,
  partyAddresses,
  partyBankAccounts,
  partyContacts,
} from "../../../../db/schema/party.ts"
import {
  Database,
  type DatabaseFailure,
  isDatabaseConstraint,
  uuidv7,
} from "../../../../framework/foundation/mod.ts"
import { Principal } from "../../../../framework/modules/auth/mod.ts"
import {
  type AuthorizationDenied,
  AuthorizationService,
} from "../../../../framework/modules/authorization/mod.ts"
import { PartyCapabilities } from "./capabilities.ts"
import {
  PartyBankAccountAlreadyExists,
  PartyBankAccountEnteredBySelf,
  PartyBankAccountNotFound,
  PartyNotFound,
  PartyPrimaryAddressExists,
} from "./errors.ts"

const Uuid = Schema.String.check(Schema.isUUID())

const Text = Schema.String.check(
  Schema.makeFilter((value) => /\S/.test(value) && value === value.trim() && value.length <= 256, {
    expected: "a trimmed nonblank text of at most 256 characters",
  }),
)

const Email = Schema.String.check(
  Schema.makeFilter((value) => /^[^\s@]+@[^\s@]+$/.test(value) && value === value.toLowerCase(), {
    expected: "a lowercase email address",
  }),
)

export const AddressPurpose = Schema.Literals(["billing", "shipping", "registered"])

export const PartyAddress = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  partyId: Uuid,
  purpose: AddressPurpose,
  line1: Text,
  line2: Schema.NullOr(Text),
  city: Text,
  region: Schema.NullOr(Text),
  postalCode: Schema.NullOr(Text),
  countryCode: Schema.String.check(Schema.isPattern(/^[A-Z]{2}$/)),
  primary: Schema.Boolean,
})

export type PartyAddress = Schema.Schema.Type<typeof PartyAddress>

export const PartyContact = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  partyId: Uuid,
  name: Text,
  jobTitle: Schema.NullOr(Text),
  email: Schema.NullOr(Email),
  phone: Schema.NullOr(Text),
})

export type PartyContact = Schema.Schema.Type<typeof PartyContact>

export const PartyBankAccount = Schema.Struct({
  id: Uuid,
  tenantId: Uuid,
  partyId: Uuid,
  bankName: Text,
  accountNumber: Schema.String.check(
    Schema.isPattern(/^[A-Za-z0-9](?:[A-Za-z0-9 -]*[A-Za-z0-9])?$/),
  ),
  accountHolder: Text,
  currency: Schema.String.check(Schema.isPattern(/^[A-Z]{3}$/)),
  /** Null when it was entered before tumaata kept who did. */
  createdBy: Schema.NullOr(Schema.String),
  createdAt: Schema.String,
  /** The second person who compared it with what the party sent, and when. */
  confirmedBy: Schema.NullOr(Schema.String),
  confirmedAt: Schema.NullOr(Schema.String),
})

export type PartyBankAccount = Schema.Schema.Type<typeof PartyBankAccount>

/** The languages a document can be written in. */
export const DocumentLanguage = Schema.Literals(["id", "en"])

/** How a document reaches the party. */
export const SendChannel = Schema.Literals(["print", "email", "both"])

/** How a party wants its documents; null leaves it to the document's own settings (ADR-0186). */
export const PartyDocumentPreferences = Schema.Struct({
  documentLanguage: Schema.NullOr(DocumentLanguage),
  sendChannel: Schema.NullOr(SendChannel),
})

export type PartyDocumentPreferences = Schema.Schema.Type<typeof PartyDocumentPreferences>

export const PartyContactBook = Schema.Struct({
  partyId: Uuid,
  addresses: Schema.Array(PartyAddress),
  contacts: Schema.Array(PartyContact),
  bankAccounts: Schema.Array(PartyBankAccount),
  preferences: PartyDocumentPreferences,
})

export type PartyContactBook = Schema.Schema.Type<typeof PartyContactBook>

const PartyScope = { principal: Principal, tenantId: Uuid, partyId: Uuid }

export const AddPartyAddressInput = Schema.Struct({
  ...PartyScope,
  purpose: AddressPurpose,
  line1: Text,
  line2: Schema.optionalKey(Text),
  city: Text,
  region: Schema.optionalKey(Text),
  postalCode: Schema.optionalKey(Text),
  countryCode: PartyAddress.fields.countryCode,
  /** A primary address replaces the previous primary address for the same purpose. */
  primary: Schema.optionalKey(Schema.Boolean),
  /** Fails with `PartyPrimaryAddressExists` instead of replacing a primary address. */
  keepPrimary: Schema.optionalKey(Schema.Boolean),
})

export const ListPrimaryAddressesInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  partyIds: Schema.Array(Uuid).check(Schema.isMaxLength(2_000)),
})

export const AddPartyContactInput = Schema.Struct({
  ...PartyScope,
  name: Text,
  jobTitle: Schema.optionalKey(Text),
  email: Schema.optionalKey(Email),
  phone: Schema.optionalKey(Text),
})

export const AddPartyBankAccountInput = Schema.Struct({
  ...PartyScope,
  bankName: Text,
  accountNumber: PartyBankAccount.fields.accountNumber,
  accountHolder: Text,
  currency: PartyBankAccount.fields.currency,
})

export const ConfirmPartyBankAccountInput = Schema.Struct({ ...PartyScope, bankAccountId: Uuid })

export const ListPartyBankAccountsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  partyIds: Schema.Array(Uuid).check(Schema.isMaxLength(2_000)),
})

/** The most contacts that one address answers with. */
const maxContactsOfEmail = 20

export const FindPartyContactsInput = Schema.Struct({
  principal: Principal,
  tenantId: Uuid,
  email: Email,
})

/** The contacts with one address, and whether there are more than these. */
export const FoundPartyContacts = Schema.Struct({
  contacts: Schema.Array(
    Schema.Struct({
      id: Uuid,
      name: Text,
      jobTitle: Schema.NullOr(Text),
      partyId: Uuid,
      partyName: Schema.String,
    }),
  ),
  more: Schema.Boolean,
})

type FoundContact = Schema.Schema.Type<typeof FoundPartyContacts>["contacts"][number]

export const GetPartyContactBookInput = Schema.Struct(PartyScope)

/** Replaces both preferences. */
export const SetDocumentPreferencesInput = Schema.Struct({
  ...PartyScope,
  ...PartyDocumentPreferences.fields,
})

type AddAddressCommand = Omit<Schema.Schema.Type<typeof AddPartyAddressInput>, "principal">

type AddContactCommand = Omit<Schema.Schema.Type<typeof AddPartyContactInput>, "principal">

type AddBankAccountCommand = Omit<
  Schema.Schema.Type<typeof AddPartyBankAccountInput>,
  "principal"
> & { readonly createdBy: string }

type ConfirmBankAccountCommand = Omit<
  Schema.Schema.Type<typeof ConfirmPartyBankAccountInput>,
  "principal"
> & { readonly confirmedBy: string }

type ConfirmFailure = PartyBankAccountNotFound | PartyBankAccountEnteredBySelf

type SetPreferencesCommand = Omit<
  Schema.Schema.Type<typeof SetDocumentPreferencesInput>,
  "principal"
>

type PrimaryAddress = Pick<PartyAddress, "partyId" | "purpose">

type CommonFailure = AuthorizationDenied | DatabaseFailure | Schema.SchemaError

/** Addresses, contact persons, and bank accounts of a party (parity plan Phase 4). */
export interface PartyContactService {
  readonly addAddress: (
    input: Schema.Codec.Encoded<typeof AddPartyAddressInput>,
  ) => Effect.Effect<PartyAddress, PartyNotFound | PartyPrimaryAddressExists | CommonFailure>
  /** For which purposes the given parties have a primary address. */
  readonly listPrimaryAddresses: (
    input: Schema.Codec.Encoded<typeof ListPrimaryAddressesInput>,
  ) => Effect.Effect<ReadonlyArray<PrimaryAddress>, CommonFailure>
  readonly addContact: (
    input: Schema.Codec.Encoded<typeof AddPartyContactInput>,
  ) => Effect.Effect<PartyContact, PartyNotFound | CommonFailure>
  readonly addBankAccount: (
    input: Schema.Codec.Encoded<typeof AddPartyBankAccountInput>,
  ) => Effect.Effect<
    PartyBankAccount,
    PartyNotFound | PartyBankAccountAlreadyExists | CommonFailure
  >
  /**
   * Records that a second person compared an account with what the party sent (ADR-0199). The person who
   * entered it cannot. A repeat returns the first confirmation.
   */
  readonly confirmBankAccount: (
    input: Schema.Codec.Encoded<typeof ConfirmPartyBankAccountInput>,
  ) => Effect.Effect<PartyBankAccount, ConfirmFailure | CommonFailure>
  /** The bank accounts of the given parties. */
  readonly listBankAccounts: (
    input: Schema.Codec.Encoded<typeof ListPartyBankAccountsInput>,
  ) => Effect.Effect<ReadonlyArray<PartyBankAccount>, CommonFailure>
  readonly setDocumentPreferences: (
    input: Schema.Codec.Encoded<typeof SetDocumentPreferencesInput>,
  ) => Effect.Effect<PartyDocumentPreferences, PartyNotFound | CommonFailure>
  /** Who has exactly this address, by name. One person can be a contact of several parties. */
  readonly findContacts: (
    input: Schema.Codec.Encoded<typeof FindPartyContactsInput>,
  ) => Effect.Effect<Schema.Schema.Type<typeof FoundPartyContacts>, CommonFailure>
  readonly getContactBook: (
    input: Schema.Codec.Encoded<typeof GetPartyContactBookInput>,
  ) => Effect.Effect<PartyContactBook, CommonFailure>
}

export const PartyContactService = Context.Service<PartyContactService>(
  "tumaata/PartyContactService",
)

interface ContactBookStore {
  readonly addAddress: (
    command: AddAddressCommand,
  ) => Effect.Effect<PartyAddress, PartyNotFound | PartyPrimaryAddressExists | DatabaseFailure>
  readonly listPrimaryAddresses: (
    tenantId: string,
    partyIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<PrimaryAddress>, DatabaseFailure>
  readonly addContact: (
    command: AddContactCommand,
  ) => Effect.Effect<PartyContact, PartyNotFound | DatabaseFailure>
  readonly addBankAccount: (
    command: AddBankAccountCommand,
  ) => Effect.Effect<
    PartyBankAccount,
    PartyNotFound | PartyBankAccountAlreadyExists | DatabaseFailure
  >
  readonly confirmBankAccount: (
    command: ConfirmBankAccountCommand,
  ) => Effect.Effect<PartyBankAccount, ConfirmFailure | DatabaseFailure>
  readonly listBankAccounts: (
    tenantId: string,
    partyIds: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<PartyBankAccount>, DatabaseFailure>
  readonly setDocumentPreferences: (
    command: SetPreferencesCommand,
  ) => Effect.Effect<PartyDocumentPreferences, PartyNotFound | DatabaseFailure>
  readonly findContacts: (
    tenantId: string,
    email: string,
    limit: number,
  ) => Effect.Effect<ReadonlyArray<FoundContact>, DatabaseFailure>
  readonly getContactBook: (
    tenantId: string,
    partyId: string,
  ) => Effect.Effect<PartyContactBook, DatabaseFailure>
}

const addressValues = (command: AddAddressCommand) => ({
  tenantId: command.tenantId,
  partyId: command.partyId,
  purpose: command.purpose,
  line1: command.line1,
  line2: command.line2 ?? null,
  city: command.city,
  region: command.region ?? null,
  postalCode: command.postalCode ?? null,
  countryCode: command.countryCode,
  primary: command.primary ?? false,
})

const contactValues = (command: AddContactCommand) => ({
  tenantId: command.tenantId,
  partyId: command.partyId,
  name: command.name,
  jobTitle: command.jobTitle ?? null,
  email: command.email ?? null,
  phone: command.phone ?? null,
})

const bankAccountValues = (command: AddBankAccountCommand) => ({
  tenantId: command.tenantId,
  partyId: command.partyId,
  bankName: command.bankName,
  accountNumber: command.accountNumber,
  accountHolder: command.accountHolder,
  currency: command.currency,
  createdBy: command.createdBy,
})

const bankAccountOf = ({
  createdAt,
  updatedAt: _updatedAt,
  confirmedAt,
  ...row
}: typeof partyBankAccounts.$inferSelect): PartyBankAccount => ({
  ...row,
  createdAt: createdAt.toISOString(),
  confirmedAt: confirmedAt?.toISOString() ?? null,
})

/** What confirming finds: nothing to confirm, the wrong person, or an account to answer with. */
const requireConfirmable = (
  command: ConfirmBankAccountCommand,
  account: PartyBankAccount | undefined,
): Effect.Effect<PartyBankAccount, ConfirmFailure> => {
  const { tenantId, partyId, bankAccountId, confirmedBy } = command

  if (account === undefined) {
    return Effect.fail(new PartyBankAccountNotFound({ tenantId, partyId, bankAccountId }))
  }

  return account.createdBy === confirmedBy
    ? Effect.fail(new PartyBankAccountEnteredBySelf({ tenantId, partyId, bankAccountId }))
    : Effect.succeed(account)
}

const noPreferences: PartyDocumentPreferences = { documentLanguage: null, sendChannel: null }

const makePostgresContactBookStore = Effect.gen(function* () {
  const database = yield* Database

  const partyMissing =
    (tenantId: string, partyId: string, constraint: string) => (error: DatabaseFailure) =>
      isDatabaseConstraint(error, constraint, "23503")
        ? new PartyNotFound({ tenantId, partyId })
        : error

  return {
    addAddress: (command) =>
      database
        .transaction(async (tx) => {
          if (command.primary === true) {
            // Locks the party before the address, also to keep a primary one: the order of every writer.
            await tx
              .select({ id: parties.id })
              .from(parties)
              .where(and(eq(parties.tenantId, command.tenantId), eq(parties.id, command.partyId)))
              .for("update")
          }

          if (command.primary === true && command.keepPrimary !== true) {
            await tx
              .update(partyAddresses)
              .set({ primary: false, updatedAt: new Date() })
              .where(
                and(
                  eq(partyAddresses.tenantId, command.tenantId),
                  eq(partyAddresses.partyId, command.partyId),
                  eq(partyAddresses.purpose, command.purpose),
                  eq(partyAddresses.primary, true),
                ),
              )
          }

          const rows = await tx.insert(partyAddresses).values(addressValues(command)).returning()
          const row = rows[0]!

          return {
            id: row.id,
            ...addressValues(command),
          }
        }, "party.address.add")
        .pipe(
          Effect.mapError((error) =>
            isDatabaseConstraint(error, "party_addresses_primary_purpose_key")
              ? new PartyPrimaryAddressExists({
                  tenantId: command.tenantId,
                  partyId: command.partyId,
                  purpose: command.purpose,
                })
              : partyMissing(
                  command.tenantId,
                  command.partyId,
                  "party_addresses_party_fkey",
                )(error),
          ),
        ),
    listPrimaryAddresses: (tenantId, partyIds) =>
      database.query(
        (db) =>
          db
            .select({ partyId: partyAddresses.partyId, purpose: partyAddresses.purpose })
            .from(partyAddresses)
            .where(
              and(
                eq(partyAddresses.tenantId, tenantId),
                inArray(partyAddresses.partyId, [...partyIds]),
                eq(partyAddresses.primary, true),
              ),
            ),
        "party.address.list_primary",
      ),
    addContact: (command) =>
      database
        .query(
          (db) =>
            db
              .insert(partyContacts)
              .values(contactValues(command))
              .returning({ id: partyContacts.id }),
          "party.contact.add",
        )
        .pipe(
          Effect.map((rows) => ({ id: rows[0]!.id, ...contactValues(command) })),
          Effect.mapError(
            partyMissing(command.tenantId, command.partyId, "party_contacts_party_fkey"),
          ),
        ),
    addBankAccount: (command) =>
      database
        .query(
          (db) => db.insert(partyBankAccounts).values(bankAccountValues(command)).returning(),
          "party.bank_account.add",
        )
        .pipe(
          Effect.map((rows) => bankAccountOf(rows[0]!)),
          Effect.mapError((error) =>
            isDatabaseConstraint(error, "party_bank_accounts_party_bank_number_key")
              ? new PartyBankAccountAlreadyExists({
                  tenantId: command.tenantId,
                  partyId: command.partyId,
                  bankName: command.bankName,
                  accountNumber: command.accountNumber,
                })
              : partyMissing(
                  command.tenantId,
                  command.partyId,
                  "party_bank_accounts_party_fkey",
                )(error),
          ),
        ),
    confirmBankAccount: (command) => {
      const one = and(
        eq(partyBankAccounts.tenantId, command.tenantId),
        eq(partyBankAccounts.partyId, command.partyId),
        eq(partyBankAccounts.id, command.bankAccountId),
      )

      return database.withTransaction(
        Effect.gen(function* () {
          const [row] = yield* database.query(
            (db) => db.select().from(partyBankAccounts).where(one).for("update"),
            "party.bank_account.lock",
          )

          const account = yield* requireConfirmable(command, row && bankAccountOf(row))

          if (account.confirmedAt !== null) return account

          const now = new Date()

          const [confirmed] = yield* database.query(
            (db) =>
              db
                .update(partyBankAccounts)
                .set({ confirmedBy: command.confirmedBy, confirmedAt: now, updatedAt: now })
                .where(and(one, isNull(partyBankAccounts.confirmedAt)))
                .returning(),
            "party.bank_account.confirm",
          )

          return bankAccountOf(confirmed!)
        }),
        "party.bank_account.confirmation",
      )
    },
    listBankAccounts: (tenantId, partyIds) =>
      database
        .query(
          (db) =>
            db
              .select()
              .from(partyBankAccounts)
              .where(
                and(
                  eq(partyBankAccounts.tenantId, tenantId),
                  inArray(partyBankAccounts.partyId, [...partyIds]),
                ),
              )
              .orderBy(asc(partyBankAccounts.id)),
          "party.bank_account.list",
        )
        .pipe(Effect.map((rows) => rows.map(bankAccountOf))),
    setDocumentPreferences: ({ tenantId, partyId, documentLanguage, sendChannel }) =>
      database
        .query(
          (db) =>
            db
              .update(parties)
              .set({ documentLanguage, sendChannel, updatedAt: new Date() })
              .where(and(eq(parties.tenantId, tenantId), eq(parties.id, partyId)))
              .returning({ id: parties.id }),
          "party.document_preferences.set",
        )
        .pipe(
          Effect.flatMap((rows) =>
            rows.length === 0
              ? Effect.fail(new PartyNotFound({ tenantId, partyId }))
              : Effect.succeed({ documentLanguage, sendChannel }),
          ),
        ),
    findContacts: (tenantId, email, limit) =>
      database.query(
        (db) =>
          db
            .select({
              id: partyContacts.id,
              name: partyContacts.name,
              jobTitle: partyContacts.jobTitle,
              partyId: parties.id,
              partyName: parties.name,
            })
            .from(partyContacts)
            .innerJoin(
              parties,
              and(
                eq(parties.tenantId, partyContacts.tenantId),
                eq(parties.id, partyContacts.partyId),
              ),
            )
            .where(and(eq(partyContacts.tenantId, tenantId), eq(partyContacts.email, email)))
            .orderBy(asc(parties.name), asc(partyContacts.name), asc(partyContacts.id))
            .limit(limit),
        "party.contact.find",
      ),
    getContactBook: (tenantId, partyId) =>
      database.transaction(async (tx) => {
        const scope = <
          T extends typeof partyAddresses | typeof partyContacts | typeof partyBankAccounts,
        >(
          table: T,
        ) => and(eq(table.tenantId, tenantId), eq(table.partyId, partyId))

        const addresses = await tx
          .select()
          .from(partyAddresses)
          .where(scope(partyAddresses))
          .orderBy(asc(partyAddresses.purpose), asc(partyAddresses.id))

        const contacts = await tx
          .select()
          .from(partyContacts)
          .where(scope(partyContacts))
          .orderBy(asc(partyContacts.id))

        const bankAccounts = await tx
          .select()
          .from(partyBankAccounts)
          .where(scope(partyBankAccounts))
          .orderBy(asc(partyBankAccounts.id))

        const [preferences = noPreferences] = await tx
          .select({
            documentLanguage: parties.documentLanguage,
            sendChannel: parties.sendChannel,
          })
          .from(parties)
          .where(and(eq(parties.tenantId, tenantId), eq(parties.id, partyId)))

        return {
          partyId,
          addresses: addresses.map(({ createdAt: _c, updatedAt: _u, ...row }) => row),
          contacts: contacts.map(({ createdAt: _c, updatedAt: _u, ...row }) => row),
          bankAccounts: bankAccounts.map(bankAccountOf),
          preferences,
        }
      }, "party.contact_book.read"),
  } satisfies ContactBookStore
})

/** Deterministic store; `knownParty` decides which party ids exist, like the foreign key. */
const makeMemoryContactBookStore = (knownParty: (tenantId: string, partyId: string) => boolean) => {
  const addresses: PartyAddress[] = []
  const contacts: PartyContact[] = []
  const bankAccounts: PartyBankAccount[] = []
  const preferences = new Map<string, PartyDocumentPreferences>()
  const partyKey = (tenantId: string, partyId: string) => `${tenantId}:${partyId}`

  const requireParty = (tenantId: string, partyId: string) =>
    knownParty(tenantId, partyId)
      ? Effect.void
      : Effect.fail(new PartyNotFound({ tenantId, partyId }))

  return {
    addAddress: (command) =>
      Effect.andThen(requireParty(command.tenantId, command.partyId), () => {
        const current = addresses.findIndex(
          (address) =>
            address.primary &&
            address.tenantId === command.tenantId &&
            address.partyId === command.partyId &&
            address.purpose === command.purpose,
        )

        if (command.primary === true && current !== -1) {
          if (command.keepPrimary === true) {
            const { tenantId, partyId, purpose } = command

            return Effect.fail(new PartyPrimaryAddressExists({ tenantId, partyId, purpose }))
          }

          addresses[current] = { ...addresses[current]!, primary: false }
        }

        const address = { id: uuidv7(), ...addressValues(command) }
        addresses.push(address)

        return Effect.succeed(address)
      }),
    listPrimaryAddresses: (tenantId, partyIds) =>
      Effect.sync(() =>
        addresses.flatMap((address) =>
          address.primary && address.tenantId === tenantId && partyIds.includes(address.partyId)
            ? [{ partyId: address.partyId, purpose: address.purpose }]
            : [],
        ),
      ),
    addContact: (command) =>
      Effect.map(requireParty(command.tenantId, command.partyId), () => {
        const contact = { id: uuidv7(), ...contactValues(command) }
        contacts.push(contact)

        return contact
      }),
    addBankAccount: (command) =>
      Effect.andThen(requireParty(command.tenantId, command.partyId), () => {
        const duplicate = bankAccounts.some(
          (account) =>
            account.tenantId === command.tenantId &&
            account.partyId === command.partyId &&
            account.bankName === command.bankName &&
            account.accountNumber === command.accountNumber,
        )

        if (duplicate) {
          return Effect.fail(
            new PartyBankAccountAlreadyExists({
              tenantId: command.tenantId,
              partyId: command.partyId,
              bankName: command.bankName,
              accountNumber: command.accountNumber,
            }),
          )
        }

        const account = {
          id: uuidv7(),
          ...bankAccountValues(command),
          createdAt: new Date().toISOString(),
          confirmedBy: null,
          confirmedAt: null,
        }

        bankAccounts.push(account)

        return Effect.succeed(account)
      }),
    confirmBankAccount: (command) =>
      Effect.suspend(() => {
        const index = bankAccounts.findIndex(
          (account) =>
            account.id === command.bankAccountId &&
            account.tenantId === command.tenantId &&
            account.partyId === command.partyId,
        )

        return Effect.map(requireConfirmable(command, bankAccounts[index]), (account) => {
          const confirmed = {
            ...account,
            confirmedBy: account.confirmedBy ?? command.confirmedBy,
            confirmedAt: account.confirmedAt ?? new Date().toISOString(),
          }

          bankAccounts[index] = confirmed

          return confirmed
        })
      }),
    listBankAccounts: (tenantId, partyIds) =>
      Effect.sync(() =>
        bankAccounts.filter(
          (account) => account.tenantId === tenantId && partyIds.includes(account.partyId),
        ),
      ),
    setDocumentPreferences: ({ tenantId, partyId, documentLanguage, sendChannel }) =>
      Effect.map(requireParty(tenantId, partyId), () => {
        const chosen = { documentLanguage, sendChannel }
        preferences.set(partyKey(tenantId, partyId), chosen)

        return chosen
      }),
    // This store knows no names of parties.
    findContacts: (tenantId, email, limit) =>
      Effect.sync(() =>
        contacts
          .flatMap((contact) =>
            contact.tenantId === tenantId && contact.email === email
              ? [{ ...contact, partyName: "" }]
              : [],
          )
          .slice(0, limit),
      ),
    getContactBook: (tenantId, partyId) =>
      Effect.sync(() => {
        const owned = <T extends { tenantId: string; partyId: string }>(rows: T[]) =>
          rows.filter((row) => row.tenantId === tenantId && row.partyId === partyId)

        return {
          partyId,
          addresses: owned(addresses).toSorted((left, right) =>
            left.purpose.localeCompare(right.purpose),
          ),
          contacts: owned(contacts),
          bankAccounts: owned(bankAccounts),
          preferences: preferences.get(partyKey(tenantId, partyId)) ?? noPreferences,
        }
      }),
  } satisfies ContactBookStore
}

const makeContactServiceFromStore = <R>(storeEffect: Effect.Effect<ContactBookStore, never, R>) =>
  Effect.gen(function* () {
    const store = yield* storeEffect
    const authorization = yield* AuthorizationService

    const command = <
      A extends { principal: Schema.Schema.Type<typeof Principal>; tenantId: string },
    >(
      schema: Schema.Codec<A, unknown>,
      capability: CapabilityType,
    ) =>
      Effect.fn(function* (input: Schema.Codec.Encoded<typeof schema>) {
        const decoded = yield* Schema.decodeUnknownEffect(schema)(input)
        yield* authorization.authorize({
          principal: decoded.principal,
          tenantId: decoded.tenantId,
          capability,
        })
        const { principal: _principal, ...rest } = decoded

        return rest
      })

    const addAddress = command(AddPartyAddressInput, PartyCapabilities.partyAddressAdd)
    const listPrimary = command(ListPrimaryAddressesInput, PartyCapabilities.partyRead)
    const addContact = command(AddPartyContactInput, PartyCapabilities.partyContactAdd)
    const addBankAccount = command(AddPartyBankAccountInput, PartyCapabilities.partyBankAccountAdd)

    const confirmBankAccount = command(
      ConfirmPartyBankAccountInput,
      PartyCapabilities.partyBankAccountConfirm,
    )

    const listBankAccounts = command(ListPartyBankAccountsInput, PartyCapabilities.partyRead)

    const setPreferences = command(
      SetDocumentPreferencesInput,
      PartyCapabilities.documentPreferenceConfigure,
    )

    const find = command(FindPartyContactsInput, PartyCapabilities.partyRead)
    const read = command(GetPartyContactBookInput, PartyCapabilities.partyRead)

    return {
      addAddress: Effect.fn("PartyContactService.addAddress")(function* (
        input: Schema.Codec.Encoded<typeof AddPartyAddressInput>,
      ) {
        return yield* store.addAddress(yield* addAddress(input))
      }),
      listPrimaryAddresses: Effect.fn("PartyContactService.listPrimaryAddresses")(function* (
        input: Schema.Codec.Encoded<typeof ListPrimaryAddressesInput>,
      ) {
        const { tenantId, partyIds } = yield* listPrimary(input)

        return partyIds.length === 0 ? [] : yield* store.listPrimaryAddresses(tenantId, partyIds)
      }),
      addContact: Effect.fn("PartyContactService.addContact")(function* (
        input: Schema.Codec.Encoded<typeof AddPartyContactInput>,
      ) {
        return yield* store.addContact(yield* addContact(input))
      }),
      addBankAccount: Effect.fn("PartyContactService.addBankAccount")(function* (
        input: Schema.Codec.Encoded<typeof AddPartyBankAccountInput>,
      ) {
        const { userAccountId: createdBy } = input.principal

        return yield* store.addBankAccount({ ...(yield* addBankAccount(input)), createdBy })
      }),
      confirmBankAccount: Effect.fn("PartyContactService.confirmBankAccount")(function* (
        input: Schema.Codec.Encoded<typeof ConfirmPartyBankAccountInput>,
      ) {
        const { userAccountId: confirmedBy } = input.principal

        return yield* store.confirmBankAccount({
          ...(yield* confirmBankAccount(input)),
          confirmedBy,
        })
      }),
      listBankAccounts: Effect.fn("PartyContactService.listBankAccounts")(function* (
        input: Schema.Codec.Encoded<typeof ListPartyBankAccountsInput>,
      ) {
        const { tenantId, partyIds } = yield* listBankAccounts(input)

        return partyIds.length === 0 ? [] : yield* store.listBankAccounts(tenantId, partyIds)
      }),
      setDocumentPreferences: Effect.fn("PartyContactService.setDocumentPreferences")(function* (
        input: Schema.Codec.Encoded<typeof SetDocumentPreferencesInput>,
      ) {
        return yield* store.setDocumentPreferences(yield* setPreferences(input))
      }),
      findContacts: Effect.fn("PartyContactService.findContacts")(function* (
        input: Schema.Codec.Encoded<typeof FindPartyContactsInput>,
      ) {
        const { tenantId, email } = yield* find(input)
        const found = yield* store.findContacts(tenantId, email, maxContactsOfEmail + 1)

        return {
          contacts: found.slice(0, maxContactsOfEmail),
          more: found.length > maxContactsOfEmail,
        }
      }),
      getContactBook: Effect.fn("PartyContactService.getContactBook")(function* (
        input: Schema.Codec.Encoded<typeof GetPartyContactBookInput>,
      ) {
        const decoded = yield* read(input)

        return yield* store.getContactBook(decoded.tenantId, decoded.partyId)
      }),
    } satisfies PartyContactService
  })

export const PartyContactsLive = Layer.effect(
  PartyContactService,
  makeContactServiceFromStore(makePostgresContactBookStore),
)

export const makePartyContactsTestLayer = (
  knownParty: (tenantId: string, partyId: string) => boolean = () => true,
) =>
  Layer.effect(
    PartyContactService,
    makeContactServiceFromStore(Effect.sync(() => makeMemoryContactBookStore(knownParty))),
  )
