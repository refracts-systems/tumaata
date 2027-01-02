/**
 * The address as a browser reads it, when it is on the server that an administrator approved. Null is a
 * report without a link, and undefined one that leads elsewhere.
 */
export const linkOn = (
  opensAt: string | undefined,
  link: string | null,
): string | null | undefined => {
  if (link === null) return null
  const url = URL.canParse(link) ? new URL(link) : undefined

  return url !== undefined && url.origin === opensAt && url.username === "" && url.password === ""
    ? url.href
    : undefined
}
