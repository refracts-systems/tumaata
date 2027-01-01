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
- `mockups/PR-0` to `PR-4`: the page "0_Primitif". `PR-0-uji-bersoul` tests one form with covered labels, and the others
  show every field with its states in light and dark:
  `PR-1-mengisi-waktu`, `PR-2-mengisi-angka`, `PR-3-mencari-dan-memilih`, and `PR-4-menulis-dan-melampirkan`
  ([ADR-0266](../../decisions/0266-let-a-field-know-the-work-it-belongs-to.md)).
- `mockups/PR-L-urutan-tampil`: which surface may cover another and where a calendar opens, with windows to try
  ([ADR-0267](../../decisions/0267-stack-floating-surfaces-in-one-order.md)).
- `mockups/PR-5-bertindak`: buttons, menus, dialogs, a drawer, messages, and Ctrl K on five bills, and which one an action
  needs ([ADR-0268](../../decisions/0268-undo-what-can-be-undone-and-ask-only-before-the-rest.md)).
- `mockups/PR-6-membaca`: eight bills with groups, sorting, a detail that says why a bill is held, a document chain, tabs,
  and the forms of status, SLA, and progress ([ADR-0269](../../decisions/0269-read-status-from-form-and-word.md)).
- `mockups/PR-7-akun-dan-tampilan`: the six-digit code, a new password, cropping a photo, the print color, preferences, the
  customer's logo, and signing in again ([ADR-0270](../../decisions/0270-show-an-account-setting-at-its-real-size.md)).
- `mockups/PR-8-ikon`: when a menu has icons, one icon for each meaning, all from Phosphor, and a language shown by its code
  and never by a flag ([ADR-0282](../../decisions/0282-give-each-meaning-one-icon.md)).
- `mockups/PR-9-menyaring`: the one filter of every list, with twelve bills to try, the operators of each kind of field, and
  what is not a filter ([ADR-0288](../../decisions/0288-filter-every-list-from-fields-its-owner-declares.md)). The part
  itself is `saringan-tumaata.js`.
- Every mockup file starts with its code, and its board title on the canvas reads "code · name"
  (`A3-grup.dc.html.txt` is "A3 · Grup multi-entitas"). A code is stable: documents cite it, and a
  board keeps it when it moves between pages.
