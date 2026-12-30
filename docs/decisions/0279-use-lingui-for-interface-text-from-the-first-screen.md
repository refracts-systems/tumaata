# ADR-0279: Use Lingui for Interface Text from the First Screen

- Status: Accepted
- Implementation: Partial (the copy of the Solid package; the rest comes with the first screen)
- Date: 2026-12-30
- Amends: ADR-0144 (decision 7 and its approach: tumaata's own typed catalog), ADR-0180 (decisions 3 and 7,
  and "A library": how text is written, and when `.po` starts)
- Compatible with: ADR-0016, ADR-0091, ADR-0173, ADR-0273, ADR-0280 (the same handling for Skullet)
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/frontend.md`, `docs/documentation-boundaries.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Interface languages: [`./0144-adopt-indonesian-and-english-interface-languages.md`](./0144-adopt-indonesian-and-english-interface-languages.md)
> - Who owns a word: [`./0180-let-each-module-own-the-words-of-its-codes.md`](./0180-let-each-module-own-the-words-of-its-codes.md)
> - Current rules: [`../architecture/frontend.md`](../architecture/frontend.md)

## Context

ADR-0144 chose a catalog of tumaata's own, in TypeScript. ADR-0180 kept `.po`, the file format that translation
tools read, for the day a translator or a third language comes, and named Lingui as the first candidate once it
supports Solid 2.

The owner decided on 2026-12-30 to use Lingui from the first screen. Almost every screen is still English
only, and the screens are built from January 2027. Starting now means that no text is written in one form
and converted later, which ADR-0180 lists as a cost. It also opens the translator's path to people who do not
write code, which a large ERP needs.

The published `@lingui/solid` 6.13.0 accepts Solid 1.8 or 1.9 only. The owner has an open draft that moves it to
Solid 2: [lingui/js-lingui#2787](https://github.com/lingui/js-lingui/pull/2787).

## Decision

1. **Interface text uses Lingui from the first screen that is built or rebuilt.** Existing English screens move
   when they are rebuilt, not before.
2. **All wording lives in `.po` files, one per language, beside the feature or module that owns it.** Code holds
   an identifier, a comment, and values. It holds no wording, in any language. ADR-0180 still decides who owns a
   word.
3. **Identifiers are written by hand and stable**, as ADR-0180 decision 4 says: `sales.order.save_draft`.
   They are registered as a closed union, so an unknown one is a type error.
4. **The definition travels with the text.** ADR-0180's one-line definition is the comment of the message, and a
   translator reads it above the text in the `.po` file. A comment is required for a code's name, and for screen
   text only where the words do not explain themselves.
5. **No language is the source.** `sourceLocale` is not set, because Lingui does not count a missing text in that
   language. `fallbackLocales` is `false`. ADR-0144's rule stays: no fallback to the other language.
6. **CI and the build prove completeness.** `lingui check sync` finds text that was not extracted,
   `lingui compile --strict` finds a missing translation, and the Vite plugin runs with `failOnMissing`.
7. **tumaata adds one check of its own:** the languages of a message use the same placeholders and the same
   element tags. Lingui does not check this.
8. **Screens reach text through one door, `apps/web/src/shared/i18n`.** Only that folder imports Lingui's
   runtime. A lint rule rejects literal text in components.
9. **Figures, money, and dates are passed in already formatted** in the entity's locale (ADR-0144 decision 3).
   ICU is used to choose a plural form, not to format money or dates.
10. **Terms of law keep their local name** in every language (ADR-0180 decision 10).

### The Solid 2 package

Until Lingui releases a version for Solid 2, its Solid package is kept in this repository:

- The folder is `packages/lingui-solid`, and the package keeps the name `@lingui/solid`. When the release comes,
  the folder is deleted and no import changes.
- It holds the source and tests of the draft at one named commit, with Lingui's MIT license. The tested commit is
  `5837903f08f035868d4a98809bab4b8c092876e5`.
- A fix goes to the draft first and is copied from there. tumaata adds no behavior of its own.
- Every other Lingui package comes from npm.
- The folder arrives before its first consumer. ADR-0091 decision 4 would wait for it; the owner chose on 2026-12-30 to
  have the copy in place, as with Skullet (ADR-0280).

It is deleted when an npm release of `@lingui/solid` accepts Solid 2 and passes the same tests. If the draft is
rejected, the owner decides again between keeping the copy and binding `@lingui/core` directly.

### What stays outside

- **Words that the server uses.** `erp/modules/situations/src/words.ts` keeps both languages, and the web still
  receives them with the generated contracts. E-mail also uses them, so they move to `.po` in a change of their own.
- **Printed documents** follow ADR-0144 decision 5 and the localization rules.
- **What a tenant enters** is data and is not translated.

## What was tested

On 2026-12-30, in a project outside this repository, with tumaata's versions: Solid 2.0.0, its Vite plugin
3.0.0, Vite 8.2.2, and Lingui 6.13.0. The draft was developed against Solid 2.0.4.

| Question                                                             | Result                                                                                                                   |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| Do the draft's unit tests pass on Solid 2.0.0?                       | Yes, 58 of 58                                                                                                            |
| Does a language switch update the screen without rebuilding it?      | Yes. The same button element stayed, and the counter kept its value                                                      |
| Does one missing English text fail?                                  | Yes, in `compile --strict` and in the Vite build                                                                         |
| Does text that was not extracted fail?                               | Yes, in `check sync`                                                                                                     |
| Is an unknown identifier a type error?                               | Yes, with the closed union registered                                                                                    |
| Can a name and its definition be extracted from a plain module file? | Yes, with a `/*i18n*/` mark                                                                                              |
| Does each language load on its own?                                  | Yes, one chunk per language                                                                                              |
| What does it cost to download?                                       | About 9 kB compressed, once: 21.1 kB against 12.1 kB without Lingui                                                      |
| Is a wrong placeholder or a lost element tag found?                  | **No.** `compile --strict` and `check sync` both pass                                                                    |
| Does the macro `t({ id, values })` pass its values?                  | **No.** TypeScript rejects `values` there. If the type error is ignored, the build drops them and the screen shows `NaN` |

The last two are the reasons for decisions 7 and 8. Both are in Lingui's own published packages and also happen
without the Solid package. The door offers one function that takes an identifier and values, so a screen does not
need the macro for them.

Not tested: the draft's own server rendering and hydration tests on these versions (tumaata does not render on
a server), tumaata's real application, and a translation tool opening the files.

