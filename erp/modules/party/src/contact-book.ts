import type { CapabilityType } from "../../../../framework/modules/authorization/mod.ts"
import { and, asc, eq, inArray } from "drizzle-orm"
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

export const GetPartyContactBookInput = Schema.Struct(PartyScope)

/** Replaces both preferences. */
export const SetDocumentPreferencesInput = Schema.Struct({
  ...PartyScope,
  ...PartyDocumentPreferences.fields,
})

type AddAddressCommand = Omit<Schema.Schema.Type<typeof AddPartyAddressInput>, "principal">

type AddContactCommand = Omit<Schema.Schema.Type<typeof AddPartyContactInput>, "principal">

type AddBankAccountCommand = Omit<Schema.Schema.Type<typeof AddPartyBankAccountInput>, "principal">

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
  readonly setDocumentPreferences: (
    input: Schema.Codec.Encoded<typeof SetDocumentPreferencesInput>,
  ) => Effect.Effect<PartyDocumentPreferences, PartyNotFound | CommonFailure>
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
  readonly setDocumentPreferences: (
    command: SetPreferencesCommand,
  ) => Effect.Effect<PartyDocumentPreferences, PartyNotFound | DatabaseFailure>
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
})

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
          (db) =>
            db
              .insert(partyBankAccounts)
              .values(bankAccountValues(command))
              .returning({ id: partyBankAccounts.id }),
          "party.bank_account.add",
        )
        .pipe(
          Effect.map((rows) => ({ id: rows[0]!.id, ...bankAccountValues(command) })),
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
          bankAccounts: bankAccounts.map(({ createdAt: _c, updatedAt: _u, ...row }) => row),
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

        const account = { id: uuidv7(), ...bankAccountValues(command) }
        bankAccounts.push(account)

        return Effect.succeed(account)
      }),
    setDocumentPreferences: ({ tenantId, partyId, documentLanguage, sendChannel }) =>
      Effect.map(requireParty(tenantId, partyId), () => {
        const chosen = { documentLanguage, sendChannel }
        preferences.set(partyKey(tenantId, partyId), chosen)

        return chosen
      }),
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

    const setPreferences = command(
      SetDocumentPreferencesInput,
      PartyCapabilities.documentPreferenceConfigure,
    )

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
        return yield* store.addBankAccount(yield* addBankAccount(input))
      }),
      setDocumentPreferences: Effect.fn("PartyContactService.setDocumentPreferences")(function* (
        input: Schema.Codec.Encoded<typeof SetDocumentPreferencesInput>,
      ) {
        return yield* store.setDocumentPreferences(yield* setPreferences(input))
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
