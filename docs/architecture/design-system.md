# tumaata Design System

> **Related:** [`frontend.md`](./frontend.md) · [`DESIGN.md`](../design/DESIGN.md) ·
> [ADR-0158](../decisions/0158-make-mockups-and-the-maintainer-the-design-authority.md)

## 1. Authority

When sources disagree, the first that applies wins:

1. An explicit instruction from the maintainer (chat, issue, or pull request).
2. The mockups in `docs/design/tumaata/mockups/`, except `mockups/arsip/`, and the maintainer references in `DESIGN.md`.
3. The current code.

A difference between the application and a mockup is a value to change, not a defect. Visual values
(size, spacing, color, typeface, weight, radius, duration, easing) change in the files of Section 4
without an ADR. An ADR is required only for the shell structure, Product Patterns, the UI
dependencies, and the floors in Section 5.

## 2. Product Patterns

Patterns live in `apps/web/src/ui/patterns/`: `MasterDetail`, `EntityWorkspace`,
`OperationalWorkspace`, `ExceptionInvestigation`, `BulkOperation`, `CommandSurface`, `Settings`,
`Approval`, and `DocumentFlow`. A screen uses the closest pattern. When none fits, the change says why.

## 3. Shell and navigation

The shell ([ADR-0159](../decisions/0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md)) has a
skip link to `#main`, exactly one `main`, and two parts:

- a top bar with the product name, then two groups
  ([ADR-0165](../decisions/0165-group-the-top-bar-by-task-and-lead-create-with-the-current-screen.md)),
  separated by space rather than surfaces
  ([ADR-0177](../decisions/0177-draw-the-frame-as-one-plane-and-the-work-as-one-sheet.md)):
  the search and command field (Ctrl K) and Create, then the current page's scope and the period,
  notifications, and the account. Create keeps its label and place on every screen; its menu lists
  the current screen's document first, then the role's list, and starts new documents only; and
- a spine on the left with the role home, its flows and their open counts, then, as a lighter
  group at the bottom, the flow board, flow settings, and settings. It is 216px wide with full
  names, and the person can narrow it to an 88px rail with an icon and one short word, with the
  button at the very bottom of the spine
  ([ADR-0248](../decisions/0248-show-the-spine-with-full-names.md),
  [ADR-0253](../decisions/0253-group-the-spine-by-flow-color.md)); on a phone it is
  the sheet behind "Alur" in the bottom row
  ([ADR-0250](../decisions/0250-put-work-at-the-bottom-on-a-phone.md)).

The parts form one frame plane with no shadow, whose only surfaces are the flow tints, the marked
spine item, and the search field. The current page is one sheet; only floating layers (palette, dialogs, menus, pickers, toasts)
cast a shadow (ADR-0177).

Open pages belong to the browser ([ADR-0252](../decisions/0252-leave-open-pages-to-browser-tabs.md)):

- a page opens in place, has a complete address with its scope and filters, and names the browser
  tab after itself; every link to a page is a real link, so Ctrl+click opens a browser tab;
- the shell has a tab row only after "Buka bersama", for two to twelve documents chosen in a list,
  with a way back to that list; and
- the concave corner marks a document in such a set and nothing else.

Every list has the same three controls
([ADR-0288](../decisions/0288-filter-every-list-from-fields-its-owner-declares.md)): "Tampilan" is a named
set of conditions and columns, "Saring" adds one condition on a field the owner declares, and "Tabel"
changes only how rows are read. A screen draws no filter buttons of its own.

The upper part of the spine lists flows and books only
([ADR-0161](../decisions/0161-place-work-outside-flows-by-its-access-pattern.md)). A flow belongs in
a role's spine when it has an end result, someone brings work there, and that person returns to it
to pick the next piece of work. Everything else is placed by how people reach it:

- work that waits for a person is in "Perlu tindakan", and its full lists and history (all
  approvals, all situations) have fixed addresses reached from there and from search;
- the legal entity, unit, or group is a scope in the top bar, and consolidation work is "Tutup buku
  grup" under the books;
- lots and serials are properties of documents, and one serial's history is reached from search;
- a workspace that belongs to one role, such as service cases, is in that role's spine only; and
- an exception such as a return, credit note, or correction is not a flow: it links to its source
  document and shows as one branch line under the stage where someone must act.

Records that several flows use have one row, "Data", in the group at the bottom of the spine, before
"Pantau alur", "Atur alur", and "Pengaturan"
([ADR-0284](../decisions/0284-give-data-one-place-in-the-spine.md)). It opens the lists of
customers, suppliers, products, and price lists, has no flow color and no count, and is not shown to a
role that may read none of them. A list comes before a record. Customers and suppliers follow the
legal entity in the top bar; products belong to the tenant. More than four lists take the place of the
flows, in the form of settings. A list appears with its first record. With a group in the top bar, one
company is one row that opens to its legal entities. On a short screen the bottom group stays in view.

