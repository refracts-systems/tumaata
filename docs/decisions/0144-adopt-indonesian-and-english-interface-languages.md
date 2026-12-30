# ADR-0144: Adopt Indonesian and English Interface Languages

- Status: Accepted
- Date: 2026-11-29
- Implementation: Partial
- Implemented in: `69d95d7a` (2026-12-19), `720a884d` (2026-12-24)
- Amends: None
- Compatible with: ADR-0016, ADR-0111, ADR-0142
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0180 (decision 7 and its approach: who owns interface text and how it is identified), ADR-0279
  (decision 7 and its approach: Lingui replaces the own catalog)
- Changes: `docs/architecture/frontend.md`, `docs/documentation-boundaries.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Current rules: [`../architecture/frontend.md`](../architecture/frontend.md)
> - Words and tone: [`../design/DESIGN.md`](../design/DESIGN.md)

## Context

The web application is English only: `index.html` declares `lang="en"`, text is written in the
components, `formatCount` uses English plural rules, and `formatDecimal` is called without a locale,
so it follows the browser. The product's users are Indonesian companies.

This decision covers interface language. It does not govern tax or regulated documents, which
ADR-0016 and ADR-0111 own.

## Decision

The owner decided on 2026-11-29.

1. Two languages, Indonesian (default) and English, both complete. A screen uses one language.
2. Each user chooses a language. The tenant sets the default for new users. Language is not business
   state and never affects permissions.
3. Number, money, and date formats follow the entity's locale (`id-ID`), not the interface
   language, so a figure reads the same in a report and on a colleague's screen. Language translates
   words only. Money always names its currency.
4. Master data is not translated: party names, item names, and notes stay as entered.
5. Outbound documents (invoices, delivery notes, e-mail to outside parties) use a language chosen
   per party or per template, separate from the author's. Regulated documents follow ADR-0016 and
   ADR-0111.
6. The server sends stable message codes with parameters, not sentences; the client translates. An
   audit log stores a message as code and parameters.
7. The frontend has a typed text catalog. A key missing in either language fails the build or CI.
   There is no silent fallback to the other language.
8. Notifications and e-mail to internal users use that user's language.
9. Terms and writing style are owned by the Words section of `DESIGN.md`; this ADR does not restate
   them.

### Approach

tumaata writes its own typed catalog, with no new dependency:

- one module per language, both typed against one key type, so `tsc` fails on a missing or extra
  key;
- messages with values are functions; plurals use `Intl.PluralRules` for the active language;
- lookup has no fallback path;
- each language is a separate lazy chunk.

## Alternatives Considered

Checked on 2026-11-29 from npm and project documentation. None was installed or measured here.

| Option                               | Solid 2                                                  | Size                          | Typed keys                            | Plurals            | Missing key                                                                           |
| ------------------------------------ | -------------------------------------------------------- | ----------------------------- | ------------------------------------- | ------------------ | ------------------------------------------------------------------------------------- |
| Own typed catalog (chosen)           | No coupling                                              | Not measured                  | `tsc`                                 | `Intl.PluralRules` | Type error                                                                            |
| Paraglide JS 3.2.2 (MIT)             | Framework independent; its Solid adapter was not checked | Runtime size not stated       | Generated functions                   | Yes                | A separate `inlang check` fails CI; compiler behavior not stated                      |
| `@solid-primitives/i18n` 3.0.1 (MIT) | Declares `solid-js ^2.0.0`                               | About 1.26 kB, per its README | Dictionary types                      | Not documented     | `undefined` at run time                                                               |
| i18next 27.2.10 (MIT)                | Framework independent                                    | Not stated                    | Opt-in, from the source language only | Yes                | Returns the key by default                                                            |
| Lingui 6.12.0 (MIT)                  | `@lingui/solid` declares `solid-js` 1.8 or 1.9 only      | Not stated                    | Opt-in message ids                    | ICU                | `lingui compile --strict` or `check missing` fails CI; run time falls back by default |

Lingui was reviewed on 2026-11-29, after this decision, and does not change it. Its official Solid
binding does not declare Solid 2, which tumaata uses, and no community binding checked does either.
It requires Node 22.19 or later. Its `.po` translator workflow is its clear advantage over an own
catalog. Revisit it when translators do not write code, a third language is added, or its Solid
binding declares Solid 2. Using `@lingui/core` without a Solid binding was not examined.

Paraglide is the nearest alternative. It brings a compiler, a message format, and a second CI tool
for a need that two languages and the existing type check cover. Revisit it if translators who do
not write code need to edit messages, or a third language is added.

## Consequences

### Positive

- A missing translation cannot ship.
- Figures are identical for every reader of one entity.

### Negative

- tumaata maintains the catalog code, and translators edit TypeScript.
- Existing browser tests find controls by English text (hundreds of `name:` selectors in
  `tests/frontend`). They must pin a language or move with the catalog.

### Risks and gaps

- No legal entity has a stored locale. Until one exists, `id-ID` is the only value.
- Users and parties store a time zone but no language.
- API errors already carry a `code`; they do not carry parameters for translation.
- An audit module was not found under `framework/modules`; point 6 binds whatever records audit
  messages.

### Follow-ups in code (not done here)

- Store the user's language and the tenant default.
- The catalog, the language switch, and `lang` on the document element.
- A CI check that both catalogs satisfy the key type, and a rule against literal interface text.
- Message codes with parameters in API errors.
- `formatDecimal`, date formatting, and `formatCount` take the entity locale and the interface
  language explicitly.
- A language per party or template for outbound documents.

## Validation

Removing a key from one catalog fails CI. The same amount renders identically in both languages.
Chunk budgets of 200,000 bytes still hold.

## Related Documents

- [ADR-0016](./0016-isolate-jurisdiction-localization.md)
- [ADR-0111](./0111-sequence-localization-id-on-public-contracts.md)

## Implementation status

Compared with the code on 2026-12-25.

- [x] The words of situations in both languages
- [ ] All other screens: they are in English only
- [ ] A language per user, with the default of the tenant (decision 2)
- [ ] The language of an outgoing document on an invoice. The purchase order e-mail has it (ADR-0189)
