# ADR-0236: Give the Form Designer a Full Workbench

- Status: Accepted
- Implementation: Implemented
- Implemented in: `dc015d84` (2026-12-25)
- Date: 2026-12-25
- Amends: ADR-0235 (decision 5: a part can be kept without printing; decision 13: what the designer's
  page holds)
- Compatible with: ADR-0077, ADR-0127, ADR-0142, ADR-0175
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0237 (decision 10: when the look is set), ADR-0238 (decision 7: a pasted source),
  ADR-0247 (decision 10: the typeface)
- Changes: `docs/architecture/design-system.md`, `docs/design/tumaata/README.md`,
  `docs/document-designer/05-roadmap.md`

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Engine and template format: [`./0235-design-documents-with-one-wasm-layout-engine.md`](./0235-design-documents-with-one-wasm-layout-engine.md)
> - Design floors: [`../architecture/design-system.md`](../architecture/design-system.md)
> - Mockup: `E16b-meja-kerja-lengkap` in [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

The first form designer of ADR-0235 had one row of buttons, a tree, a page, and a list of properties.
The maintainer tried it on 2026-12-25 and found it too bare to work in, beside Adobe LiveCycle Designer,
which people who design forms already know. Mockup E16b drew a workbench with that level of detail, and
the maintainer approved it.

A form designer differs from the other screens of tumaata. A person spends hours in it, on a wide screen,
with a mouse, and moves between a page and dozens of small settings. The rules for a screen of daily work,
such as controls of 44px, leave no room for that.

## Decision

1. **The designer is a workbench around the page.** It has menus, two rows of tools, docked panels with
   tabs, and a status bar:

   | LiveCycle Designer | Workbench |
   | --- | --- |
   | Design View, Master Pages, Preview PDF, XML Source | Desain, Halaman induk, Pratinjau PDF, Sumber |
   | Hierarchy, tab order | Struktur, Urutan baca |
   | Object Library, Data View, fragments | Objek, Data, Blok |
   | Font, Paragraph | Huruf, Paragraf |
   | Object, Layout, Border | Isi, Tempat, Bingkai, Syarat |
   | Report: warnings, binding | Masalah, Ikatan, Riwayat |
   | Rulers, grid, snap, object boundaries | The same, each with a switch |

2. **One list of commands** feeds the menus, the tools, and the keys. A tool shows an icon only, so every
   command is also in a menu by its name.
3. **A master page is worked on by itself.** Its desk lays the content of the page back, and only parts of
   master pages can be chosen there. An object put on it stands at a fixed place.
4. **A block is a group that a person named.** Every form offers its blocks to the other forms of its
   document type. Using one makes a copy, with the named styles it needs. There is no link back and no new
   storage: a change of a block never changes a published form.
5. **A part can be kept in a form without printing** (`hidden`). The engine never receives it, but its
   fields are still checked.
6. **The page can show field names in place of sample data.** The check of every sample still uses the data.
7. **The source is only to read.** It shows the form file for the chosen parts. A change of the file comes
   in through import, which checks all of it (ADR-0235 decision 14).
8. **The reading order is the order of the content.** The PDF is tagged in that order, so there is no second
   order to keep. Master pages, lines, and shapes are not read.
9. **What LiveCycle does with scripts and fields to fill in stays out** (ADR-0235 decision 6).
10. **The workbench has its own look**, set by `theme/workbench.css` while the page is open: grey surfaces,
    the Inter typeface, and marks on the page whose colours do not change with the theme. No other screen
    uses it.
11. **Controls in the workbench are at least 28px tall for a mouse and 44px for a finger.** The browser says
    which one a person has. Every other screen keeps the floor of 44px, and so do the dialogs of the
    designer.
12. **A narrow screen shows one part of the workbench at a time**: the pages, the library, or the
    properties.

## Alternatives Considered

- **Keep the bare designer and add features one by one:** the maintainer had judged it by its whole.
- **The look and the control size of the other screens:** three docked panels at 44px show a third of the
  settings, and the page gets what is left.
- **Panels that float or can be moved:** more to build and to lose. Tabs reach everything in two clicks.
- **Blocks as records of their own, linked to the forms that use them:** a change would reach forms that
  somebody else published. A copy keeps ADR-0235 decision 9 whole.
- **An editor for the source:** it would need its own errors and undo, for what import already does.

## Consequences

### Positive

- People who know LiveCycle Designer find the same places.
- Several parts can be aligned, sized, stacked, styled, and copied to another form at once.
- A person sees which part reads which field, and can go back to any step.

### Negative

- The code of the designer nears the limit of 200,000 bytes for one file. The next large panel has to load
  by itself.
- The design system has a second look and a second control size to keep.

### Risks

- **The dense look spreads to other screens.** Mitigation: the compact size and the look are named for the
  workbench, and the design system records them as its only exception.

## Validation

- Tests of the model cover sizing, stacking, choosing an area, copying with styles, letters, master pages,
  bindings, and history.
- The browser test of the designer draws an area, copies a part, moves an object on a master page by its
  corner, keeps a part from printing, and opens every desk. It scans the page for accessibility in light and
  dark, and at 390px width.

## Implementation status

Compared with the code on 2026-12-25.

- [x] Decisions 1 to 12
