# ADR-0282: Give Each Meaning One Icon, and Show a Language by Its Code

- Status: Accepted
- Implementation: Not built (the mockups follow it; the application follows from January 2027)
- Date: 2026-12-31
- Amends: ADR-0077 (when a menu has icons, the filled form for the selected place, the two-tone direction, the Nucleo
  license)
- Compatible with: ADR-0144, ADR-0158, ADR-0253, ADR-0269
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `docs/architecture/design-system.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Iconography: [`./0077-adopt-tumaata-iconography-system.md`](./0077-adopt-tumaata-iconography-system.md)
> - Status signs: [`./0269-read-status-from-form-and-word.md`](./0269-read-status-from-form-and-word.md)
> - Board: `docs/design/tumaata/mockups/PR-8-ikon.dc.html.txt`

## Context

ADR-0077 chose Phosphor behind semantic names. It did not say when a menu has icons, and the mockups did not follow it: they
held about 60 own drawings in seven stroke widths, with a bell drawn in two ways and a padlock in three. The mockup and the
code also disagreed. Purchasing was a cart in one and a clipboard in the other.

The maintainer plans to buy Nucleo icons and asked whether the outline can become two-tone later. The repository is public
under Apache-2.0, so the license of a paid set matters before the purchase.

## Decision

1. **The first level always has an icon.** This holds for each place in the spine, each group of settings, and the account
   menu.
2. **The second level has none.** Its names are indented to the name above them.
3. **An icon always stands with a word.** Six buttons may stand alone: close, search, notifications, more, open and fold, and
   the width of the spine. A tool in an editor toolbar may too. Each has an accessible name and a tooltip.
4. **One meaning has one picture, and one picture has one meaning.** A new meaning is registered first. A storefront is a
   supplier, so a branch is a map pin. A shield is security, so governance is a pair of scales. Every add-on is a puzzle
   piece.
5. **An icon takes the color of its text.** A flow color is only for a flow, and a status color only for a status.
6. **If nobody finds a picture in five seconds, use the word.**
7. **Outline is the normal form, filled is the selected place.** In the spine, the open flow is filled too when one of its
   stages is selected. The sign for "held" is also filled, because its two bars do not read as an outline at 14px.
8. **A language is shown by its code and its own name,** such as "ID Indonesia". A flag is only for a country: a legal entity,
   an address, or a telephone code.
9. **Two-tone is the direction for later.** Normal becomes outline with a neutral second tone, and selected stays filled. At
   14 and 16px an icon keeps one tone. The second tone is never a status color.
10. **Phosphor stays the set in this repository.** Nucleo is not added to it before its license is clear for a public
    repository.

A logo, a flag, an illustration, a chart, and the tick inside a checkbox are not icons, so these rules do not apply to them.

## The Nucleo license, read on 2026-12-31

- The [standard license](https://nucleoapp.com/license) allows up to 100 icons in public source files. The registry uses 122.
- The page does not say whether four styles of one icon count as one or four, and does not mention a private package that a
  public repository installs at build time. Both questions go to Nucleo before the purchase.
- The [React packages](https://nucleoapp.com/react-packages) need a license key, also in CI. The page names no Solid package,
  so the sprite would be built from the SVG files.
- [UI icons](https://nucleoapp.com/ui-icons) come as outline, fill, and a duotone of each, on an 18px grid.

## Alternatives

- **Icons on every line of a menu.** Twenty pictures in a column cannot be told apart: users, roles, and teams all become
  people.
- **Filled everywhere.** Then the filled form can no longer say "you are here". It is not faster to recognize either: in
  [a test with 1,260 sessions](https://www.viget.com/articles/are-hollow-icons-really-harder-to-recognize-a-research-study/),
  only white outlines on black were slower, by about 0.17 seconds.
- **A flag for each language.** A flag is a country, and English would have to pick one. The
  [W3C](https://www.w3.org/International/questions/qa-link-lang.en.html) advises against it.
- **Buy Nucleo now and commit it.** 122 icons are over the limit for public files.

## Consequences

- The registry changes in January 2027: purchasing becomes a cart and accounting one book, and `users-three` keeps only the
  meaning "access". Service, governance, projects, branches, add-ons, language, and display are new.
- Two-tone needs work in the sprite, the adapter, and `Icon`. Today the variant `duotone` shows the regular picture.
- A change of set still leaves the screens alone, because they use semantic names. Each of the pictures needs a new look by
  eye.

## Implementation status

- [x] The mockups of the work screens and the primitives use Phosphor, and `PR-8-ikon` shows the rules
- [ ] The registry and the menus of the application, from January 2027
- [ ] The answer of Nucleo about its license
- [ ] Two-tone