The flow board highlights what is held, for how long, and with what effect, not the tallest stack.

The spine belongs to the employee frame, not to a screen
([ADR-0168](../decisions/0168-keep-the-spine-in-the-employee-frame-and-group-it-past-seven-flows.md)):

- each flow is one light tint around its name and stages, open or closed, and the marked item is one
  pill in a darker step of that color; the icon and the name carry the same meaning without color (ADR-0253);
- a flow that a tenant made takes one of the five flow colors, and every flow can change its name, short name, icon, and roles
  without a new version ([ADR-0295](../decisions/0295-let-a-tenant-choose-how-a-flow-looks-in-the-menu.md));
- the stages of a flow come from the pages of its steps, not from a menu written by hand; the order of the stages
  and of the flows is set once for the whole tenant
  ([ADR-0301](../decisions/0301-derive-the-stages-of-a-flow-from-its-steps.md));
- every workspace inside the frame shows it, including document, list, board, search,
  and extension screens, and its loading, empty, and error states; a screen never hides or
  narrows it, and the width a person chooses holds for all pages (ADR-0248);
- settings are the exception, and so is Data with more than four lists: while one of them is open, the
  spine lists its parts, with "Perlu tindakan" and a named way back at the top
  ([ADR-0283](../decisions/0283-let-settings-replace-the-spine.md),
  [ADR-0284](../decisions/0284-give-data-one-place-in-the-spine.md));
- a flow opens its stages under its name in the same width, one flow at a time; the stage opens the
  page, and the open flow follows the current page
  ([ADR-0251](../decisions/0251-open-the-stages-of-a-flow-inside-the-spine.md));
- surfaces outside the frame have none: a partner or customer portal with its own navigation, a
  single-task device such as a point of sale, a shop-floor tablet, or a scanner, output such as a
  print, PDF, share link, or email, and the pages before a workspace exists (sign-in, invitation,
  tenant choice, and setup); and
- a new screen asks, in order: is the person an employee with a role, does the screen live in
  the frame, and is it reached from a flow or a book. Three yes answers give it the spine;
  the spine item it marks current is the flow or book it was reached from.

The spine stays readable as flows grow:

- up to seven flows it is one flat list; past seven, up to five flows the person pins come first
  and the rest group under their book (Penjualan, Pembelian, Operasi, Keuangan, then extension
  books), each group with its count, collapsible, and kept open while it holds past-due work;
- pins belong to the person, not the role, and start with the three flows they opened most in the
  last 30 days;
- every flow has a short name of one word and at most ten characters, unique in the tenant and different from
  the fixed spine items, which the rail shows; flow settings refuse to publish a flow without one,
  and a new version keeps it; a flow joins a spine when it is published and granted to the role,
  not when its draft is made; and
- a count above 999 is abbreviated, as in "1,2 rb", with the full number in its tooltip and
  accessible name.

Scope belongs to a page (ADR-0252, [ADR-0162](../decisions/0162-keep-scope-per-tab-and-order-perlu-tindakan-by-ownership-and-urgency.md)):

- each list, board, and "Perlu tindakan" page keeps one group, legal entity, or unit in its address,
  and a new page inherits the scope of the page that opened it;
- a document shows the legal entity that owns it and leaves the scope of the page it came from
  unchanged;
- comparing several entities is its own report page, titled with its set;
- a partial scope reads "cakupan terbatas", and every total names its population; and
- Create from a group asks for the legal entity first, and the entity is fixed once a draft is
  saved.

"Perlu tindakan" groups work as "Ditugaskan ke saya", "Dapat saya ambil", and, for a coordinator,
"Perlu pemilik". Within a group the urgency classes come first, in order: critical, past due,
needs action now, scheduled, and no due date. The due time breaks ties. Amounts and percentages
explain a row and never compete in one score. A row finished by another event changes in place
and keeps focus and order. A ratio such as "3 dari 240" needs the same scope, period, and cohort
on both sides.

Every task opens down to its document
([ADR-0254](../decisions/0254-open-every-task-down-to-its-document.md)):

- the whole row is the target, and one task goes straight to its document page;
- documents of one kind, source, and decision share one row, whose button says "Periksa N" and opens a pop-up with the list
  on the left and one document on the right; no button approves documents that nobody could see;
- the unusual ones come first with a reason and without a checkbox;
- every document page has the shape of E2, and a decision there offers the next one; and
- a pop-up keeps focus inside, closes with Escape, returns focus to what opened it, and never opens another.

Actions of a table are in one bar below it, which follows the active row or the checked rows and repeats the name and the
amount. The filled green button is only for work that waits for the person
([ADR-0256](../decisions/0256-make-green-mean-work-that-waits.md)). A list whose rows each need a different action, such as
"Perlu tindakan", keeps its buttons in the rows.

A row shows the evidence for its reason, such as "Ditagih 40, diterima 38", so it can be decided from the list. Only a row
that needs a comparison, such as an invoice that looks like another one or a new bank account, has the button "Buka" and is
opened before it can be approved.

