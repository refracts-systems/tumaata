# ADR-0290: Draw the Squircle Curve Without a Script

- Status: Accepted
- Implementation: Partial (the styles and their tests are in `packages/squircle-solid/src/tumaata`; the application follows from January 2027)
- Date: 2026-12-31
- Amends: ADR-0272 (how the curve is drawn, and which objects have it)
- Compatible with: ADR-0158, ADR-0177, ADR-0256
- Supersedes: None
- Superseded by: None
- Amended by: None
- Changes: `docs/design/DESIGN.md`, `docs/design/tumaata/tokens.json`, `docs/design/tumaata/mockups/DS-sudut.dc.html.txt`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The radii and the curve: [`./0272-use-four-radii-with-a-squircle-curve.md`](./0272-use-four-radii-with-a-squircle-curve.md)
> - The code and its page: [`../../packages/squircle-solid/UPSTREAM.md`](../../packages/squircle-solid/UPSTREAM.md)

## Context

ADR-0272 chose four radii and the curve of `figma-squircle`, drawn by a component that measures every object and writes a path for
its size. It accepted three costs: a `ResizeObserver` for each object, a plain arc until the script has run, and no curve for an
outlined button. For that reason it told long lists to clip the list and not the rows.

CSS `shape()` can mix lengths and percentages, which `path()` cannot. It is in every major browser engine since
[February 2026](https://web.dev/blog/baseline-digest-feb-2026). A corner of a fixed radius and smoothing always has the same size;
only the straight sides change. One value for each radius is therefore enough for objects of every size.

The maintainer ran the measurement of the page on their own computer on 2026-12-31, with a thousand objects:

| How | Create | One step of a resize |
| --- | ---: | ---: |
| Plain arc | 32.1 ms | 16.8 ms |
| `shape()` on the background layer | 32.9 ms | 17.0 ms |
| The copy of squircle-js, one observer for each object | 437.6 ms | 192.7 ms |

A step waits for the next frame, so 16.7 ms is the lowest result that this measurement can give.

## Decision

1. **The curve is CSS `shape()`, one fixed value for each radius.** The page needs no script and no observer for it.
2. **The values are generated from `figma-squircle`,** with the smoothing of 0.6 of ADR-0272, and the generated file is committed.
   One test compares the file with the generator, and another compares the shape in the browser with the path of `figma-squircle`.
   Nobody edits the values by hand.
3. **`figma-squircle` is a development dependency.** The application ships neither it nor squircle-js.
4. **The background and the line of 1px are two layers behind the content.** The control itself is never clipped, as in ADR-0272.
   An outlined button, and a menu or card with a line, therefore have the curve too.
5. **A row can have the curve of its own.** The rule to clip the list instead of its rows ends with its reason.
6. **These keep a plain arc:** the radius of 6px, a field, a container that clips its content, the focus ring, and the shadow. An
   `input` has no layer behind its content.
7. **The plain `border-radius` with the same number is the fallback** of a browser without `shape()`. In high contrast mode the
   edge is a real border.

The four radii, the rule of 4px, and the smoothing of ADR-0272 do not change.

## Alternatives

- **A component that measures each object** (ADR-0272). It draws the same curve and costs about ten times as much for each step of
  a resize. The corner also changes once, when the script has run.
- **`corner-shape: squircle`.** It is shorter, but it needs other numbers, and only the newest versions of Safari and Firefox have
  it. Look at it again when every supported browser has it. The generated file is then the only place to change.
- **A background image cut in nine parts.** It works in older browsers, but it needs one image for each color and theme.

## Consequences

- The styles are about 14 KB, and 1.4 KB when compressed. They do not grow with the number of objects.
- The full curve needs a height of 32px at radius 10, 44px at 14, and 58px at 18. A lower object uses a smaller radius of the scale.
- An object with a surface uses both `::before` and `::after`. Another decoration needs an element of its own.
- In January the styles move to the theme of the application, and the trial package goes, together with its copy of squircle-js.
- The shape is tested in Chromium only. Safari and Firefox are looked at when the application adopts it.

## Implementation status

- [x] The generator, the styles, and their tests
- [x] A page with the tokens, both themes, and the measurement
- [x] The board `DS-sudut`
- [ ] The application, from January 2027
- [ ] A look in Safari and Firefox
