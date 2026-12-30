import {
  createComponent,
  createContext,
  createEffect,
  useContext,
  type Element as SolidElement,
} from "solid-js";
import { isServer, ssr } from "@solidjs/web";
import {
  inlineScriptTag,
  setDebug,
  skulletCSS,
  type RevealMode,
  type SkulletMode,
  type SkulletText,
  type SkulletTheme,
} from "../lib";
import { element } from "./element";

export type SkulletConfig = {
  /** Set on the inline script and stylesheets skullet renders, for a Content Security Policy. */
  nonce?: string;
  theme?: SkulletTheme;
  mode?: SkulletMode;
  /** Set to `false` to store no shapes and draw from none, for everything inside. */
  remember?: boolean;
  /** Where text bars run: from `top` (ascender, cap-height, x-height) down to `bottom` (baseline, descender). */
  text?: SkulletText;
  /** How content replaces its skeleton: `smart` (the default), `together`, `sequence`, `sweep`, or a `RevealSpec` of your own. */
  reveal?: RevealMode;
  /** Outlines every reveal with where its skeleton came from and whether anything moved. */
  debug?: boolean;
};

export const SkulletContext = createContext<SkulletConfig | null>(null);

type Page = { needed?: boolean; closed?: boolean; sent?: boolean };

// Per provider, so per server render: where its full inline script stands
const pages = new WeakMap<SkulletConfig, Page>();

/** The inline script for a server-rendered skeleton: a stub where the provider's full one is certain to be sent. `discardable` when Solid can drop it before it's sent. */
export function scriptFor(config: SkulletConfig | null, discardable: boolean) {
  const page = config && pages.get(config);
  // The stub queues until the provider's own script, after its children
  if (page && discardable && !page.closed) page.needed = true;
  const stub = !!page && !!(page.sent || (discardable && !page.closed));
  if (page && !discardable) page.sent = true;
  return inlineScriptTag(config?.nonce, stub);
}

/** Settings for every skullet component inside — per request on the server, as a nonce must be. */
export function SkulletProvider(
  props: SkulletConfig & { children?: SolidElement },
): SolidElement {
  const outer = useContext(SkulletContext);
  const nonce = () => props.nonce ?? outer?.nonce;
  createEffect(
    () => props.debug,
    (debug) => {
      if (debug !== undefined) setDebug(debug);
    },
  );

  // Over the props object itself, so components inside read every change
  const value = Object.create(props, {
    nonce: { get: nonce },
  }) as SkulletConfig;
  const page: Page = (outer && pages.get(outer)) ?? {};
  pages.set(value, page);

  return [
    element("style", {
      get nonce() {
        return nonce();
      },
      get textContent() {
        return skulletCSS(props).replaceAll("</", "<\\/");
      },
    }),
    createComponent(SkulletContext, {
      value,
      get children() {
        return props.children;
      },
    }),
    // Last, once its children have said whether they need it; the client neither has it nor claims it
    isServer &&
      !outer &&
      (() => {
        page.closed = true;
        if (!page.needed || page.sent) return "";
        page.sent = true;
        return ssr(inlineScriptTag(nonce())) as unknown as SolidElement;
      }),
  ];
}
