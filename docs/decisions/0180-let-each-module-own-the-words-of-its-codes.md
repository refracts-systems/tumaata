# ADR-0180: Let Each Module Own the Words of Its Codes

- Status: Accepted
- Implementation: Partial
- Implemented in: `720a884d` (2026-12-24)
- Date: 2026-12-20
- Amends: ADR-0144 (decision 7 and its approach: who owns interface text and how it is identified)
- Compatible with: ADR-0016, ADR-0109, ADR-0173, ADR-0176, ADR-0178
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0279 (decisions 3 and 7, and "A library": Lingui and `.po` from the first screen)
- Changes: `docs/architecture/frontend.md`, `docs/documentation-boundaries.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Interface languages: [`./0144-adopt-indonesian-and-english-interface-languages.md`](./0144-adopt-indonesian-and-english-interface-languages.md)
> - Current rules: [`../architecture/frontend.md`](../architecture/frontend.md)
> - Words and tone: [`../design/DESIGN.md`](../design/DESIGN.md)

## Context

A proposal of 2026-12-20, "Domain-Driven Semantic Localization", would replace ADR-0144. It wants
messages owned by domain modules, stable explicit identifiers, no default language, structured
context for translators, completeness in every channel, and a `@tumaata/localization-core` package.
Its stated position is developer-led, with a controlled path for translators.

**The ownership problem is real.** The names of the three situation types are written twice and
already differ:

| Type                 | Web (`features/situations/texts.ts`)    | E-mail (`communication/src/escalation-email.ts`) |
| -------------------- | --------------------------------------- | ------------------------------------------------ |
| `receivable_overdue` | Faktur lewat jatuh tempo                | Piutang lewat jatuh tempo                        |
| `bill_mismatch`      | Tagihan pemasok berbeda dari penerimaan | Tagihan tidak cocok dengan pesanan               |
| `approval_waiting`   | Persetujuan terlalu lama menunggu       | Persetujuan menunggu terlalu lama                |

Each copy is complete and type-checked, so no check finds the difference. ADR-0144 says that both
languages must be complete, but not who owns a word that several screens and e-mails use.

**Part of the proposal already exists.** ADR-0144 has no source language: both languages are typed
against one key type. Text is kept per feature, not in one catalog. Server message codes are already
prefixed by module, such as `situations.next_step.open_bill_variance`.

**Part of it would weaken what exists.** Its `MessageId` is a branded string and its resolver takes
`Record<string, unknown>`. Today the codes are a closed union that reaches the web through the
generated contracts, so a missing text or a wrong parameter is a type error, not a run-time failure.

## Decision

1. **The module that defines a code owns its words.** Statuses, types, reasons, and severities are
   named once, in Indonesian and English, beside the code in the owning module and exported through
   its `mod.ts`. Every screen, e-mail, and report uses those words.
2. **The web receives these words with the generated contracts.** It does not import a module. The
   words are plain text without parameters, so they can be generated as data.
3. **A sentence belongs to the application that shows it.** Screen text stays with its web feature,
   and e-mail text with the module that sends it. Sentences with values stay typed functions. Each
   language writes the whole sentence, never fragments joined in code, and receives figures and dates
   already formatted.
4. **Identifiers are explicit and stable.** A code shared outside its module is named
   `module.subject.name`. A better wording keeps the code; a different meaning gets a new one.
   Identifiers stay closed unions, never open strings. Text inside one feature needs no global name.
5. **Completeness is proved before release.** A text missing in either language fails the type check,
   in the web and on the server. An unknown code, for example from a newer server, fails when the
   response is decoded, like any other contract error. Nothing throws while a screen is drawn.
6. **Every owned word has a one-line definition.** The module writes it beside the code: what the word
   means in this field of business, and how it differs from a near word. Screen text needs a note only
   where the words do not explain themselves, or where space is limited.
7. **Developers lead; translators get a controlled path.** Codes, parameters, and meaning change only
   in code. When a translator who does not write code joins, or a third language is added, texts are
   exported to a translator format such as `.po` and imported through the same checks. A translator
   changes wording, never an identifier.
8. **Interface text and business content stay separate.** What a tenant enters, such as item names
   and custom field labels, is data owned by its module and stays as entered (ADR-0144 decision 4).

9. **The definition is the source of meaning, not a language.** Indonesian and English are both written
   from it. Identifiers use English because the code does; an identifier is a name, not a translation
   source. Where one word covers two concepts, each concept gets its own code.
10. **A term defined by a country's law keeps its local name in every language.** English adds a short
    explanation, for example "Faktur Pajak (Indonesian tax invoice)". The localization extension of
    that country owns the term (ADR-0016, ADR-0111). Core modules keep neutral concepts such as
    withholding, and a local document is never shown as if it were the neutral one.

All other decisions of ADR-0144 stay: the two languages, the user's choice, figures in the entity's
locale, outbound documents in the party's or template's language, and no fallback to the other
language.

### Why decisions 9 and 10

- German "Gutschrift" names two documents: the self-billing invoice that the buyer issues under VAT
  law, and, in everyday use, the supplier's correction of an invoice. One translated word would join
  them.
- An Indonesian "bilyet giro" is an order to transfer money between accounts. Unlike a cheque, it
  cannot be paid in cash, so "cheque" would be wrong.
- "Termin" is used for payment terms and for an instalment. `DESIGN.md` already settles it: "syarat
  pembayaran" is payment terms, and "termin" is a milestone or instalment invoice.

## Not Decided Here

- **A library.** None is adopted. Lingui is the first candidate when decision 7 is triggered, once a
  release supports Solid 2. Its run time falls back to another language, so CI would have to run
  `lingui check missing --mode catalog`. Paraglide is the alternative.
- **Translating business content.** It would be a new feature and needs a named user.

## Alternatives Considered

- **Supersede ADR-0144 with the proposal.** It does not restate ADR-0144's rules on figures,
  outbound documents, and recipients' languages, so they would be lost.
- **A `localization-core` package with definitions, projections, and a resolver.** It repeats at run
  time what the type checker already proves, and needs a first consumer (ADR-0091 decision 4).
- **A required semantic description for every message.** For "Simpan" it adds nothing and is a third
  text to keep correct. The definition is worth its cost for the few shared words (decision 6).
- **ICU MessageFormat for all text now.** It adds a parser, and two languages need only simple plurals.
  Its successor, MessageFormat 2, also makes the syntax a poor thing to fix early. The choice belongs
  with the translator format in decision 7.
- **A hard failure at run time.** One missing label would stop a person from opening an invoice.
- **Keep ADR-0144 unchanged.** The two copies above show that names drift without an owner.

## Consequences

### Positive

- A status or type has one name in every channel.
- A third language or a translator tool can be added without renaming identifiers.

### Negative

- Server modules now hold interface words in two languages, and someone must write their definitions.
- Sentences written as functions must be converted before they can be exported to a translator format.

### Risks

- A developer may reword a text so that its meaning changes but keep the code. Only review finds it.

## Validation

- Removing one word in either language fails the type check.
- The situation list and the escalation e-mail show the same name for each type.

## Implementation status

Accepted on 2026-12-24 under the owner's delegation of that day. The current rule is in
[`frontend.md`](../architecture/frontend.md#language-and-locale).

- [x] The names of the situation types and severities, in `erp/modules/situations/src/words.ts`. The list on
      the screen and the escalation e-mail use them. The web wording was kept, because it says what is
      wrong: "faktur" is the document to open, while "piutang" is a balance, and the bill is compared with
      the receipt.
- [ ] The words of other modules, each when a second screen, e-mail, or report shows the same code. Until
      then one copy cannot drift.
- [ ] A translator format (decision 7): from the first screen, by ADR-0279.

ADR-0144 is itself mostly unbuilt: the application is English only outside the situations feature, and
no user language is stored.

## References

Read on 2026-12-20:

- [ERP5: translation](https://osoe-project.nexedi.com/erp5-HowTo.Translate?format=pdf) separates
  interface text from user content. Its team built the glossary after the application and reports
  duplicate and inconsistent terms as the result; it now asks for a small glossary of defined terms per
  business field first. This supports decisions 1, 6, and 8. ERP5 uses English as its reference
  language and cannot give one English term two translations, which explicit codes avoid.
- [SAP Commerce: localization](https://help.sap.com/docs/SAP_COMMERCE_CLOUD_PUBLIC_CLOUD/aa417173fe4a4ba5a473c93eb730a417/8bfc204086691014a345f64b08505839.html)
  keeps one file per extension and language, with keys named after the type and attribute, which
  supports decisions 1 and 4. It also shows how two fallback mechanisms can mix languages on one page.
- [ICU: formatting messages](https://unicode-org.github.io/icu/userguide/format_parse/messages/)
  asks for whole messages instead of joined fragments, and recommends formatting values separately.
- [SimpleLocalize: context](https://simplelocalize.io/blog/posts/context-in-localization/), a vendor
  article, recommends descriptions, comments, and a glossary.
- [Bank Indonesia: bilyet giro](https://www.bi.go.id/id/edukasi/Pages/Apa-itu-BIilyet-Giro.aspx) and
  [Lexware: Gutschrift](https://www.lexware.de/wissen/faktura-warenwirtschaft/gutschriften-korrekt-handhaben/)
  were seen as search summaries only. Check the law itself before building either document.
- [Microsoft: contextual metadata](https://learn.microsoft.com/en-us/globalization/internationalization/contextual-metadata)
  recommends notes for translators.
- [Lingui: explicit and generated identifiers](https://lingui.dev/guides/explicit-vs-generated-ids)
  describes both and favours generated ones. Explicit identifiers fit here because the server sends
  codes.
- [Mailman message identifiers](https://www.usenix.org/legacy/events/usenix2003/tech/freenix03/full_papers/warsaw/warsaw_html/node5.html)
  supports explicit identifiers, but falls back to a default text, which ADR-0144 forbids.
