# ADR-0249: Show the Customer's Logo in the Shell

- Status: Accepted
- Implementation: Not built (decided and drawn in the mockups)
- Date: 2026-12-28
- Compatible with: ADR-0162, ADR-0173, ADR-0248
- Amends: ADR-0246 (decision 7, what stands in the top bar)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Our logo: [`./0246-draw-the-name-as-the-logo.md`](./0246-draw-the-name-as-the-logo.md)
> - The logo on documents: [`./0173-let-tenants-configure-print-layouts.md`](./0173-let-tenants-configure-print-layouts.md)

## Context

SAP Fiori puts the logo that the administrator sets, usually the company's, in its shell bar. The top bar of tumaata had
room for the product name only. The maintainer said on 2026-12-28 that showing the customer's logo is important.

## Decision

The maintainer asked for the customer's logo. The rules below were delegated.

1. **The customer's logo takes the place of our name** at the top left. It is scaled to fit 144 by 32px and starts at the
   same edge as the flow names. Without a logo, our name stays.
2. **There is one logo for the tenant, the same in every tab.** The company of a tab is already in the scope phrase
   (ADR-0162). The logo of a legal entity belongs to its documents (ADR-0173).
3. **Our "t" moves to the foot of the spine.** Sign-in, the browser tab, and the app icon stay ours.
4. **The colors of the logo do not change, and they do not change the interface.** There is no tenant color for buttons
   or states, because color carries meaning.
5. **Two more files are optional:** a light version for the dark theme, and a square version for the narrowed spine.
   Without the first, the logo stands on a white plate in the dark theme. Without the second, it shrinks to 72px wide.
6. **The place is never empty.** If the image does not load, the company's name stands there as text. The name is also the
   text alternative of the image.
7. **The file is SVG or PNG, at most 1 MB.** The server checks the content, not the name of the file, and serves a PNG
   that it made from it, so no script or link inside an SVG reaches a browser. The file is a tenant-scoped, hashed asset,
   the same kind as the logo on a print layout.
8. **Changing it needs a capability of its own,** denied by default, and each change is in the history of the settings.

## Alternatives

- **Our name and the customer's logo side by side.** The column has room for one of them.
- **A logo that follows the company of the tab.** The top left of the screen would change with each tab.
- **Let the logo set the color of buttons.** A red brand would make every button look like a warning.
- **Only the company's name as text.** It is already in the scope phrase.

## Consequences

- Print layouts and the shell need the same asset store. Building it closes an open item of ADR-0173 as well.
- A very wide or very tall logo becomes small. The settings show the result on the light and the dark frame before saving.

## Implementation status

- [x] The mockups: the settings (`E11`) and the board `LG-Logo-pelanggan` on the canvas
- [ ] The asset store, the setting, and its capability
- [ ] The application: the shell is not built yet (ADR-0159)
