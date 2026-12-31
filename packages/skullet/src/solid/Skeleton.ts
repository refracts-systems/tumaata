import {
  createComponent,
  createEffect,
  createMemo,
  createRoot,
  isHydrating,
  isPending,
  Loading,
  onCleanup,
  Show,
  untrack,
  useContext,
  type Accessor,
  type Element as SolidElement,
} from "solid-js";
import { isServer, ssr } from "@solidjs/web";
import {
  ATTR_GHOST,
  ATTR_LAYER,
  ATTR_LOADING,
  ATTR_PANE,
  ATTR_REVEAL,
  ATTR_SNAPSHOT,
  ATTR_STATUS,
  keepChoices,
  Reveal,
  shapeEra,
} from "../lib";
import { scriptFor, SkulletContext } from "./config";
import { element } from "./element";

export interface SkeletonProps<T> {
  /** Shows the skeleton, even over `data`. */
  loading?: boolean;
  /** Usually an async memo's value. A skeleton while it's not ready, `null` or `undefined`, and while a new value is pending. */
  data?: T | null;
  /** Stands in for `data` to draw the skeleton before any has loaded. */
  sample?: T;
  /** Remembers the shape under this key across visits. Read once. */
  id?: string;
  /** Set to `false` to neither store this shape nor draw from a stored one. Read once. */
  remember?: boolean;
  /** Read to screen readers while loading, in place of the skeleton — "Loading profile". Read once. */
  label?: string;
  /** Called once content has come in over a skeleton. */
  onReveal?: () => void;
  children: (data: Accessor<T>) => SolidElement;
}

// Its overloads leave `createComponent` the one that takes a callback
const When = Show as (props: {
  when: boolean;
  fallback?: SolidElement;
  children: SolidElement;
}) => SolidElement;

// Never settles: what reads it waits, as for a fetch, until there's a value to run again with
const never = new Promise<never>(() => {});

