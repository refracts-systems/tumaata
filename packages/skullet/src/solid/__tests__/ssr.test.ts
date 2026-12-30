// @vitest-environment node
import { createComponent } from "solid-js";
import { renderToString } from "@solidjs/web";
import { expect, it, vi } from "vitest";
import { INLINE_SCRIPT, INLINE_STUB } from "../../lib";
import { Skeleton, SkulletProvider } from "..";
import { element } from "../element";
import { ADA, SAMPLE, serve, type User } from "./served";

const count = (html: string, text: string) => html.split(text).length - 1;

it("renders content that's ready, with no skeleton or script", async () => {
  const [, html] = await serve("ready");
  expect(html).toContain("Ada Lovelace");
  expect(html).not.toContain("skullet-loading");
  expect(html).not.toContain("aria-busy");
  expect(html).not.toContain(INLINE_SCRIPT);
});

it("renders the sample's skeleton and the script while there's no data", async () => {
  const [, html] = await serve("missing");
  expect(html).toContain('aria-busy="true"');
  expect(html).toContain("skullet-loading");
  expect(html).toContain("inert");
  expect(html).toContain("Sample Person");
  expect(html).toContain("Loading profile");
  expect(count(html!, INLINE_SCRIPT)).toBe(1);
});

it("runs its children only when there's data or a sample", () => {
  const children = vi.fn(() => "content");
  const html = renderToString(() =>
    createComponent(Skeleton<User>, { data: null, children }),
  );
  expect(children).not.toHaveBeenCalled();
  expect(html).toContain("skullet-loading");
});

it("streams the skeleton at once, then the content", async () => {
  const [, shell, ...rest] = await serve("awaited");
  expect(shell).toContain("Sample Person");
  expect(shell).toContain("after");
  expect(shell).toContain(INLINE_SCRIPT);
  expect(shell).not.toContain("Ada Lovelace");
  expect(rest.join("")).toContain("Ada Lovelace</b>");
});

it("sends a provider's full script once, with its nonce", async () => {
  const [, html] = await serve("provided");
  expect(count(html!, INLINE_SCRIPT)).toBe(1);
  expect(count(html!, INLINE_STUB)).toBe(1);
  expect(count(html!, '<script nonce="abc123">')).toBe(2);
  expect(html).toMatch(/<style[^>]* nonce="abc123"[^>]*>:root/);
});

it("sends a provider's full script once, after skeletons Solid could drop", async () => {
  const [, shell, ...rest] = await serve("streamed");
  expect(count(shell!, 'aria-busy="true"')).toBe(2);
  expect(count(shell!, INLINE_STUB)).toBe(2);
  expect(count(shell!, INLINE_SCRIPT)).toBe(1);
  expect(shell!.lastIndexOf(INLINE_STUB)).toBeLessThan(
    shell!.indexOf(INLINE_SCRIPT),
  );
  expect(rest.join("")).not.toContain(INLINE_SCRIPT);
});

it("gives a provider inside another its nonce", () => {
  const html = renderToString(() =>
    createComponent(SkulletProvider, {
      nonce: "abc123",
      get children() {
        return createComponent(SkulletProvider, {
          mode: "dark",
          get children() {
            return createComponent(Skeleton<User>, {
              data: null,
              sample: SAMPLE,
              children: (user) => element("p", {}, () => user().name),
            });
          },
        });
      },
    }),
  );
  expect(html).toContain('<script nonce="abc123">');
});

it("never lets a theme close its style", () => {
  const html = renderToString(() =>
    createComponent(SkulletProvider, {
      theme: { radius: "</style><script>alert(1)</script>" },
      get children() {
        return createComponent(Skeleton<User>, {
          data: ADA,
          children: () => "",
        });
      },
    }),
  );
  expect(html).not.toContain("</style><script>");
});
