# ADR-0295: Let a Tenant Choose How a Flow Looks in the Menu

- Status: Accepted
- Implementation: Partial (the mockup; the application comes with the process track)
- Date: 2027-01-01
- Amends: ADR-0253 (its consequence that a flow made by a tenant always takes the shared color)
- Compatible with: ADR-0177, ADR-0179, ADR-0275, ADR-0282
- Amended by: ADR-0301 (decision 1, the order of the stages and added pages also belong to the flow)
- Supersedes: None
- Superseded by: None
- Changes: `docs/architecture/design-system.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The colors of flows: [`./0253-group-the-spine-by-flow-color.md`](./0253-group-the-spine-by-flow-color.md)
> - The color values and color vision: [`./0275-keep-warm-colors-for-status-and-offer-color-vision.md`](./0275-keep-warm-colors-for-status-and-offer-color-vision.md)
> - One meaning, one icon: [`./0282-give-each-meaning-one-icon.md`](./0282-give-each-meaning-one-icon.md)
> - Design system: [`../architecture/design-system.md`](../architecture/design-system.md)

## Context

On 2027-01-01 the owner asked that the icon of a flow can be changed and that the roles that see it can be chosen, and asked whether
its color can change too. Until now a flow that a tenant made got one shared color and one shared icon, so two such flows
differed only by name.

A free color would break two rules. The color of a flow is also the color of its documents, and each color has a value for
two themes and three kinds of color vision that was checked before the release.

## Decision

1. **The name, the short name, the icon, the color, and the roles that see a flow belong to the flow, not to a version.** Saving them takes
   effect at once for every version, needs no approval, and is recorded with who changed what. A published version stays as it is. The name stands in the open menu and in titles; the short name of at most ten
   characters stands in the collapsed menu. The form shows both, side by side, with a picture of each menu.
2. **The icon comes from a fixed list,** and two flows of one tenant never share one. The list leaves out every picture that
   already has another meaning (ADR-0282). An icon shows its word beside it.
3. **A flow that a tenant made takes one of the five flow colors.** Each is offered with the kind of work it stands for, such as
   green for sales. Two flows may share a color; the icon and the name tell them apart.
4. **The color of a built-in flow is fixed,** because its documents have the same color on every screen. Its icon can change, and
   every place that shows the flow reads the icon from the flow.
5. **Choosing a role shows the flow in the menu and gives no right.** Rights to open and change documents stay with the role. A flow
   that is in force always has at least one role.
6. **A role that works on a step but does not see the flow is a warning,** not an error. Its tasks still arrive in "Perlu tindakan".

## Alternatives Considered

- **Any color.** It can equal a status, fail the contrast, or look like another flow to a person with color blindness.
- **More fixed colors.** Each needs six values and must stay at a distance of 9 from all others. No one has asked for a sixth yet.
- **An uploaded icon.** Its style, weight, and filled form would differ, and a file from outside must be checked.
- **Store these four in a version.** A new icon would then need a draft and an approval, and old documents would show the old one.

## Consequences

- An administrator can change what every role sees at once. The record of the change is the protection.
- The screens, search, and settings must read the icon from the flow instead of a fixed name.
- When all sixteen icons are taken, the list has to grow first.

## Implementation status

- [x] The mockup `E4-atur-alur`
- [ ] Storage, the rules above on the server, and the audit record
- [ ] The application
