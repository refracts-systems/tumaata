/** The theme's options that are read once and drawn; its colours reach the bones through CSS. */
export const DRAWN = [
  "--skullet-text-top",
  "--skullet-text-bottom",
  "--skullet-radius",
  "--skullet-animation",
  "--skullet-speed",
];

/** Calls `changed` when an option `root`'s host inherits does; a browser too old to transition one never calls. */
export function watchTheme(root: ShadowRoot, changed: () => void) {
  const watcher = document.createElement("i");
  // The browser reports a changed option as a transition, and in a shadow root no page style or listener meets it
  watcher.style.cssText = `position:absolute;visibility:hidden;transition:${DRAWN.map((name) => `${name} 1ms allow-discrete`).join()}`;
  watcher.addEventListener("transitionstart", changed);
  root.append(watcher);
  return watcher;
}
