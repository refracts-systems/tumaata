# ADR-0270: Show an Account Setting at Its Real Size

- Status: Accepted
- Implementation: Partial (the mockups)
- Date: 2026-12-29
- Compatible with: ADR-0058, ADR-0144, ADR-0169, ADR-0241, ADR-0249, ADR-0266
- Supersedes: None
- Superseded by: None
- Amended by: ADR-0271 (decision 6: a pale color is refused)
- Changes: `docs/design/DESIGN.md`, the mockups

> **Related documents**
>
> - ADR index: [`./README.md`](./README.md)
> - The fields: [`./0266-let-a-field-know-the-work-it-belongs-to.md`](./0266-let-a-field-know-the-work-it-belongs-to.md)
> - The customer's logo: [`./0249-show-the-customer-logo-in-the-shell.md`](./0249-show-the-customer-logo-in-the-shell.md)
> - The mockups: [`../design/tumaata/README.md`](../design/tumaata/README.md)

## Context

Seven controls had no primitive: the six-digit code, a new password, the profile photo, the color of printed documents, the
personal preferences, the customer's logo, and signing in again. They are set once and seen each day. A mistake shows up
later and somewhere else: a photo that is blurred at 20px, a heading that is too light on paper, a white logo on a light bar.

## Decision

1. **The result is shown at its real size before it is used.** A photo at 34 and 20px beside the name, a logo in the light
   bar, the dark bar, and the narrowed spine, and a print color on paper in color and in black and white.
2. **The six-digit code is one field, not six boxes.** Pasting, autofill, and Arabic digits work. It is sent at the sixth digit.
   A wrong code stays selected, so that typing replaces it. The screen does not say how many attempts are left.
3. **A password has a length and a blocklist, no other rules.** At least 15 characters when it is the only factor, and 8 when
   the account also has a second one. Pasting and showing it are allowed. This follows NIST SP 800-63B-4, section 3.1.1.2.
4. **The code and the password are fields of the sign-in pages.** tumaata does not receive or store them (ADR-0169).
5. **A photo is cropped by dragging, keys, or buttons,** and the circle is always filled. Under 128px it warns. Without a photo,
   the initials show.
6. **The brand color is for headings on printed documents only,** never for buttons or states (ADR-0249). Below a contrast of
   4.5 to 1 on white it is refused, and the nearest darker tone is offered (ADR-0271).
7. **A preference applies at once and can be undone.** Language, theme, and row density belong to the person. The format of
   numbers and dates belongs to the legal entity, and the sentence says so (ADR-0144).
8. **A logo is checked on what a person will see:** too low when it is scaled, or almost white on the light bar. A file that is
   refused leaves the current logo in place.
9. **Signing in again returns the person to the same place with the same values.** It says why it is asked and until when it
   will not be asked again. A canceled sign-in changes nothing. An account without a second factor gets the step to add one.

## Alternatives

- **Six boxes for the code.** They look exact, but break pasting, autofill, and screen readers more easily.
- **Require capitals, digits, and symbols.** People answer such rules in predictable ways, and the standard forbids them.
- **A strength bar from weak to strong.** It judges without saying what is missing. The ruler shows the length that is needed.
- **Accept a light print color for a large heading.** ADR-0271 says why not.

## Consequences

- The password policy of ZITADEL must be set to a minimum length of 15 without character classes. Its console guide, read on
  2026-12-29, lists one minimum length and four character classes. It names no blocklist and no other length for an account
  with a second factor. Until those exist, the length is 15 for everyone, and the board shows the target.
- Rows in the board's preference table are lower than 44px in the compact density. A control in a row keeps its own 44px.

## Implementation status

- [x] The board `PR-7-akun-dan-tampilan`, in four languages, light and dark, and at the width of a phone
- [ ] The password policy of ZITADEL, and a way to check a new password against a blocklist
- [ ] The asset store for photos and logos (ADR-0249)
- [ ] The application, from January 2027
