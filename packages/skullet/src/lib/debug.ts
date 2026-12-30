import { ATTR_DEBUG, ATTR_XRAY } from "./constants";
import { native } from "./native";

type Entry = {
  state: "loading" | "shown";
  source?: string;
  moved?: { width: number; height: number };
  pinned?: boolean; // in something fixed, so it stays put as the page scrolls
};

const entries = new Map<Element, Entry>();
let enabled: boolean | undefined;
let host: HTMLElement | null = null;
let frame = 0;

function fromPage() {
  try {
    return (
      new URLSearchParams(location.search).has("skullet-debug") ||
      localStorage.getItem("skullet:debug") === "1"
    );
  } catch {
    return false;
  }
}

const everywhere = () =>
  (enabled ??= typeof window !== "undefined" && fromPage());

/** On with `?skullet-debug`, `skullet:debug` = "1" in localStorage or `setDebug(true)`; for `element`, also inside `[skullet-debug]`. */
export const debugging = (element?: Element | null) =>
  everywhere() || !!element?.closest(`[${ATTR_DEBUG}]`);

export function setDebug(on: boolean) {
  enabled = on;
  if (on) start();
  else stop();
}

export function reportLoading(reveal: Element | null, source: string) {
  if (!reveal || !debugging(reveal)) return;
  entries.set(reveal, { state: "loading", source, pinned: pinned(reveal) });
  show();
}

export function reportReveal(
  reveal: Element | null,
  moved: { width: number; height: number },
) {
  if (!reveal || !debugging(reveal)) return;
  entries.set(reveal, {
    pinned: pinned(reveal),
    ...entries.get(reveal),
    state: "shown",
    moved,
  });
  show();
}

function pinned(element: Element | null): boolean {
  if (!element) return false;
  return (
    getComputedStyle(element).position === "fixed" ||
    pinned(native(element).parentElement)
  );
}

// Drawn at once, not on the next frame: a throttled page, like a test's iframe, may wait long for one
function show() {
  start();
  cancelAnimationFrame(frame);
  draw();
}

const PANEL_CSS = `
:host { all: initial; }
/* Outlines, as a border past the page's edge would make it scroll */
.box { position: absolute; outline: 1px dashed; outline-offset: 1px; border-radius: 4px; }
.pinned { position: fixed; }
.label {
  position: absolute; left: -2px; bottom: 100%; margin-bottom: 4px;
  padding: 1px 6px; border-radius: 4px; white-space: nowrap;
  font: 500 11px/16px ui-monospace, SFMono-Regular, Menlo, monospace; color: #fff;
}
.loading { outline-color: #3b82f6; } .loading .label { background: #3b82f6; }
.still { outline-color: #22c55e; } .still .label { background: #16a34a; }
.moved { outline-color: #ef4444; outline-style: solid; } .moved .label { background: #dc2626; }
.panel {
  position: fixed; right: 12px; bottom: 12px; display: flex; gap: 8px; align-items: center;
  padding: 6px 10px; border-radius: 8px; background: #111; color: #fff; pointer-events: auto;
  font: 500 12px/16px ui-sans-serif, system-ui, sans-serif; box-shadow: 0 4px 16px rgb(0 0 0 / 0.3);
}
.panel label { display: flex; gap: 4px; align-items: center; cursor: pointer; }
`;

function start() {
  if (typeof document === "undefined") return;
  if (!host?.isConnected) {
    host = document.createElement("div");
    // In the page, not fixed over it: scrolling is off the main thread, so a fixed box trails its reveal
    host.style.cssText =
      "position:absolute;top:0;left:0;width:100%;overflow-x:clip;pointer-events:none;z-index:2147483647";
    const shadow = host.attachShadow({ mode: "open" });
    // Adopted, as a policy can block a <style>; jsdom has neither this nor anything to look at
    if (shadow.adoptedStyleSheets) {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(PANEL_CSS);
      shadow.adoptedStyleSheets = [sheet];
    }
    const boxes = document.createElement("div");
    boxes.className = "boxes";
    shadow.append(boxes);
    document.body.append(host);
  }
  // The panel, and its x-ray toggle, are for the whole page only
  const shadow = host.shadowRoot!;
  if (enabled && !shadow.querySelector(".panel")) {
    const panel = document.createElement("div");
    panel.className = "panel";
    const toggle = document.createElement("input");
    toggle.type = "checkbox";
    toggle.className = "xray";
    toggle.addEventListener("change", () => {
      document.documentElement.toggleAttribute(ATTR_XRAY, toggle.checked);
    });
    const label = document.createElement("label");
    label.append(toggle, " x-ray");
    panel.append("skullet debug ", label);
    shadow.append(panel);
  }
  if (!frame) frame = requestAnimationFrame(draw);
}

function stop() {
  host?.shadowRoot?.querySelector(".panel")?.remove();
  document.documentElement.removeAttribute(ATTR_XRAY);
  if ([...entries.keys()].some((reveal) => debugging(reveal))) return;
  cancelAnimationFrame(frame);
  frame = 0;
  host?.remove();
  host = null;
}

const describe = ({ state, source, moved }: Entry) => {
  const from = source ? ` · ${source}` : "";
  if (state === "loading") return { kind: "loading", text: `skeleton${from}` };
  if (!moved || (moved.width === 0 && moved.height === 0)) {
    return { kind: "still", text: `✓ no movement${from}` };
  }
  return {
    kind: "moved",
    text: `✗ moved ${moved.width}×${moved.height}px${from}`,
  };
};

// Follows every tracked reveal each frame, so layout and inner scrollers never leave a box behind
function draw() {
  frame = 0;
  if (!host?.shadowRoot) return;
  const boxes = host.shadowRoot.querySelector(".boxes")!;

  for (const reveal of entries.keys()) {
    if (!reveal.isConnected || !debugging(reveal)) entries.delete(reveal);
  }

  const origin = host.getBoundingClientRect();
  const items = [...entries];
  while (boxes.children.length > items.length) boxes.lastElementChild!.remove();
  items.forEach(([reveal, entry], index) => {
    let box = boxes.children[index] as HTMLElement | undefined;
    if (!box) {
      box = boxes.appendChild(document.createElement("div"));
      const label = box.appendChild(document.createElement("span"));
      label.className = "label";
    }
    const rect = reveal.getBoundingClientRect();
    const { kind, text } = describe(entry);
    const { left, top } = entry.pinned ? { left: 0, top: 0 } : origin;
    box.className = `box ${kind}${entry.pinned ? " pinned" : ""}`;
    Object.assign(box.style, {
      left: `${rect.left - left}px`,
      top: `${rect.top - top}px`,
      width: `${rect.width}px`,
      height: `${rect.height}px`,
    });
    box.firstElementChild!.textContent = text;
  });

  if (enabled || entries.size) frame = requestAnimationFrame(draw);
}
