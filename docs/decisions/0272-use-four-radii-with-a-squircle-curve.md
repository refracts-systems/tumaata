# ADR-0272: Use Four Radii With a Squircle Curve

- Status: Accepted
- Implementation: Not built (decided and drawn on the reference boards)
- Date: 2026-12-29
- Compatible with: ADR-0158, ADR-0177, ADR-0256
- Amends: ADR-0177 (the radius of the sheet: 18px instead of 16px)
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0290 (the curve is drawn by CSS, without a script, and outlined buttons have it too)
- Changes: `docs/design/DESIGN.md`, `docs/design/tumaata/tokens.json`, the boards of page 0

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The three layers: [`./0177-draw-the-frame-as-one-plane-and-the-work-as-one-sheet.md`](./0177-draw-the-frame-as-one-plane-and-the-work-as-one-sheet.md)
> - The board: `DS-sudut` on page 0 of the design canvas

## Context

The 59 mockup boards use 25 different corner radii. A button has 10px and the field beside it 12px, at the same height. A
chip inside a field and the field itself do not have parallel curves. The maintainer compared the current radii with Odoo 17
(4 and 6), SAP Horizon (4, 8, and 12), and an outside proposal (3 to 12 with a squircle curve) on the same dense screen on
2026-12-29, chose the scale below, and chose squircle-js for the curve.

A native CSS squircle changes the size of the corner as well: `corner-shape: squircle` at 6px looks like a circular corner of
3.3px. Firefox does not support it, so the same page would look different there.

## Decision

1. **There are four radii: 6, 10, 14, and 18px.** 6 is a chip, a checkbox, and a marker. 10 is a button, a field, and an option
   in a menu. 14 is a row, a card, a menu, and a picker. 18 is the white sheet and a pop-up. A count, a face, and a switch are
   fully round. A table cell, and a side that touches the edge of the screen, have no radius.
2. **An object that sits 4px inside another has a radius 4px smaller,** so the two curves are parallel. With a gap over 8px the
   scale above decides.
3. **10, 14, and 18 have a squircle curve with a smoothing of 0.6; 6 stays circular.** At 6px the two differ by less than
   0.1px, and one screen can hold hundreds of them.
4. **The curve is the one squircle-js draws, from `figma-squircle`.** It keeps the size of the corner, so the numbers do not
   change, and it is the same in every browser. The application uses it behind one component of its own.
5. **Only the background layer is clipped, never the control.** Clipping the control also cuts off its focus ring and its shadow.
   A thin line is a second clipped layer, one pixel inside the first.
6. **The plain `border-radius` with the same number stays under it,** for the first paint and for a browser without the script.

## Alternatives

- **Keep the circular curve.** The difference at a button is about 0.2px. It costs nothing, but the maintainer prefers the curve.
- **`corner-shape: squircle`.** No script, but it needs other numbers and does not work in Firefox. Look at it again when every
  supported browser has it; the component of decision 4 is then the only place to change.
- **The smaller radii of Odoo, SAP, or the outside proposal.** A 10px corner takes about 2% of the area of a button, so smaller
  radii do not make a screen denser. The height of the rows does.

## Consequences

- `@squircle-js/solid` 0.1.0 asks for Solid 1.8 or later in version 1, and the application runs Solid 2. Until it has a release
  for Solid 2, the component calls `figma-squircle` 1.1.0 directly. This package has no dependency on a UI library and has the
  MIT license. The dependency is added when the component is built, not before.
- Every clipped object follows its own size with a `ResizeObserver`. Long lists clip the list, not each row, unless a row is a
  tile of its own.
- The focus ring and the shadow keep a circular corner. They differ from the background by less than 0.3px.

## Implementation status

- [x] The boards of page 0
- [x] The four radii on the screens of pages 1 and 2 and the primitives of the canvas
- [x] The squircle curve on those screens; fields, outlined buttons, and containers that clip their content keep a plain arc
- [ ] The application, from January 2027
