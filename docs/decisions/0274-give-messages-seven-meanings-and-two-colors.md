# ADR-0274: Give Messages Seven Meanings and Two Colors

- Status: Accepted
- Implementation: Not built (decided and drawn on the board `DS-status`)
- Date: 2026-12-29
- Compatible with: ADR-0256, ADR-0267, ADR-0268, ADR-0273
- Amends: ADR-0269 (names the meanings behind its forms and colors, and adds the place of a message)
- Amended by: ADR-0275 (the value of red, and the olive check of work that has just succeeded)
- Supersedes: None
- Superseded by: None
- Changes: `docs/design/DESIGN.md`, `docs/design/tumaata/tokens.json`, the boards of page 0

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - Form and word: [`./0269-read-status-from-form-and-word.md`](./0269-read-status-from-form-and-word.md)
> - Actions and messages: [`./0268-undo-what-can-be-undone-and-ask-only-before-the-rest.md`](./0268-undo-what-can-be-undone-and-ask-only-before-the-rest.md)
> - Words and drawings: [`./0273-speak-calmly-in-everyday-words.md`](./0273-speak-calmly-in-everyday-words.md)

## Context

The rules for warnings and errors were spread over five boards, and they did not agree. Page 0 still drew "Menunggu" in an amber
box, while ADR-0269 says that waiting is neutral. Two ambers with different meanings, `#6E4E00` for waiting and `#7A4B00` for a
warning, looked the same. The amber of a warning had no token. A box on the dark theme board said "warning" in red. "Info" was
drawn once in blue, without a rule. No rule said where a message belongs.

## Decision

1. **There are seven meanings and two colors.** Each meaning has its own mark, so it reads without color.

   | Meaning | Mark        | Color   | Work                                         |
   | ------- | ----------- | ------- | -------------------------------------------- |
   | Failed  | cross       | red     | Did not happen; the message names a way out  |
   | Late    | exclamation | red     | Goes on, but comes first                     |
   | Held    | pause       | amber   | Stops until someone decides; name the person |
   | Warning | triangle    | amber   | Goes on; possibly wrong, or close to a limit |
   | Info    | i           | neutral | Nothing to do; changes how the page is read  |
   | Waiting | clock       | neutral | Someone else's turn, or runs by itself       |
   | Done    | check       | neutral | Nothing to do                                |

2. **Amber is one value.** `status.warning` is `#7A4B00` on `#FBF1D9`, and `#E6C27A` on `#38301A` in the dark theme. The tokens
   `status.waiting`, `status.done`, and `status.approved` are removed.
3. **A message stands closest to its problem,** and one problem shows in one place on a page: under the field, in the row, in a box
   above the part it is about, in a toast for the result of the last button, in a dialog only before something that cannot be
   undone, or on the whole page when there is nothing else to show.
4. **One part of a page has one box.** More problems become a list in that box, in the order failed, late, held, warning. The box
   has the color of the first.
5. **A failed toast stays** until the action is tried again or the toast is closed. Any other toast leaves after at most 8 seconds.
6. **A message says the fact, not its kind.** "Peringatan", "Error", and "Info" are never a title.
7. **Color tells a state, never an action.** A button that rejects or deletes is not red, and a dialog has no warning color.

## Alternatives

- **Four colors, with blue for info and green for success.** Common in other systems. Here blue already means stock and purchasing,
  and green means work that waits for the reader.
- **A separate color for held and for warning.** The two would be hard to tell apart, and both ask for the same thing: look here.
  The mark and the word carry the difference.
- **All messages as toasts.** A toast is missed when a person looks elsewhere, and it is far from the field that is wrong.

## Consequences

- One row with a problem stands out in a list of ten.
- About forty boards still carry the old values and boxes. They change together with the radii and the words.
- A new kind of message has to choose one of the seven meanings and one of the places first.

## Implementation status

- [x] The boards `DS-status`, `DS-sistem-desain`, and `DS-tema-gelap`
- [ ] The screens of pages 1 and 2 and the primitives of the canvas
- [ ] The application, from January 2027
