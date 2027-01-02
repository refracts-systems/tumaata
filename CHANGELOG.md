# Changelog

What changed for people who use or run tumaata, newest first. Each version links to its full notes, which list the
changes by module and the steps an upgrade needs. Versions follow [Semantic Versioning](https://semver.org); while the
major version is 0, a minor version may break what came before.

## 0.5.0, in preparation

**Added**

- Stock: lots and serials from supplier to customer, holds, repeated tests, recalls, expiry, and closed stock days.
- Sales and procurement: numbered quotations and orders, dated price lists, promised days and punctuality, returns, one
  delivery or receipt for several orders, and services without stock.
- Billing: one invoice for the deliveries of a month, one bill for several orders, rules for bills that differ or look
  alike, and goods that were billed and never came.
- Payments: advances, undoing a payment, approval before paying, more bank statement formats, and daily cash counts.
- Indonesian tax: tax invoices for Coretax, withheld income tax, and a tax number for each place of business.
- Approvals in steps, by measure, manager, or committee, with deadlines, delegation, and questions to the requester.
- Situations that find their owner, suggest a next step, and escalate by working hours and e-mail.
- Access by role for one legal entity or warehouse, conflicting duties, access requests, reviews, and emergency access.
- Sign-in through ZITADEL with a second factor, pauses after failures, and a way in when the provider is down.
- Companies design and print their own documents, also in Arabic, Japanese, Korean, and Chinese.
- E-mail for purchase orders, reminders, and escalations. Customer invoices are not sent in production yet.
- Eighteen lists with filters, saved views, and own columns, one search, and custom fields that point to other records.
- Group figures with key figures, targets, and intercompany elimination.
- Imports of products, prices, addresses, payment terms, and opening stock, with a sign-off of the cutover.
- Helpdesk, quality, governance, and the Indonesian localization as extensions that a build can leave out.
- An extension of anybody brings its own permissions, roles, situations, and steps for flows, without a change in tumaata.
- Tickets, inspections, recalls, and decisions are found in the one search, and a document names the tickets and
  inspections about it. An extension of anybody can do the same.
- Outside applications sign in with a key of their own, for what an administrator approved, until they are removed.
- Those applications are told of orders, deliveries, invoices, and new parties, with signed messages that are repeated.
- They report back: a receipt shows beside its order, in the search, and, when a parcel is held, in the list of work.
- They act for a person who agreed, never further than that person may, and a company limits how often and how long.
- A mail client learns who wrote a letter from its address, and makes one ticket of it.
- Changes that a company turns on itself, upgrades rehearsed on a copy, and a build in every release.

**Fixed**

- Revenue that could be posted twice, amounts compared in the wrong currency, documents that could reuse an id, and more.

**Breaking**

- The former product name is gone from variables, headers, and packages.
- Every kind of thing has one name in the API and in events: `billing.document` is now the document it means, such as
  `billing.customer_invoice`. Purchase orders confirmed before this cannot be printed again.
- The entry profile signs in through ZITADEL, and events need a worker of their own, which it starts.
- A change of a credit limit, payment term, or another rule needs a reason.

[Full notes](./.github/release-notes/v0.5.0.md)

## 0.4.0, November 24, 2026

- Order-to-cash and procure-to-pay run end to end, with the first web workspaces.
- Credit limits, Indonesian accounts and tax codes, bank statements, and imports at a cutover.
- **Breaking:** two earlier migrations were edited, so start with an empty database.

[Full notes](./.github/release-notes/v0.4.0.md)

## 0.3.0, October 18, 2026

- The toolchain moved to Node.js 24 and pnpm.

[Full notes](./.github/release-notes/v0.3.0.md)

## 0.2.0, August 31, 2026

[Full notes](./.github/release-notes/v0.2.0.md)

## 0.1.0, August 13, 2026

- First baseline of identity, authorization, inventory, documents, and events.

[Full notes](./.github/release-notes/v0.1.0.md)
