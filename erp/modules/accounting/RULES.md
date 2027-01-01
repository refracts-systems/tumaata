# Accounting Rules

> **Status:** Current rules owned by the Accounting module (ADR-0123). This file wins over ADR text
> for what the module does now. It covers opening balances, migration clearing, and the exact balance of a journal; ledger authority
> and posting rules are owned by
> [`financial-ledger.md`](../../../docs/architecture/financial-ledger.md).

Each rule has an identifier that the test enforcing it names as `[ID]`, in a comment above the test
or in its title; `tests/architecture/modules.test.ts` fails when a rule has no such test or a test
names an unknown rule. A rule no test enforces says `unenforced`.

Why: [ADR-0117](../../../docs/decisions/0117-load-opening-positions-against-migration-clearing.md).

### `ACC-OPEN-1` One opening journal per legal entity, keyed by the legal entity

`postOpeningJournal` needs `accounting.opening_balance.post`. Its reference is
`accounting.opening_balance/<legal entity id>`: repeating the same command returns the posted entry,
and a different journal fails with `JournalIdempotencyConflict`. A partial unique index allows one
such entry per legal entity.

### `ACC-OPEN-2` Control accounts get balance only from owner loads

An opening journal line that resolves to the receivable, payable, or inventory account fails with
`OpeningJournalControlAccount`; owners load those through `postDocumentEntry` against the
`migration_clearing` role, which both built-in charts create.

### `ACC-OPEN-3` Sign-off needs migration clearing at exactly zero

`verifyMigrationClearing` succeeds only with a posted opening journal dated on or before the cutoff
and a zero clearing balance at the cutoff; otherwise it fails with `MigrationClearingNotZero` (with
the balance) or `OpeningJournalNotPosted`.

### `ACC-OPEN-5` A sign-off closes migration clearing until it is withdrawn

`MigrationSignOffService.sign` needs `accounting.migration.sign_off`. It succeeds when `ACC-OPEN-3` holds at
the cutoff and clearing is zero over every later day too, and it stores the receivable, payable, and inventory
balances of the cutoff with a note. One sign-off stands per legal entity. While it does, a journal line on
that clearing account fails with `MigrationSignedOff`, whichever path posts it; a database trigger holds this.
Withdrawing needs a reason, opens the account again, and keeps the old sign-off, which is never edited.

### `ACC-OPEN-4` Journals are never deleted

A wrong opening journal is corrected by a new, traceable entry, and the clearing check applies to
the result. This is unenforced by a dedicated test; the ledger's general immutability is owned by
`financial-ledger.md`.

### `ACC-JNL-1` A journal balances exactly

Total debits equal total credits in minor units, with no tolerance, and a journal has at least two
lines. This holds for a posted entry, a manual entry, and a financial journal intent: one that does
not balance fails with `UnbalancedJournal` and records nothing. A deferred database constraint
(`journal_entries_balanced_check`) enforces it for posted entries as well, but the typed error is
the contract.

### `ACC-ENT-1` Journals, periods, and posting rules belong to one legal entity

The capabilities to post, read, and configure them can be given for one legal entity
([ADR-0187](../../../docs/decisions/0187-limit-role-grants-to-a-legal-entity.md)); the chart of accounts and
exchange rates are shared and cannot. `AccountingService.postJournal`, whose journal names no legal
entity, still needs a tenant-wide grant. The revenue journal of an order needs the right to post in the
entity it names and to read the order in the order's own. A read of base currencies needs the capability in every entity it names.
Enforced by: `legalEntityCommand` and `reachingCommand` in `src/general-ledger-service.ts`,
`src/postgres.ts`, and `src/exchange-rates.ts`;
`tests/chains/limited-ledger-stock-commands.postgres.test.ts`.

### `ACC-RULE-1` A posting rule for a product wins over the rule of its role

A line that names a role is posted to the account of that role in the legal entity. The role
`operating_expense` can also have a rule for one product; a line that names the product uses it. No other
role takes one, because a control account is reconciled as a whole.
Why: [ADR-0207](../../../docs/decisions/0207-buy-services-like-goods-without-stock.md).

### `ACC-LIST-1` Journals are listed by page and by field

`JournalList` lists the journals of one legal entity, the newest first, for `accounting.ledger.read`. They filter by posting date, by
the kind of document they come from, by whether they take another one back, and by the account and amount of one line. The total
of a journal is that of its debit lines. Its views follow `BIL-LIST-4`, with `accounting.list_view.configure`.
Why: [ADR-0299](../../../docs/decisions/0299-list-parties-ledgers-and-stock-like-documents.md).
Enforced by: `src/journal-list.ts`; `tests/chains/master-lists.postgres.test.ts`.

## Base currency read by other modules

Another module learns a legal entity's base currency through
`ExchangeRateService.legalEntityCurrencies`, under `accounting.legal_entity.read`; it does not read
Accounting's tables. A rule that runs for a caller who need not read the books, such as an approval
limit or a credit limit, uses `CurrencyReader`, which checks no capability and answers only base currencies and the
latest rate on or before a day. A legal entity without accounting configuration has no base currency. Procurement
uses it to refuse another currency on a purchase order
([`PRC-CUR-1`](../procurement/RULES.md#prc-cur-1-a-purchase-order-is-stated-in-its-legal-entitys-base-currency)).
