import { sql } from "drizzle-orm"
import * as Context from "effect/Context"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"

import {
  journalEntries,
  journalLines,
  journalSearchText,
} from "../../../../db/schema/accounting.ts"
import { CalendarDate, FinancialMajorAmount, Uuid } from "../../../../framework/foundation/mod.ts"
import {
  documentList,
  type DocumentList,
  listPage,
} from "../../../../framework/modules/list-filters/mod.ts"
import { AccountingCapabilities } from "./capabilities.ts"

export const ListedJournal = Schema.Struct({
  id: Uuid,
  number: Schema.String,
  postingDate: CalendarDate,
  description: Schema.NullOr(Schema.String),
  /** The document that posted it; both null on a journal somebody wrote. */
  sourceType: Schema.NullOr(Schema.String),
  sourceId: Schema.NullOr(Uuid),
  /** The journal that this one takes back. */
  reversesEntryId: Schema.NullOr(Uuid),
  /** What its debit lines come to, which is what its credit lines come to. */
  total: FinancialMajorAmount,
})

export const JournalPage = listPage(ListedJournal.fields)

/** The journals of one legal entity, the newest first (ACC-LIST-1). */
export type JournalList = DocumentList<Schema.Schema.Type<typeof ListedJournal>>

export const JournalList = Context.Service<JournalList>("tumaata/JournalList")

export const JournalListLive = Layer.effect(
  JournalList,
  documentList({
    name: "accounting.journal_list",
    read: AccountingCapabilities.ledgerRead,
    documents: {
      table: journalEntries,
      id: journalEntries.id,
      tenantId: journalEntries.tenantId,
      legalEntityId: journalEntries.legalEntityId,
    },
    order: { newest: journalEntries.postingDate },
    search: journalSearchText(journalEntries),
    fields: {
      posting_date: { kind: "date", column: journalEntries.postingDate },
      source: { kind: "choice", nullable: true, column: journalEntries.sourceType },
      kind: {
        kind: "choice",
        options: {
          posting: sql`${journalEntries.reversesEntryId} is null`,
          reversal: sql`${journalEntries.reversesEntryId} is not null`,
        },
      },
    },
    ranked: { source: journalEntries.sourceType },
    lines: {
      table: journalLines,
      tenantId: journalLines.tenantId,
      documentId: journalLines.entryId,
      id: journalLines.id,
      account: journalLines.accountId,
      debit: journalLines.debit,
      credit: journalLines.credit,
    },
    page: (db, { where, orderBy, limit, position }) =>
      db
        .select({
          document: {
            id: journalEntries.id,
            // A journal of a legal entity always has both (journal_entries_ledger_attributes_check).
            number: sql<string>`${journalEntries.number}`,
            postingDate: sql<string>`${journalEntries.postingDate}`,
            description: journalEntries.description,
            sourceType: journalEntries.sourceType,
            sourceId: journalEntries.sourceId,
            reversesEntryId: journalEntries.reversesEntryId,
            total: sql<string>`(
              select coalesce(sum(${journalLines.debit}), 0)::numeric(24, 2)::text from ${journalLines}
              where ${journalLines.tenantId} = ${journalEntries.tenantId}
                and ${journalLines.entryId} = ${journalEntries.id}
            )`,
          },
          position,
        })
        .from(journalEntries)
        .where(where)
        .orderBy(...orderBy)
        .limit(limit),
  }),
)