- Page 1, "Layar inti", holds the screens that share one frame, in two labelled rows:
  - S7, the role homes that set the look: `S7-W8-beranda-normal` (normal day),
    `S7-W11-beranda-ramai` (busy day), `S7-W12-aplikasi-flow` (flow apps), and
    `S7-W13-perlu-tindakan` (from a task to its document, with the rules in `DS-pop-up`);
  - E, the work screens: `E2-dokumen`, `E3-pantau-alur` (flow board), `E4-atur-alur` (the
    flows as cards, a new flow, and the editor of one flow with its versions; its steps are arranged with `elkjs`, and one that
    a person placed never moves, ADR-0179 and ADR-0294; the icon, color, and roles of a flow, ADR-0295; its checks and a trial of a draft on old
    documents, ADR-0296; the search for documents that escape its rules, ADR-0297;
    the diagram beside one panel with five tabs, ADR-0298; the page of each step, the stages in the menu, and the three
    rights to change a flow, ADR-0301; the levels of an approval, ADR-0302;
    a step that one document may skip, ADR-0303, and steps that a person chooses while a document runs, with parallel work, waits,
    and timers, ADR-0304, both also in `E2-dokumen`), `E5-cari` (search), `E6-rekap-hari-ini` (day recap), `E7-entri-padat` (dense entry),
    `E8-grid-data` (data grid), `E9-keadaan-tab` (tab states: unsaved, failed save, more tabs
    than fit, the thirteenth tab, lost access), `E10-tindakan-massal` (bulk actions: a preview
    and a result per row, run in the background), `E11-pengaturan` (settings, whose list
    replaces the flows in the spine, ADR-0283), `E11c-templat-cetak-langsung` (a simple form, set on the sheet), `E12-pelanggan`
    (one customer), `E13-bidang-tambahan` (custom fields), `E14-daftar-harga` (price lists),
    `E15-termin-pembayaran` (payment terms, in settings), and `E16b-meja-kerja-lengkap` (an
    advanced form on its workbench, of
    [ADR-0236](../../decisions/0236-give-the-form-designer-a-full-workbench.md)). E11c leads on to
    E16b and never back
    ([ADR-0237](../../decisions/0237-keep-simple-and-advanced-forms-apart.md)). E16b is drawn
    without the frame because its page still stands alone. Sign-in has two boards:
    `E17-masuk-dan-login-ulang` (what a person sees: sign-in, a failed sign-in, the second factor, a fresh
    sign-in before a sensitive action, the end of a session, and an outage) and `E18-keamanan-login` (what an
    administrator sees in settings: sign-in rules, emergency access, sign-in history, and integration secrets). `E19-berkas-periode` holds the files of each period, as folders or a list. `E20-buka-bersama` is the
    invoice list from which several documents open together (ADR-0252). `E21-tombol-tabel-padat` is a dense list of held supplier bills with the bar below it (ADR-0256, ADR-0260), and
    `E22-persetujuan-pembayaran` the payments that wait for an approval (ADR-0258). `E23-catat-tagihan` compares the
    number of a bill while it is typed, and `E11-pengaturan` has the choice for each case
    and the exceptions for one supplier (ADR-0261, ADR-0264). `E24-barang-belum-datang` lists what is billed and not here,
    to be claimed from the supplier or taken as a loss (ADR-0263). `E25-bayar-pemasok` chooses the bank account that a
    payment goes to (ADR-0262). Three screens join orders on one paper (ADR-0281): `E23-catat-tagihan` a supplier bill,
    `E26-terima-barang` a receipt, and `E27-buat-surat-jalan` a delivery note. The sell and buy flows are linked from
    the spine to the last step: a stage opens its own screen, a list in `E8-grid-data` follows the stage in its address
    (`#kirim`, `#terima`, `#masuk`, `#keluar`, `#difaktur`, `#ditagih`), and a finished step offers the next one. When the next step belongs to
    another role, the screen names that role instead of offering the button. `E28-daftar-data`
    lists customers, suppliers, and products, opened from "Data" in the spine (ADR-0284). Three boards
    show other people's work inside tumaata, with a "Status backend" panel for what does not exist yet:
    `E29-aplikasi-di-layar` (an outside app in "Perlu tindakan", on a document, and in the spine),
    `E30-market-aplikasi` (the market, a trial on past data, and permissions with a limit and an end date), and
    `E31-vendor-pembayaran` (a payment vendor, from the invoice to the bank). Their document pages are short
    versions: the shape of a document stays the one of `E2-dokumen`. E17 also
    lists eight security recommendations with where tumaata stood on 27 December 2026.
    The language of the interface is one setting in two places: the account menu of the home and of
    `E11-pengaturan`, and "Tampilan" in `E11-pengaturan` (ADR-0144).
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
    `L5-riwayat-serial`, the page of one unit, opened from search by its serial; `L6-kasus-layanan`, service cases in
    the service role's spine; `L7-email-eskalasi`, the escalation e-mail, opened from
    `L3-situasi`; and `L8-lot-dan-pelacakan`, lots and their expiry, receipts with lots or
    serials, and how each item is tracked, opened from search.
- Page 0, "Sistem desain", holds only what applies now, one board for each concern, in reading order:
  `DS-sistem-desain` (values, components, and the three layers), `DS-header-final` (the top bar),
  `DS-spine`, `DS-tema-gelap` (the dark theme, and the six columns of theme and color vision), `DS-skala-tipe` (the type scale), `DS-pop-up` (from a task to its document), `DS-ukuran-objek` (one document at four sizes), `DS-tombol` (buttons, the color of the main button, and the bar below a table), `DS-sudut` (the four radii and the squircle curve), `DS-karakter` (tone, words, drawings, and row height), and `DS-status` (the seven meanings of a status or message, their two colors, and their places). Its note `ds_mulai`
  says how to read and change the page. `DS-spine` and `DS-skala-tipe` are only on the canvas.
