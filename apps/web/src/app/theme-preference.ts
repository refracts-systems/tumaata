export const THEME_STORAGE_KEY = "tumaata.theme"

// ADR-0153: a browser that chose a theme before the rename still holds it under this key.
const FORMER_THEME_STORAGE_KEY = "ritsei.theme"

export const storedDarkTheme = (storage: Pick<Storage, "getItem">): boolean | undefined => {
  const stored = storage.getItem(THEME_STORAGE_KEY) ?? storage.getItem(FORMER_THEME_STORAGE_KEY)

  return stored === "dark" || stored === "light" ? stored === "dark" : undefined
}

/** The stored choice, or what the operating system prefers. */
export const initialDarkTheme = (): boolean => {
  try {
    const storage = globalThis.localStorage
    const stored = storage === undefined ? undefined : storedDarkTheme(storage)

    if (stored !== undefined) return stored
  } catch {
    // Storage can be unavailable (private mode, blocked site data); use the OS preference.
  }

  return globalThis.matchMedia("(prefers-color-scheme: dark)").matches
}

/** Portaled overlays (dialogs, popovers) render outside the shell, so the root carries the theme. */
export const showTheme = (dark: boolean) => {
  document.documentElement.dataset["theme"] = dark ? "dark" : "light"
}