A decision that needs more information uses "Minta penjelasan": the bar becomes a field addressed to the requester, and the
row waits under "Menunggu jawaban" while every deadline runs on
([ADR-0257](../decisions/0257-ask-the-requester-before-deciding.md)).

Period files, archives, and attachments offer "Map" and "Daftar" over the same data, and the list comes first above 24
folders ([ADR-0255](../decisions/0255-keep-sets-of-files-in-folders.md)). Work is always rows.

The tabs of a set recover ([ADR-0163](../decisions/0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md)):

- one document opens in one tab of the set;
- closing the current tab goes to the tab used last, and closing the last tab goes back to the list;
  Back and Forward follow the pages actually visited;
- when the row does not fit, at 390px or under zoom, it shows the current tab and "Tab terbuka (n)",
  on a phone "Tab" in the bottom row opens that list (ADR-0250),
  and a set holds at most twelve documents;
- a tab or page with unacknowledged changes says so, and closing it tries to save first and stays open if
  saving fails;
- a document whose access is withdrawn shows "Dokumen tidak tersedia" with no old title or figure;
  and
- the scope last chosen is offered again in the next session; a set belongs to one browser tab.

The tabs are links in a `nav`, not an ARIA tablist: the current tab and spine item carry
`aria-current="page"`, and each close button is named for its tab. Each module declares its navigation in
its `*.workspace.ts` sidecar. While a screen loads the shell stays real; only `main` or the waiting
region inside it becomes a skeleton ([`skeleton.md`](./skeleton.md)).

`apps/web/src/app/shell.tsx` still renders the earlier top-bar-only shell; that is a difference to
close.

## 4. Where values live

All visual values live in `apps/web/src/ui/`: `theme/` (colors, scales, element styles including
the table row height, named utilities), `foundations/` (text styles, layouts, `formatDecimal`),
`recipes/` (component variants), and `motion/tokens.ts`.

`tooling/tailwind-classes.ts` (run by `boundary:lint`) fails on a class the theme does not define, on
an arbitrary value inside `ui/`, and on any utility class outside `ui/`. Files outside `ui/` do not
import ui-sdk, Tailwind, `tailwind-variants`, `cn`, or Motion
([ADR-0142](../decisions/0142-adopt-ui-sdk-tailwind-and-cn-for-the-web-ui-foundation.md)). Icons come
from Phosphor through the `Icon` registry
([ADR-0077](../decisions/0077-adopt-tumaata-iconography-system.md)). The first level of a menu
has icons and the second has none, one meaning has one picture, and the selected place is filled
([ADR-0282](../decisions/0282-give-each-meaning-one-icon.md)).

`tooling/typed-fields.ts` (also run by `boundary:lint`) fails on a plain text box, or the browser's own
date or number box, for a date, an amount, a quantity, a rate, a tax number, or the ID of another
record ([ADR-0266](../decisions/0266-let-a-field-know-the-work-it-belongs-to.md)). It reads the label
and the name of the box, in Indonesian and English. Boxes from before the rule are in
`tooling/typed-fields-baseline.json`; the check also fails when a repaired box is still listed there.

## 5. Floors

These are the only UI rules a test enforces. No test asserts an exact size, a typeface for a role,
a letter case, or an easing shape.

| Floor                                                                                                                                        | Test                                                                    |
| -------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| Text at WCAG 2.2 AA; focus ring, input border, and status marks at 3:1, in both themes                                                       | `tests/frontend/design-tokens.test.ts`, axe scans                       |
| `tokens.css` colors equal the `adopted` section of `tokens.json`                                                                             | `tests/frontend/design-tokens.test.ts`                                  |
| Buttons and tabs at least 44px tall; a table row as tall with its buttons as without                                                         | `tests/frontend/control-size.test.ts`                                   |
| No motion longer than 320ms (the looping skeleton shimmer is exempt, ADR-0160); exit shorter than enter; CSS and runtime motion tokens equal | `tests/frontend/motion.test.ts`                                         |
| Icon sprite equals the registry                                                                                                              | `tests/frontend/iconography.test.ts`                                    |
| Skip link, one `main`, keyboard reach, no horizontal scroll at 390px, forced colors, 200% zoom                                               | `apps/web/src/ui/accessibility.test.ts`, `tests/frontend/shell.test.ts` |
| Stylesheet at most 50,000 bytes, JavaScript chunk at most 200,000 bytes                                                                      | `apps/web/src/ui/accessibility.test.ts`                                 |

The workbench of the form designer is the one exception to the 44px floor: its controls are at least
28px tall for a mouse and 44px for a finger. It also has its own look, `theme/workbench.css`
([ADR-0236](../decisions/0236-give-the-form-designer-a-full-workbench.md)). No other screen uses the
compact size or that look.

Check a visual change in the browser in light, dark, and at 390px width.
