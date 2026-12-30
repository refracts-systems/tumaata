# ADR-0275: Keep Warm Colors for Status and Offer Color Vision as a Setting

- Status: Accepted
- Implementation: Not built (decided and drawn on the board `DS-tema-gelap`)
- Date: 2026-12-29
- Compatible with: ADR-0246, ADR-0256, ADR-0269, ADR-0270
- Amends: ADR-0253 (the color values of Beli ke bayar and of every other flow), ADR-0274 (decisions 1 and 2: the value of red, and one olive check)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/design/tumaata/tokens.json`, the boards of page 0, the board of the account mockup

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The flows in the spine: [`./0253-group-the-spine-by-flow-color.md`](./0253-group-the-spine-by-flow-color.md)
> - The meanings: [`./0274-give-messages-seven-meanings-and-two-colors.md`](./0274-give-messages-seven-meanings-and-two-colors.md)

## Context

The red of a failure `#B23B12` was almost the orange of Beli ke bayar `#A34A24` and of the SAL chip `#AE522C` (CIEDE2000 distance 4
and 5). Flows and object types had two unrelated sets of colors, so a purchase was orange in the spine and blue on its chip. For a
person with red-green color blindness several pairs were the same color. The maintainer asked whether color blindness needs new
columns or an algorithm, and wants light and dark to combine with each type.

## Decision

1. **Red, orange, and yellow belong to a status.** No flow and no object type has them. Beli ke bayar is plum and every other flow
   is teal, both muted to the level of the stock blue so that they fit the sage of the product. Red is a pure red and stays the
   strongest color on a screen.
2. **An object type takes the color of its flow:** SAL sage, PRC plum, INV blue, FIN gray, and HRD teal.
3. **Work that has just succeeded has an olive check,** only in the message that follows the button. A row that is done stays
   neutral.
4. **Theme and color vision are two settings** that combine freely: light or dark, and standard, red-green, or blue-yellow. This
   gives six columns. Red-green serves both protan and deutan. The setting belongs to the person's own account, beside the theme.
5. **Color vision changes only the colors of statuses, flows, and object types.** Surfaces, text, buttons, the logo of a customer,
   photos, and printed documents stay the same.
6. **The values are chosen and checked before a release,** never recolored while the application runs. The check is a contrast of
   at least 4.5:1 for text and a distance (CIEDE2000), in simulations of that vision, of at least 18 between two statuses and 9
   between any two colors of the set. A column passes only when it passes in every model. Red-green uses Machado and others (2009),
   Viénot and others (1999), and Brettel and others (1997). Blue-yellow uses Brettel and Machado, and Brettel decides, because
   Viénot does not describe that vision. All of them run on linear RGB at full strength. The HCIRN method is not used.
7. **The mark and the word stay in every column.** Many people do not know that they are color blind, so no one needs the setting
   to understand a screen.

| Role               | Light     | Light, red-green | Light, blue-yellow | Dark      | Dark, red-green | Dark, blue-yellow |
| ------------------ | --------- | ---------------- | ------------------ | --------- | --------------- | ----------------- |
| Failed, late       | `#BA1A2B` | `#840028`        | `#CC273B`          | `#FF9AA2` | `#E4856E`       | `#FF818C`         |
| Held, warning      | `#7A4B00` | `#AC4D07`        | `#714C19`          | `#E6C27A` | `#FFD54F`       | `#F2D579`         |
| Just succeeded     | `#506E2C` | `#437967`        | `#677243`          | `#B3CC8E` | `#7AEDC5`       | `#B5DB95`         |
| Order ke kas, SAL  | `#3E574F` | `#2D5845`        | `#214D44`          | `#8FB3A5` | `#92AD9E`       | `#8FAD9D`         |
| Beli ke bayar, PRC | `#784E7C` | `#59406E`        | `#6A4C7F`          | `#CFB5D3` | `#DEBAD0`       | `#C993B0`         |
| Persediaan, INV    | `#3A6594` | `#236BA5`        | `#576885`          | `#9CC0E6` | `#92CAFF`       | `#94C3EF`         |
| Pembukuan, FIN     | `#5F5F67` | `#43444B`        | `#48454C`          | `#B9C2BE` | `#92A2A9`       | `#C3C2BF`         |
| Other flows, HRD   | `#287684` | `#2D6C71`        | `#0C747E`          | `#94C5CF` | `#54ABC9`       | `#51ADBB`         |

The tints and the marked items are in `tokens.json` (`color.flow.spine`, `color.vision`).

## Alternatives

- **One simulation model.** The first values passed only Machado. In Brettel three columns were just under the limit, the lowest
  at 17.0 between statuses and 7.7 between any two colors. Shifts of at most 0.8 in 18 values closed the gap.
- **An algorithm that recolors the screen.** It also moves logos and photos, its contrast is unknown until someone looks, and the
  result is harder to test. We use simulations, but only as a check.
- **One set for everyone.** With standard colors the smallest distance for red-green is 3 to 4 between statuses. A set
  that fits every vision would move the standard colors away from the sage of the product.
- **A theme for each combination in one list.** Six names in one list hide that the two choices do not depend on each other.
- **Only a new red.** The orange of a flow would still sit beside the amber of a warning.

## Consequences

- The smallest distance between two statuses grows from 4 (light) and 3 (dark) to 18 for red-green, and from 14 (light) and 10
  (dark) to 18 for blue-yellow. These are the lowest figures of all models.
- At partial strength (Machado 0.3 to 0.7) every column still passes, except the dark blue-yellow column at 0.3: 17.1 between
  a warning and a success, where the standard column has 17.0. The mark and the word cover it.
- A simulation says nothing about cataract, low vision, or glaucoma. There the contrast of decision 6 and the marks protect.
- About 2,100 color values in 53 mockups still have the old colors. They change together with the radii and the words.
- A new flow or status color needs a value in all six columns, and the check of decision 6.
- The distances come from a simulation. People with color blindness have not tried the columns yet.

## Implementation status

- [x] The boards of page 0, and the setting in the mockup `PR-7`
- [x] The normal-vision colors on the screens of pages 1 and 2 and the other primitives
- [x] The two color-vision columns on those screens, with the setting on the board `E11` and in `PR-7`
- [ ] The application, from January 2027