/** A skeleton of its children while `data` loads, then a crossfade to them. */
export function Skeleton<T>(props: SkeletonProps<T>): SolidElement {
  const config = useContext(SkulletContext);
  const driven = "data" in props;
  // Whether children are created before there's data, so what they fetch doesn't wait for it.
  // Not on a server, where a read that never settles would hold the stream, nor hydrating, which has to make the same tree,
  // nor with `loading`, whose skeleton is drawn from `data`
  const eager =
    driven && !isServer && !isHydrating() && !untrack(() => props.loading);
  // Kept when `data` goes back to null, so children never read a missing value
  const held = createMemo<T | null | undefined>((last) => {
    const value = props.data;
    return value ?? last ?? (eager ? (never as never) : value);
  });

  let host!: HTMLElement;
  let pane!: HTMLElement;
  let content!: HTMLElement;
  let loading: HTMLElement | undefined;
  let holder: HTMLElement | undefined;
  let dropGhost: (() => void) | undefined;

  // `pending` while a read of `data` isn't ready, when only the sample can be drawn
  const skeleton = (pending: boolean) => {
    if (!isServer) keepChoices();
    const value = createMemo<T | null | undefined>(
      (last) => (pending ? null : props.data) ?? props.sample ?? last,
    );
    return element(
      "div",
      { "aria-busy": "true", ref: (node) => (holder = node) },
      () => [
        props.label &&
          element("span", { [ATTR_STATUS]: "" }, () => props.label),
        element(
          "div",
          {
            [ATTR_LOADING]: "",
            "aria-hidden": "true",
            inert: true,
            ref: (node) => (loading = node),
          },
          () => [
            element("div", { [ATTR_GHOST]: "" }, () =>
              // Whatever else its children wait for would hold the page: a skeleton without them is drawn from memory
              createRoot((drop) => {
                dropGhost = drop;
                return createComponent(Loading, {
                  get children() {
                    return createComponent(When, {
                      get when() {
                        return !driven || value() != null;
                      },
                      get children() {
                        return props.children(value as Accessor<T>);
                      },
                    });
                  },
                });
              }),
            ),
            element("div", { [ATTR_SNAPSHOT]: "" }),
            element("div", { [ATTR_LAYER]: "" }),
          ],
        ),
        // Not an element of Solid's: the client neither has the script nor claims it
        isServer && ssr(scriptFor(config, pending)),
      ],
    );
  };

  const tree = element(
    "div",
    { [ATTR_REVEAL]: "", ref: (node) => (host = node) },
    () =>
      element("div", { [ATTR_PANE]: "", ref: (node) => (pane = node) }, () =>
        // Rendered once and kept live; its first read of `data` waits under its own boundary, not the page's
        element("div", { ref: (node) => (content = node) }, () =>
          createComponent(Loading, {
            get fallback() {
              return skeleton(true);
            },
            get children() {
              const begun = createMemo<boolean>(
                (was) =>
                  was ||
                  eager ||
                  (!props.loading && (!driven || props.data != null)),
              );
              return createComponent(When, {
                get when() {
                  return begun();
                },
                get fallback() {
                  return skeleton(false);
                },
                get children() {
                  const children = props.children(held as Accessor<T>);
                  // Keeps the boundary closed until there's data: once open, a first read of missing data would hold whatever else on the page changed with it
                  return eager ? [children, () => (held(), "")] : children;
                },
              });
            },
          }),
        ),
      ),
  );

  let reveal: Reveal | undefined;
  let shown = false;
  let era: number | undefined;
  let filling: MutationObserver | undefined;
  const options = () => ({
    data: untrack(held),
    rendered: driven,
    sample: untrack(() => props.sample) !== undefined,
  });

  const show = () => {
    // Its data is ready, but not all its children read, or a stream has yet to fill it
    if (holder && content.contains(holder)) {
      filling = new MutationObserver(() => {
        filling?.disconnect();
        show();
      });
      filling.observe(content, { childList: true });
      return;
    }
    content.hidden = false;
    reveal!.show(content, options());
    shown = true;
    era = shapeEra();
  };

  // Before the next effect, which waits for `data` to be ready
  createEffect(
    () => {},
    () => {
      reveal = untrack(
        () =>
          new Reveal(host, {
            id: props.id,
            label: props.label,
            nonce: config?.nonce,
            reveal: config?.reveal,
            remember: props.remember ?? config?.remember,
            onReveal: () => props.onReveal?.(),
          }),
      );
      if (holder && loading && content.contains(holder)) {
        // Out of Solid's hands, so it can fade; the content stays in the page, where a stream can find it
        content.hidden = true;
        // Still waiting on more than the sample: its HTML would stream into a skeleton Solid no longer has, so it's drawn without
        const late = holder.querySelectorAll('template[id^="pl-"]');
        if (late.length) {
          dropGhost?.();
          for (const node of late) node.remove();
        }
        // Claimed already, and Solid would look for them again as the content streams in
        for (const node of holder.querySelectorAll("[_hk]")) {
          node.removeAttribute("_hk");
        }
        host.append(content);
        pane.append(
          ...[...holder.children].filter((node) => node.localName !== "script"),
        );
        reveal.adopt(pane, loading);
      } else {
        reveal.adopt(pane, null, options());
        shown = true;
        era = shapeEra();
      }
    },
  );
  createEffect(
    () => {
      const pending = driven && isPending(() => props.data);
      const missing = driven && props.data == null;
      return props.loading || pending || missing
        ? missing
          ? "load"
          : "refetch"
        : "show";
    },
    (next) => {
      filling?.disconnect();
      if (next === "show") {
        if (!shown) show();
      } else if (shown) {
        // A skeleton over what was on screen takes its exact shape, unless shapes were forgotten since
        const exact = era === shapeEra();
        reveal!.load(exact ? content.cloneNode(true) : undefined, {
          exact,
          refetch: next === "refetch",
        });
        shown = false;
      }
    },
  );
  onCleanup(() => {
    filling?.disconnect();
    reveal?.destroy();
  });

  return tree;
}
