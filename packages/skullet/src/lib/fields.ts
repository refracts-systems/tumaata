import { ATTR_APART, ATTR_LOADING } from "./constants";
import { native } from "./native";

const FIELDS = new Set([
  "button",
  "fieldset",
  "input",
  "object",
  "output",
  "select",
  "textarea",
]);
const RADIOS = "input[type=radio]:checked";

// Each field set apart, and the form its own attribute named
const apart = new WeakMap<Element, string | null>();

function joinsForms(element: Element) {
  const { localName } = native(element);
  if (!localName.includes("-")) return FIELDS.has(localName);
  const made = customElements.get(localName) as
    | { formAssociated?: boolean }
    | undefined;
  // Undefined yet, it could still turn out to be one
  return !made || !!made.formAssociated;
}

function formFor(root: Element, pane: string) {
  const made = root.querySelector(`:scope > [${ATTR_APART}="${pane}"]`);
  if (made) return made.id;
  const form = document.createElement("form");
  form.id = `${ATTR_APART}-${Math.random().toString(36).slice(2)}`;
  form.setAttribute(ATTR_APART, pane);
  form.style.setProperty("display", "none", "important");
  root.append(form);
  return form.id;
}

/** Moves the fields in `content` to an empty form in `root`, one for each `pane`: out of the page's forms and radio groups, with all that CSS selects by kept. */
export function setApart(content: ParentNode, root: Element, pane: string) {
  for (const field of content.querySelectorAll("*")) {
    if (!joinsForms(field)) continue;
    const named = field.getAttribute("form");
    // Already, perhaps by a skeleton inside this one
    if (apart.has(field) && named?.startsWith(ATTR_APART)) continue;
    const own = field.closest("form");
    if (named === null && own && content.contains(own)) continue;
    apart.set(field, named);
    field.setAttribute("form", formFor(root, pane));
  }
}

/** Gives fields of `content` that were a skeleton's their own form back. */
export function rejoin(content: Element) {
  for (const field of content.querySelectorAll(`[form^="${ATTR_APART}"]`)) {
    if (!apart.has(field) || field.closest(`[${ATTR_LOADING}]`)) continue;
    const named = apart.get(field)!;
    apart.delete(field);
    if (named === null) field.removeAttribute("form");
    else field.setAttribute("form", named);
  }
}

const block = (event: Event) => {
  event.preventDefault();
  event.stopPropagation();
};

/** Stops a form drawn in `root` submitting, as a button elsewhere can by its id. */
export const blockSubmit = (root: Element) =>
  root.addEventListener("submit", block, true);

let kept: HTMLInputElement[] | null = null;

/** Notes the page's checked radios: called before a skeleton goes in, as one of its own unchecks any in the same group. */
export function keepChoices() {
  if (kept) return;
  kept = [...document.querySelectorAll<HTMLInputElement>(RADIOS)];
  queueMicrotask(() => (kept = null));
}

/** Checks again what a skeleton unchecked on its way in, once its own are set apart. */
export function returnChoices() {
  for (const radio of kept ?? []) {
    if (radio.checked || !radio.isConnected) continue;
    const root = radio.getRootNode() as Document | ShadowRoot;
    const taken = [...root.querySelectorAll<HTMLInputElement>(RADIOS)].some(
      ({ name, form }) => name === radio.name && form === radio.form,
    );
    if (!taken) radio.checked = true;
  }
}
