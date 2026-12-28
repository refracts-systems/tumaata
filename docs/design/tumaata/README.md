# tumaata mockups

The primary visual reference for the web application
([authority order](../../architecture/design-system.md#1-authority)).

- `mockups/DS-sistem-desain.dc.html.txt`: page 0 of the design canvas, the design system board:
  colors and their one job each, type, shapes, controls, patterns, and loading. Every screen uses
  only these values.
- `mockups/DS-tema-gelap.dc.html.txt`: the dark theme "Sage senja", next to the design system on
  page 0: one screen in light and dark, every token in both with its contrast, and the four
  directions the maintainer compared on 6 December 2026. Its values are `color.dark` in
  `tokens.json`. A high-contrast theme comes later.
- Every mockup file starts with its code, and its board title on the canvas reads "code · name"
  (`A3-grup.dc.html.txt` is "A3 · Grup multi-entitas"). A code is stable: documents cite it, and a
  board keeps it when it moves between pages.
- Page 1, "Layar inti", holds the screens that share one frame, in two labelled rows:
  - S7, the role homes that set the look: `S7-W8-beranda-normal` (normal day),
    `S7-W11-beranda-ramai` (busy day), and `S7-W12-aplikasi-flow` (flow apps);
  - E, the work screens: `E2-dokumen`, `E3-pantau-alur` (flow board), `E4-atur-alur` (flow
    editor), `E5-cari` (search), `E6-rekap-hari-ini` (day recap), `E7-entri-padat` (dense entry),
    `E8-grid-data` (data grid), `E9-keadaan-tab` (tab states: unsaved, failed save, more tabs
    than fit, the thirteenth tab, lost access), `E10-tindakan-massal` (bulk actions: a preview
    and a result per row, run in the background), `E11-pengaturan` (settings, opened from
    "Atur"), `E11c-templat-cetak-langsung` (a simple form, set on the sheet), `E12-pelanggan`
    (one customer), `E13-bidang-tambahan` (custom fields), `E14-daftar-harga` (price lists),
    `E15-termin-pembayaran` (payment terms, in settings), and `E16b-meja-kerja-lengkap` (an
    advanced form on its workbench, of
    [ADR-0236](../../decisions/0236-give-the-form-designer-a-full-workbench.md)). E11c leads on to
    E16b and never back
    ([ADR-0237](../../decisions/0237-keep-simple-and-advanced-forms-apart.md)). E16b is drawn
    without the frame because its page still stands alone. Sign-in has two boards:
    `E17-masuk-dan-login-ulang` (what a person sees: sign-in, a failed sign-in, the second factor, a fresh
    sign-in before a sensitive action, the end of a session, and an outage) and `E18-keamanan-login` (what an
    administrator sees in settings: sign-in rules, emergency access, sign-in history, and integration secrets). E17 also
    lists eight security recommendations with where tumaata stood on 27 December 2026.
- Page 2, "Variasi", holds what changes for a kind of company or of work, in two labelled rows:
  - A, the same frame for seven organisation shapes: `A1-satu-orang` (one person, many hats),
    `A2-sme` (single-entity SME), `A3-grup` (multi-entity group), `A4-matriks` (global matrix),
    `A5-tiket-sla` (tickets and SLA), `A6-mitra` (partner portal), and `A7-tata-kelola`
    (governance). A2 also holds the branch, plant, and project roles of the
    [org charts](../company-org-charts.md) (C4, C5, C7), and A6 the head-office side of the portal;
  - L, work that is not a flow and where it lives
    ([ADR-0161](../../decisions/0161-place-work-outside-flows-by-its-access-pattern.md)):
    `L1-insight`, `L2-persetujuan` (all approvals), and `L3-situasi` (all situations), opened from
    "Perlu tindakan"; `L4-tutup-buku-grup`, the group close with the scope picker;
    `L5-riwayat-serial`, one serial's history from search; `L6-kasus-layanan`, service cases in
    the service role's spine; `L7-email-eskalasi`, the escalation e-mail, opened from
    `L3-situasi`; and `L8-lot-dan-pelacakan`, lots and their expiry, receipts with lots or
    serials, and how each item is tracked, opened from search.
- Three page 0 boards are only on the canvas: `DS-spine`, `DS-skala-tipe`, and
  `DS-pembanding-odoo-sap`.
- Page 0 also holds the top bar decision of 6 December 2026
  ([ADR-0165](../../decisions/0165-group-the-top-bar-by-task-and-lead-create-with-the-current-screen.md)):
  `mockups/DS-header.dc.html.txt` draws the earlier bar and three alternatives on one screen, of which
  "C · Dua kelompok" was chosen, and `mockups/DS-header-erp.dc.html.txt` compares the top bars of six
  business systems and what tumaata takes from them. `mockups/DS-header-final.dc.html.txt`, under
  them, is the reference for the chosen bar: its parts, sizes, context states, the Create menu,
  1280px and 390px widths, and the reasons. Every screen mockup on pages 0 to 2 draws this bar.
- Page 0 also holds the frame decision of 15 December 2026
  ([ADR-0177](../../decisions/0177-draw-the-frame-as-one-plane-and-the-work-as-one-sheet.md)):
  `mockups/DS-lapisan.dc.html.txt` compares three layerings of one screen, of which "2 · Dua
  lapisan" was chosen, and `mockups/DS-header-lapisan.dc.html.txt` redraws the top bar on that
  frame, of which "B · Header bagian dari bingkai" was chosen. The boards on pages 0 to 2 are
  drawn on this frame, except A6, the partner portal, which keeps its own form. The choices are
  drawn in `DS-sistem-desain` (the three layers) and `DS-header-final` (the bar), which are the
  reference; these two boards are decision background. Page 0 lists its reference boards in its top
  row and its background boards in its bottom row, each with a note giving its status and owner.
- The boards are set in Rubik and Golos Text since 28 December 2026
  ([ADR-0247](../../decisions/0247-set-titles-in-rubik-and-text-in-golos-text.md)). The background boards
  `DS-header`, `DS-header-erp`, `DS-lapisan`, and `DS-header-lapisan` keep the earlier Inter Tight and Inter,
  and so does the printed sheet in `E11`, `E11c`, and `E16b`.
- The logo, typography, and logo archive pages are only on the canvas. The logo page has one board for each version, size
  rule, and use of the logo (`LG-…`, ADR-0246). The typography page tells step by step how the typefaces of ADR-0247 were
  chosen. The archive keeps the directions that were compared. None of the three is a reference for a screen.
- The page "Bar atas dan logo pelanggan" is only on the canvas too. It draws the top bar, the customer's logo in it, and the
  same bar beside other systems (ADR-0248, ADR-0249).
- Earlier names: before 5 December 2026 the canvas had pages 1 to 4 (S7, E, A, and R), the A boards
  were `Arketipe*` files, and the L boards were `R*` files titled 4.1 to 4.6 (RBeranda, RPersetujuan,
  RSituasi, RGrup, RLot, RHelpdesk). Older ADRs and proposals use those names.
- The screens are in the canvas format and need the canvas runtime (`support.js`), so read them for
  markup and values. Each has a "Keadaan" control for reviewers that switches a loading state.
- `mockups/skullet-tumaata.js.txt`: the canvas build of Skullet 0.0.3 (MIT, Lochie Axon) with a small
  adapter that draws a skeleton over any `data-skullet="loading"` region;
  `skullet-tumaata.entry.js.txt` is its source. It is the reference for the application adapter
  ([`skeleton.md`](../../architecture/skeleton.md)), not a dependency.
- `brand/`: the logo ([ADR-0246](../../decisions/0246-draw-the-name-as-the-logo.md)). Its meaning is in
  [`name.md`](../../product/name.md).
  - `tumaata-wordmark.svg`, `-dark`, and `-mono`: the name, at least 18px high, with free space of one
    stem on every side. The `-mono` files take the color of the text around them.
  - `tumaata-symbol.svg`, `-dark`, and `-mono`: the first "t", for places too small for the name.
  - `tumaata-symbol-16.svg`: the symbol drawn on a 16px grid, for the browser tab.
  - `tumaata-app-icon.svg`: the symbol on its dark tile.
- `tokens.json`: the values observed in the mockups. Its `adopted` section equals
  `apps/web/src/ui/theme/tokens.css` (`tests/frontend/design-tokens.test.ts`); change both in one
  commit. The adopted values are still the earlier warm palette; moving them to the observed values
  is a change to make, and the observed contrast failures must be fixed on the way.
- `app/*.png`: screenshots of the built application before the S7 frame, for comparison. No test
  reads them.