- The page "Arsip: perbandingan sistem desain" holds the options that were compared and the history of
  page 0. It is not a reference: do not copy from it, and do not bring it in line with newer rules. Its
  boards are kept as they were when each decision was made. Six have a copy in `mockups/arsip/`:
  - `DS-header` (four top bars; "C · Dua kelompok" was chosen) and `DS-header-erp` (the top bars of six
    business systems), for
    [ADR-0165](../../decisions/0165-group-the-top-bar-by-task-and-lead-create-with-the-current-screen.md);
  - `DS-lapisan` (three layerings; "2 · Dua lapisan" was chosen) and `DS-header-lapisan` (three bars on
    that frame; "B · Header bagian dari bingkai" was chosen), for
    [ADR-0177](../../decisions/0177-draw-the-frame-as-one-plane-and-the-work-as-one-sheet.md);
  - `DS-sudut-pembanding` (five sets of corner radii; the suggested set was chosen, with the curve of squircle-js), for
    [ADR-0272](../../decisions/0272-use-four-radii-with-a-squircle-curve.md);
  - `DS-karakter-pembanding` (tumaata, Odoo, and SAP on eight scales, with points that move), for
    [ADR-0273](../../decisions/0273-speak-calmly-in-everyday-words.md).

  Three are only on the canvas: `DS-pembanding-odoo-sap`, `DS-tema-gelap-arah`, and
  `DS-skala-tipe-sebelum`.
  So are the two experiments of 31 December 2026: `EX-Pengaturan-0` to `EX-Pengaturan-4` (the menu of settings; 2b was
  chosen, ADR-0283) and `EX-Data-0` to `EX-Data-3` (where data stands in the spine; 2 was chosen, ADR-0284).
  `EX-Janji-alur` (one order in several stages, in three forms; the numbers on the flow were chosen, ADR-0305) joined them.

- The boards on pages 0 to 2 are drawn on the frame of ADR-0177, except A6, the partner portal, which
  keeps its own form.
- The boards are set in Rubik and Golos Text since 28 December 2026
  ([ADR-0247](../../decisions/0247-set-titles-in-rubik-and-text-in-golos-text.md)). The archived boards
  in `mockups/arsip/` keep the earlier Inter Tight and Inter, and so does the printed sheet in `E11`, `E11c`, and `E16b`.
- The logo, typography, and logo archive pages are only on the canvas. The logo page has one board for each version, size
  rule, and use of the logo and its line background (`LG-…`, ADR-0246). The typography page tells step by step how the typefaces of ADR-0247 were
  chosen. The archive keeps the directions that were compared. None of the three is a reference for a screen.
- `LG-Logo-pelanggan`, on page 0, draws the customer's logo in the top bar (ADR-0249). It is only on the canvas. The
  boards that led to the top bar, the folders, and the pop-up are on the archive page (`LG-Bar-atas…`, `EX-…`).
- Earlier names: before 5 December 2026 the canvas had pages 1 to 4 (S7, E, A, and R), the A boards
  were `Arketipe*` files, and the L boards were `R*` files titled 4.1 to 4.6 (RBeranda, RPersetujuan,
  RSituasi, RGrup, RLot, RHelpdesk). Older ADRs and proposals use those names.
- The screens are in the canvas format and need the canvas runtime (`support.js`), so read them for
  markup and values. Each has a "Keadaan" control for reviewers that switches a loading state.
- E4 also loads `elk-tumaata.js`, which is not kept here: it is upstream's `elk.bundled.js`, built from the commit that
  `packages/elkjs/UPSTREAM.md` names.
- `mockups/skullet-tumaata.js.txt`: the canvas build of Skullet 0.0.3 (MIT, Lochie Axon) with a small
  adapter that draws a skeleton over any `data-skullet="loading"` region;
  `skullet-tumaata.entry.js.txt` is its source. It is the reference for the application adapter
  ([`skeleton.md`](../../architecture/skeleton.md)), not a dependency.
- `brand/`: the logo, and the line background as tiles that repeat (`tumaata-lines-*.svg`) ([ADR-0246](../../decisions/0246-draw-the-name-as-the-logo.md)). Its meaning is in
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
