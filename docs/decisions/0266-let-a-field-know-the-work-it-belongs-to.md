# ADR-0266: Let a Field Know the Work It Belongs To

- Status: Accepted
- Implementation: Partial (the mockups and the check)
- Date: 2026-12-28
- Compatible with: ADR-0144, ADR-0158, ADR-0247, ADR-0256
- Amends: ADR-0142 (the rule that a native date input stays; it stays only for short fixed choices)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The component source: [`./0142-adopt-ui-sdk-tailwind-and-cn-for-the-web-ui-foundation.md`](./0142-adopt-ui-sdk-tailwind-and-cn-for-the-web-ui-foundation.md)
> - The mockups: [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

The mockups have 341 fields and choices, and 101 of them are plain text boxes. Invoice dates, prices, tax numbers,
customers, and payment terms all look and behave alike, so a wrong value is found only after saving. The screens are
consistent, but nothing in them is specific to the work.

ADR-0142 keeps the native date input where it does the job. A native date input follows the format of the browser, so
"14 Nov 2026" is not certain, and it cannot show a closed period or a due date.

The maintainer compared three date fields on 28 December 2026: separate parts with a calendar, free text, and a timeline.
The choice was free text together with a calendar.

## Decision

1. **A field has the type of its data.** A date, an amount, a quantity, a rate, a party, an item, an account, a tax
   number, and a document reference each have their own field. A plain text field is for names and free text only.
2. **People type the way they say it.** "kemarin", "14 11", "76,5 jt", "900 x 85.000", and "38 dus" are understood. The
   meaning is shown at the right of the field before it is used.
3. **One sentence below the field says what follows from the value or what supports it,** such as the due date, "Dipesan
   960, diterima 900", or the bank account that will be paid. It changes while the person types and never moves.
4. **An unusual value gets a warning and is still accepted.** Only an impossible value is refused, such as 31 November or
   a tax number with 11 digits. Rules that block or hold a document stay with the module that owns them.
5. **A calendar or a list is one step away.** A date has a calendar that marks closed periods and related documents. When
   the document has an order or a receipt, a timeline below the calendar shows the sequence.
6. **A search never picks for the person when several match.** Leaving the field with one match uses it. With several, the
   field asks for a choice.
7. **A locked, hidden, or loading field says so in the same place.** A value that the person may not see is never shown as
   zero.
8. **In a table with many rows the field has no border,** and its sentence moves to one line below the table that follows
   the active cell. A form with a few rows, such as the lines of a new order, keeps the border and the sentence per row.
9. **Two to seven fixed choices stay native.** Two or three choices that need comparing are shown in full. A switch is only
   for something that takes effect at once.

10. **Three settings stay separate.** They combine freely, and no field reads one from another.

    | Setting  | Belongs to       | Decides                                                                                                                                |
    | -------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
    | Language | the person       | words, month and day names, the short words for amounts, and the reading direction                                                     |
    | Country  | the legal entity | decimal and thousands signs, the order of day and month, the first day of the week, the clock, and the tax number with its check digit |
    | Currency | the amount       | the number of decimals: 0 for JPY, 2 for IDR and USD, 3 for KWD                                                                        |

11. **More decimals than the currency has are refused, not rounded silently.** The result of a calculation is rounded
    and shown before it is used.
12. **Right-to-left mirrors the layout, not the numbers.** Styles use start and end. Amounts, codes, and document numbers
    keep left-to-right order, and a foreign piece inside a sentence is isolated. Time on the timeline and the arrow keys
    follow the reading direction.
13. **Digits from Arabic and full-width keyboards are accepted.** Stored values and displayed digits use 0 to 9.
14. **A second calendar is shown, not stored.** The Hijri date or the Japanese era appears beside the Gregorian date.
15. **Evidence is drawn when the value has something to compare with.** A small drawing at the end of the field shows it:
    billed against received, a price against the order, an amount against the person's limit, the digits of a tax number,
    the closed months of a year. Without a comparison the field stays plain. The sentence always says the same thing, so
    the drawing is never the only source.
16. **Amber means that something will be held or may be wrong.** A consequence that needs no action uses the normal text
    color. The dark sage marks a selection, and the green of waiting work is not used in a field.
17. **The value is never cut off.** When space is short, the note at the end shrinks first and the drawing goes second.
18. **Fields do not entertain.** No jokes, sounds, or opening animations, because people use them thousands of times. Only
    a drawing whose value changed moves, for 160 ms, and not when the person prefers reduced motion.
19. **A date that lies ahead is read ahead.** "30/6" typed on 4 December means next year in an expiry or delivery date, and
    this year in an invoice date.
20. **Amounts, quantities, and rates count while the person types.** Totals and limits follow each digit. Text that cannot
    be read never leaves the old number in place.

### The test for a field

Cover the labels and sentences of a form. The kind of field and anything unusual must still be recognizable. The board
`PR-0-uji-bersoul` does this for ten fields, next to the plain text boxes of the old mockups. The author of the board
judged the result, and people who do the work have not tested it yet.

The rule about frequency follows [Rauno Freiberg](https://rauno.me/craft/interaction-design), and the order of
reliability before delight follows [Nielsen Norman Group](https://www.nngroup.com/articles/theory-user-delight/).

## Alternatives

- **Separate parts for day, month, and year.** Easy to recognize, but it cannot take "kemarin" and is slower to fill.
- **Free text without a calendar.** Fast, but it does not show weekdays or closed periods.
- **Only a timeline.** Specific to a chain of documents, and imprecise with a finger.
- **One locale setting for everything.** Simple, but an English-speaking user of an Indonesian company would read
  "85.000" as 85.
- **Jokes, badges, and streaks.** Often recommended for character, but they tire people in software used all day.
- **A decorative icon for every field.** It separates the fields, but it says nothing about the value.
- **Refuse every unusual value.** An invoice date is a fact on paper, so refusing it makes people enter a false one.

## Consequences

- The sentences need data while a person types: periods, payment terms, related documents, stock, and accounts. A field
  whose source is missing or slow shows no sentence, and never an invented one.
- Behavior comes from ui-sdk (Date Picker, Number Input, Combobox, Token Input, File Input) inside our own components.
- Reading text needs one parser for dates and one for numbers, used by every field. Words and formats come from data, so a
  new country adds data and tests, not a new field.
- "m" is a thousand million in Indonesian and a million in English. The meaning and the amount in words are always shown.
- The product ships in Indonesian and English (ADR-0144). Japanese, Arabic, and the United States, Germany, Japan, and
  Saudi Arabia are in the mockups to test the shape, and are not promised. A native speaker has not reviewed them.

## Implementation status

- [x] The mockups `PR-0` to `PR-4` on the page "0_Primitif"
- [x] The fields of the other mockups: orders, bills, prices, terms, customers, settings, approvals, group closing, lots,
      serial numbers, cases, cash count, and the partner portal
- [ ] The price cells of `E14-daftar-harga`, short fixed lists, search boxes, the document designer, and the login page keep
      their own form
- [x] A check that refuses a new plain text box for typed data (`tooling/typed-fields.ts`)
- [ ] The application, from January 2027: its boxes from before this rule are in `tooling/typed-fields-baseline.json`