## Alternatives Considered

- **Keep the own catalog and convert when a translator comes** (ADR-0144). It has no dependency, and types find a
  wrong value. It was the advice given to the owner. It leaves every sentence to be converted later.
- **Wait for the Lingui release.** Its date is unknown, and the screens start in January.
- **Bind `@lingui/core` with tumaata's own Solid code.** The code would be small, but it repeats what the draft
  already does and tests.
- **Install the draft from its branch.** A branch moves and can disappear; the copy has a fixed commit and runs
  its tests here.
- **Name the package `lingui-solid-2`.** Every import would change on the day the release arrives.
- **Generated identifiers**, which Lingui prefers. They change when the wording changes, and the server sends
  codes.

## Consequences

### Positive

- A translator works in a `.po` file with the definition beside each text and never opens TypeScript.
- A third language is a new file, checked in the same way.

### Negative

- The names and types of a message's values are no longer checked by TypeScript, as ADR-0180 decision 5 had it.
  Decision 7 compares the languages with each other, not with the code.
- A developer runs the extraction after adding text and fills both languages before CI passes.
- About 9 kB more to download, and several development dependencies.
- tumaata carries a copy of code that others own until the release.

### Risks

- The draft may change before it is merged, or not be merged.
- Changing wording so that its meaning changes, under the same identifier, is still found only by review.

## Validation

- Removing one text from either language fails CI.
- Changing a placeholder in one language fails CI.
- Literal text in a component fails the lint.
- Deleting `packages/lingui-solid` after the release changes no import.

## Implementation status

- [x] `packages/lingui-solid`, with its 58 unit tests in continuous integration
- [ ] The Lingui configuration and `apps/web/src/shared/i18n`, with the first screen of
      January 2027, the list of situations (ADR-0280 decision 8)
- [ ] The CI steps and the check of placeholders and tags
- [ ] The lint rule against literal text
- [ ] The words of `src/words.ts` in `.po`

## References

Read on 2026-12-30:

- [Lingui: draft for Solid 2](https://github.com/lingui/js-lingui/pull/2787): the source, tests, and documentation of
  its branch were read; the discussion on the page was not.
- [`@lingui/solid` on npm](https://www.npmjs.com/package/@lingui/solid): version 6.13.0 and its peer dependencies.
- ADR-0180 lists what was read about SAP Commerce, which keeps one file per extension and language. No source was
  found that names `.po` as SAP's format.
