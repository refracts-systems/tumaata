# tumaata DESIGN.md

Maintainer references. Mockups: [`tumaata/`](./tumaata/README.md). Authority order:
[`design-system.md`](../architecture/design-system.md#1-authority). The S7 role homes on page 1 of the
design canvas set the look; every other screen follows them. Page 0, "0 · Sistem desain",
shows every value on one board.

## Identity

- The product name is "tumaata", lowercase, also at the start of a sentence.
- The logo is the name in its own letters, and its first "t" is the symbol
  ([ADR-0246](../decisions/0246-draw-the-name-as-the-logo.md)). The files and their limits are in
  [`tumaata/`](./tumaata/README.md).
- A business document shows its number with tabular numerals, its status as a form and a word, and its
  chain of related documents.
- Object types SAL, PRC, INV, FIN, and HRD take the color of their flow, used only as a chip or a dot.
- Each flow has one color, used only for dots, stacks, and small boxes, never for text: Order ke kas
  sage `#6A8C80`, Beli ke bayar purple `#A57FA9`, stock blue `#7FA6D0`, ledger grey `#A3A3AB`.
  Red, orange, and yellow belong to a status, never to a flow or an object type
  ([ADR-0275](../decisions/0275-keep-warm-colors-for-status-and-offer-color-vision.md)).

## Frame

- Shell: top bar and a spine on the left, 216px wide with full names
  ([ADR-0159](../decisions/0159-adopt-a-spine-and-open-document-tabs-in-the-shell.md),
  [ADR-0253](../decisions/0253-group-the-spine-by-flow-color.md)). Only the person narrows it, to an
  88px rail with an icon and one short word. There is no daily tab row
  ([ADR-0252](../decisions/0252-leave-open-pages-to-browser-tabs.md)).
- Three layers
  ([ADR-0177](../decisions/0177-draw-the-frame-as-one-plane-and-the-work-as-one-sheet.md)): the
  frame (top bar, spine) is one plane in `#E9E9EC` with no shadow and no surfaces but the flow tints; the
  current page is one white sheet with an 18px radius; only what floats over them (palette, dialogs,
  menus, pickers, toasts) casts a clear shadow. Only the tab of a document opened with "Buka bersama" joins the sheet
  with concave corners, the current spine item is a darker step of its flow's color, and a screen's own section list is a column inside the sheet
  behind a hairline.
- The top bar
  ([ADR-0165](../decisions/0165-group-the-top-bar-by-task-and-lead-create-with-the-current-screen.md),
  ADR-0177, ADR-0246) has no group surfaces. The logo stands in the spine's column in line with the
  flow names: the customer's, or ours in dark sage and 20px high when there is none
  ([ADR-0249](../decisions/0249-show-the-customer-logo-in-the-shell.md)). The button
  that narrows the spine stands at the bottom of the spine, beside the name of the role. Search is the only white control on the frame;
  "+ Buat", the scope as
  one phrase ("PT Abadi Sentosa · Jakarta · Des 2026"), notifications, and the account avatar are
  quiet buttons with a background only on hover, focus, or an open menu. A wide gap separates work
  on the left from context on the right, and a middle dot joins one phrase. The period shows its
  state only when it is not open: "Des 2026 · Ditutup". The entity name truncates first; the period
  and its state never do. On a phone the context is one row at the top, with
  the company above the branch and period, and "Alur", "Cari", and "Buat" are one row at the
  bottom, with "Tab" while a set is open ([ADR-0250](../decisions/0250-put-work-at-the-bottom-on-a-phone.md)).
- "+ Buat" lists the current screen's document first, then the role's list, then "Lainnya lewat Ctrl
  K". A document made from another starts on the source document's screen.
- The spine holds flows and books only. A flow opens its stages under its name, one flow at a time,
  indented and lighter
  ([ADR-0251](../decisions/0251-open-the-stages-of-a-flow-inside-the-spine.md)). One light tint holds a flow and its stages,
  so color groups; the icon and the name say the same without color (ADR-0253). What waits for a person is in "Perlu tindakan", the group is
  a scope in the top bar, and an exception is one branch line under the stage where someone acts
  ([ADR-0161](../decisions/0161-place-work-outside-flows-by-its-access-pattern.md)).
- Each page keeps its own scope in its address, and the top bar shows it. A partial scope reads
  "Grup Maju · cakupan terbatas". Create from a group asks "Terbitkan di PT …?" before the form
  ([ADR-0162](../decisions/0162-keep-scope-per-tab-and-order-perlu-tindakan-by-ownership-and-urgency.md)).
- "Buka bersama" opens two to twelve chosen documents as tabs above the sheet. A row that does not fit shows the current
  tab and "Tab terbuka (n)". A page or tab with unsaved changes says "Belum tersimpan", and a document whose
  access is gone reads "Dokumen tidak tersedia" with no old title
  ([ADR-0163](../decisions/0163-keep-open-tabs-recoverable-and-skeletons-within-scope.md)).
- A screen opens with a breadcrumb in muted text, a title of 34px that says something about the
  user's own data ("Rp 1,2 miliar tertahan di tahap Ditagih"), and one 16px sentence under it. A
  title never describes the design.
- A full-page editor for one task, such as the print template editor, shows no breadcrumb and no
  back button: the tab already says where the user is. With no changes it offers "Selesai"; with
  changes the save bar replaces it with "Batal", which asks before discarding, and the save action.
  A label is dropped when the value names itself, such as a legal entity's name.
- Content sits on the white sheet; rows inside it have a 14px radius on a `#F7F7F9` tile. There
  are no ink frames, stripes, or boxed tables. Pages outside the frame, such as the design canvas
  boards and portals, keep the light grey page (`#F3F3F5`) with white 18px surfaces.
- Sections inside the sheet are separated by space or a `#EFEFF2` hairline, not by more white
  surfaces.

## Rules

- Rubik for titles, the top bar, and tabs. Golos Text for all other text, data, and buttons
  ([ADR-0247](../decisions/0247-set-titles-in-rubik-and-text-in-golos-text.md)). Numbers use tabular
  numerals. There is no monospaced or serif face.
- Golos Text has no italic. Emphasis is weight 600.
- Tables: a column header is 12px semibold muted in sentence case, never uppercase; a cell is 14px.
  A field inside a row keeps the 15px body size. The board DS-skala-tipe (page 0) shows the scale.
- Ink `#1C1C1E`, body `#4A4A52`, muted `#6B6B73`. Colour carries meaning, not decoration.
- An object-type or flow color always comes with its name or code, so no one has to learn the
  colors.
- Red (`#BA1A2B` on white or `#FFF0F1`) marks only what is late or failed. A status color always
  comes with a word or a glyph.
- One sage card (`#5A7A6F` to `#3E574F`, white text) per screen holds the one thing that needs the
  user now. Focus uses the same sage at 3px.
- The sage card on the home screen, "Perlu tindakan", is a folder with up to three sheets of paper behind it, one shape that no
  other card on that screen has. Every row opens its document
  ([ADR-0254](../decisions/0254-open-every-task-down-to-its-document.md)).
- A pop-up is 460px to confirm one thing, 600px for a short form, or 1000px by at most 680px to check several documents, with
  an 18px radius, and a sheet from the bottom up to 720px of screen width. One document opens as a page, not as a pop-up.
- A set of files that has to be complete (period files, archives, attachments) can show as folders, always with a list as the
  other view. Work never does ([ADR-0255](../decisions/0255-keep-sets-of-files-in-folders.md)).
- A page that is truly empty has the stacked document lines at its foot, `#D5DEDA` on white and
  `#2E3B36` on dark, at least 40px below the text. No other work screen has them (ADR-0246).
- A document has one form at four sizes: a block that stands for many documents, a row, a card, and a page. The number is
  on the left and the value on the right at every size. A smaller size drops content, not text size (board `DS-ukuran-objek`).
- A filled green button (`#2A6F5A`, 10px radius) means that this work waits for the person: at most one per decision, and
  none when nothing waits. What a person may do but does not have to is gray. Reject and delete have an outline and the same
  height, and no button is red ([ADR-0256](../decisions/0256-make-green-mean-work-that-waits.md), board `DS-tombol`).
- **Not ready to decide?** "Minta penjelasan" turns the bar into a field addressed to the requester. The row moves to
  "Menunggu jawaban" and comes back with the answer ([ADR-0257](../decisions/0257-ask-the-requester-before-deciding.md)).
- There are four radii: 6px for a chip, 10px for a button and a field, 14px for a row, a card, and a menu, and 18px for the sheet
  and a pop-up. An object 4px inside another has a radius 4px smaller. From 10px up the curve is a squircle, and only the
  background is clipped, so the focus ring stays ([ADR-0272](../decisions/0272-use-four-radii-with-a-squircle-curve.md), board `DS-sudut`).
  CSS `shape()` draws it without a script ([ADR-0290](../decisions/0290-draw-the-squircle-curve-without-a-script.md)).
- Black is for reading. A chosen filter is light sage `#DCE8E3` with a check, a finished step is gray with a check, and an
  avatar is gray.
- Dark is "Sage senja": every surface carries a dark sage tint (page `#111614`, surface `#18201D`),
  surfaces are separated by a 1px line instead of a shadow, the frame is the page color and the sheet
  the surface color, the primary button is light sage
  `#B9D3C8` with dark text, and object-type chips keep their light colors while their dots get
  lighter. Values are `color.dark` in [`tokens.json`](./tumaata/tokens.json). A high-contrast theme
  comes later.
- **Theme and color vision are two settings** that combine freely: light or dark, and standard, red-green, or blue-yellow. Color
  vision changes only the colors of statuses, flows, and object types (`color.vision`). The values are chosen and checked before,
  never recolored while the application runs. The mark and the word stay in every column (ADR-0275, board `DS-tema-gelap`).
- Controls and tabs are at least 44px tall. A table row is 40px for a mouse and 44px on a touch screen (ADR-0273).
- Forms: Enter adds a line, Ctrl+S saves a draft, Ctrl+Enter confirms.
- **A field knows its work** ([ADR-0266](../decisions/0266-let-a-field-know-the-work-it-belongs-to.md), boards `PR-1` to
  `PR-4`). It takes free text ("kemarin", "76,5 jt"), shows the meaning at the right, and has one sentence below that says
  what follows from the value. An unusual value is warned about and accepted. A plain text field is for names and free text.
- **A field draws its evidence only when there is something to compare with,** and its sentence says the same. Amber means
  held or possibly wrong. Test a form by covering its labels (board `PR-0`).
- **Floating surfaces have one order:** sheet, bars, choices, dialogs, messages. A calendar or list is never cut off and never
  covers its own field; it opens below, above, wider, or beside it, and as a sheet on a phone (ADR-0267, board `PR-L`).
- **An action that can be undone runs at once** and offers "Urungkan"; one that cannot be undone asks first and names its
  effect. A message is never the only place of an action (ADR-0268, board `PR-5`).
- **A status is a form and a word,** never a colored box, and says who or since when. Amber means held, close to a limit, or
  possibly wrong; red means late or failed; the rest is neutral. A detail starts with why, and a document chain shows the
  quantity at each step (ADR-0269, board `PR-6`).
- **Seven meanings, two colors** ([ADR-0274](../decisions/0274-give-messages-seven-meanings-and-two-colors.md), board `DS-status`).
  Failed and late are red (`status.late`), held and warning are amber (`status.warning`), and info, waiting, and done are
  neutral. Only the check of a message about work that has just succeeded is olive (`status.success`). A message stands closest to its problem: field, row, box, toast, dialog, or page. One part of a page has one box.
  A failed toast stays. A message says the fact and never "Peringatan" or "Error" as a title.
- **What is set once and seen each day is shown at its real size first:** a photo, a logo, and a print color. A preference applies
  at once and can be undone. A password asks for length only (ADR-0270, board `PR-7`).
- **Language, country, and currency are separate.** Language gives words and direction, the legal entity's country gives
  number and date formats, and the currency gives the decimals. Styles use start and end, never left and right.

## Show by tenant shape

- A screen shows a concept only when the tenant's own data uses it. A tenant with one legal entity
  and one branch sees only the period in the scope phrase. A spine shows only the flows the tenant
  runs. A section with no rules, such as segregation of duties or delegation, is one line with an
  "Add …" link.
- Each concept is checked on its own, from current data: a second legal entity, branch, or
  warehouse shows scope; a first team shows Teams; a user from a directory shows the source column.
  There is no size label, no user-count threshold, and no mode set from an onboarding answer.
  Onboarding creates data, such as the first company and its branches, and that data decides.
- What is hidden stays one step away: a link or "Pengaturan lanjutan", never a separate mode or a
  plan tier. Once data uses a concept, it appears for every user who can see that data.
- A settings screen opens with the settings most tenants change and lists the rest under
  "Pengaturan lanjutan", with a count of those in use ("3 dipakai"). E11c is the model.
- A new kind of setting starts under "Pengaturan lanjutan". It moves up only when most tenants
  change it.

## Drawings

- A message that fills a page, a panel, or a pop-up can have one small folder drawing, 48px, with the mark for held, done, empty,
  or failed. At most one per screen, and never in a row, a button, a form, a menu, a toast, a print, or an e-mail (ADR-0273).

## Time and state

- An SLA shows the share of working time used, its kind ("Respons pertama" or "Penyelesaian"), and
  the local deadline. The percentage rounds down, so 99.99% reads 99%. Green with "Dalam batas waktu" below
  50%, amber with "Mendekati batas" from 50%, ", naik ke team lead" once the 75% escalation is
  recorded, and red with "Lewat batas waktu" from 100%. The ticket's main label is the open target with the
  highest share; the other shows once it reaches 75%.
- A paused SLA is grey and reads "Dijeda · menunggu pelanggan", with the share frozen and the
  next review time. It is never red.
- A stack on the flow board names its unit and time: "240 faktur lunas selama November" counts a
  period, "41 faktur terbuka per 30 Nov" counts a position. A branch line that touches one
  document twice says so: "2 faktur terdampak · 3 masalah".
- A board says how fresh it is: "Data hingga 10.42 WIB", or "Kas tertunda · data lengkap hingga
  10.37 WIB" when one source lags.
- A finished row in a work list reads "Selesai · …" in place and disables its action.

## Loading

- The shell stays real. Only `main`, or the one list or panel that waits, turns into a skeleton.
- Skeletons follow Skullet: lay out the real content with the best data at hand, measure it, and
  draw a bar per text line and a block per box ([`skeleton.md`](../architecture/skeleton.md)). Never
  draw a skeleton by hand.
- No skeleton for a background refetch, an empty result, or an error, and none for a read that
  finishes within 120ms.
- A skeleton never shows the shape or figures of another scope; a scope change clears the old
  content first.

## Words

- Indonesian first, English as a full alternative, one language per screen.
- **Calm, clear, and in everyday words** ([ADR-0273](../decisions/0273-speak-calmly-in-everyday-words.md), board `DS-karakter`).
  A word with an everyday equal is replaced, such as "persetujuan" for "approval". Words from tax law stay. A supplier sends a
  "tagihan"; we send a customer a "faktur". No "mohon" or "silakan". "Anda" only tells the reader from someone else.
- Office verbs, not metaphors: "Perlu tindakan", "Pantau alur", "Atur alur", "Rekap hari ini".
- Money shows its currency (Rp 1.842.500.000). Dates read "24 Nov 2026".
- "syarat pembayaran" is payment terms; "termin" is a milestone or instalment invoice.
- After SMTP acceptance the status is "Diserahkan ke server email".
- A message says what happened, what comes next, and why, without exclamation marks.
- A denied or unavailable number is never shown as zero. A draft shows no document number. An action
  that cannot be undone says so before it runs.
- Sample data is labelled "contoh".

## Never

- Glass, glow, blurred shapes, or a gradient other than the sage card.
- Hard boxes: ink borders, square tables, or striped headers.
- Emoji as icons, illustrated heroes, or a drawing of a person, a face, or a mascot.
- Invented metrics, decorative charts, or figures without a source.
- A control that does nothing: hide it, or disable it with a reason.
- A placeholder for a screen whose data no endpoint serves.
