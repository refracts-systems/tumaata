import { flush } from "solid-js";
import { hydrate } from "@solidjs/web";
import { bonesIn, settle as settled } from "@skullet/test-cases";
import { commands } from "vitest/browser";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FADE_DURATION, forgetShapes } from "../../lib";
import { act, ADA, log, pages } from "./served";

const settle = () => settled(FADE_DURATION + 50);

let dispose: (() => void) | null = null;
let container: HTMLElement;
let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // Solid's own record of a page's hydration, as a new page would have none
  Reflect.deleteProperty(window, "_$HY");
  log.length = 0;
  container = document.body.appendChild(document.createElement("div"));
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error");
});

afterEach(() => {
  dispose?.();
  dispose = null;
  vi.restoreAllMocks();
  forgetShapes();
  document.body.replaceChildren();
});

// Unlike innerHTML, runs the scripts, as a page being parsed does
const parse = (html: string, into: HTMLElement) =>
  into.append(document.createRange().createContextualFragment(html));

const serve = (name: string) =>
  commands.serve("/src/solid/__tests__/served.ts", name) as Promise<string[]>;

const start = (name: string) => {
  dispose = hydrate(pages[name]!, container);
};

const reveal = () => container.querySelector("[skullet-reveal]")!;

const expectNoMismatch = () => {
  const said = warn.mock.calls.map((call: unknown[]) => String(call[0]));
  expect(said.filter((text: string) => /hydrat/i.test(text))).toEqual([]);
  expect(error).not.toHaveBeenCalled();
};

it("hydrates content that was ready, keeping what the server sent", async () => {
  const html = (await serve("ready")).join("");
  expect(html).toContain("Ada Lovelace");
  expect(html).not.toContain("skullet-loading");
  parse(html, container);
  const button = container.querySelector("button")!;

  start("ready");
  await settle();
  expectNoMismatch();
  expect(container.querySelector("button")).toBe(button);
  expect(container.textContent).toContain("after");
  expect(reveal().hasAttribute("aria-busy")).toBe(false);
  button.click();
  expect(log).toEqual(["clicked Ada Lovelace"]);
});

it("draws a served skeleton before hydrating, then takes it over", async () => {
  parse((await serve("missing")).join(""), container);
  const ghost = container.querySelector("[skullet-ghost]")!;
  await expect.poll(() => bonesIn(container).length).toBe(1);

  start("missing");
  await settle();
  expectNoMismatch();
  expect(container.querySelector("[skullet-ghost]")).toBe(ghost);
  expect(ghost.textContent).toBe("Sample Person");
  expect(container.querySelector("[skullet-status]")?.textContent).toBe(
    "Loading profile",
  );
  expect(reveal().getAttribute("aria-busy")).toBe("true");
  expect(bonesIn(container)).toHaveLength(1);
});

it("draws a forced skeleton from the data it was given", async () => {
  parse((await serve("forced")).join(""), container);
  start("forced");
  await settle();
  expectNoMismatch();
  expect(container.querySelector("[skullet-ghost]")?.textContent).toBe(
    "Ada Lovelace",
  );
  expect(bonesIn(container)).toHaveLength(1);
});

it("hydrates content whose stream ended first, without fetching it again", async () => {
  parse((await serve("awaited")).join(""), container);
  const button = container.querySelector("button")!;
  expect(button.textContent).toBe("Ada Lovelace");
  expect(button.closest("[hidden]")).toBeNull();

  start("awaited");
  await settle();
  expectNoMismatch();
  expect(container.querySelector("button")).toBe(button);
  expect(container.querySelector("[skullet-loading]")).toBeNull();
  button.click();
  expect(log).toEqual(["clicked Ada Lovelace"]);
});

it("reveals content that streams in after hydrating", async () => {
  const [head, shell, ...rest] = await serve("awaited");
  parse(head! + shell!, container);
  start("awaited");
  await settle();
  expect(reveal().getAttribute("aria-busy")).toBe("true");
  expect(bonesIn(container)).toHaveLength(1);

  parse(rest.join(""), container);
  await expect.poll(() => reveal().hasAttribute("aria-busy")).toBe(false);
  // Fading, rather than gone at once
  expect(container.querySelector("[skullet-loading]")).not.toBeNull();
  await settle();
  expectNoMismatch();
  expect(container.querySelector("[skullet-loading]")).toBeNull();
  const button = container.querySelector("button")!;
  expect(button.textContent).toBe("Ada Lovelace");
  expect(button.closest("[hidden]")).toBeNull();
  button.click();
  expect(log).toEqual(["revealed", "clicked Ada Lovelace"]);
});

it("draws every skeleton from the one script after them, then hydrates", async () => {
  // Left by an earlier test, as a new page would have none
  Reflect.deleteProperty(window, Symbol.for("skullet.boot"));
  const [head, shell, ...rest] = await serve("streamed");
  parse(head! + shell!, container);
  await expect.poll(() => bonesIn(container).length).toBe(2);

  start("streamed");
  await settle();
  expect(bonesIn(container)).toHaveLength(2);
  parse(rest.join(""), container);
  await expect.poll(() => log).toEqual(["revealed", "revealed"]);
  await settle();
  expectNoMismatch();
  const buttons = [...container.querySelectorAll("button")];
  expect(buttons.map((button) => button.textContent)).toEqual([
    ADA.name,
    ADA.name,
  ]);
  expect(container.textContent).toContain("after");
});

it.each(["after", "before"])(
  "reveals only once a stream ending %s hydration has filled it",
  async (when) => {
    const [head, shell, ...rest] = await serve("twofold");
    parse(head! + shell!, container);
    if (when === "before") parse(rest.join(""), container);
    start("twofold");
    await settle();
    if (when === "after") {
      expect(reveal().getAttribute("aria-busy")).toBe("true");
      expect(container.querySelector("button")).toBeNull();
      parse(rest.join(""), container);
      await settle();
    }
    expectNoMismatch();
    expect(reveal().hasAttribute("aria-busy")).toBe(false);
    expect(container.querySelector("button")!.textContent).toBe(
      "Ada Lovelace, Ada Lovelace",
    );
    expect(container.querySelector("[skullet-loading]")).toBeNull();
    expect(log).toEqual(when === "after" ? ["revealed"] : []);
  },
);

it.each(["after", "before"])(
  "hydrates children with a fetch of their own, a stream ending %s it",
  async (when) => {
    const [head, shell, ...rest] = await serve("nested");
    parse(head! + shell!, container);
    if (when === "before") parse(rest.join(""), container);
    start("nested");
    await settle();
    if (when === "after") {
      expect(reveal().getAttribute("aria-busy")).toBe("true");
      parse(rest.join(""), container);
    }
    await expect.poll(() => reveal().hasAttribute("aria-busy")).toBe(false);
    await settle();
    expectNoMismatch();
    expect(container.querySelector("button")!.textContent).toBe(
      "Ada Lovelace, Ada Lovelace",
    );
    expect(container.querySelector("[skullet-loading]")).toBeNull();
    expect(log).toEqual(when === "after" ? ["revealed"] : []);
  },
);

it("hydrates a provider and its styles", async () => {
  parse((await serve("provided")).join(""), container);
  start("provided");
  await settle();
  expectNoMismatch();
  expect(container.querySelectorAll("style")).toHaveLength(1);
  expect(container.querySelector("style")!.nonce).toBe("abc123");
  expect(container.querySelector("style")!.textContent).toContain(
    "--skullet-radius",
  );
  expect(bonesIn(container)).toHaveLength(2);
});

it("fetches on the client what a page rendered whole couldn't wait for", async () => {
  parse((await serve("string:awaited")).join(""), container);
  start("awaited");
  await vi.waitFor(() => expect(log).toContain("revealed"), 3000);
  await settle();
  expectNoMismatch();
  expect(container.querySelector("button")?.textContent).toBe("Ada Lovelace");
  expect(container.querySelector("[skullet-loading]")).toBeNull();
  expect(log).toEqual(["fetched", "revealed"]);
});

it("draws a refetch over hydrated content, then shows the same content", async () => {
  parse((await serve("awaited")).join(""), container);
  start("awaited");
  await settle();
  const button = container.querySelector("button")!;

  act.reload();
  flush();
  expect(reveal().getAttribute("aria-busy")).toBe("true");
  expect(container.querySelector("[skullet-ghost]")?.textContent).toBe(
    "Ada Lovelace",
  );
  await vi.waitFor(() => expect(log).toContain("revealed"), 3000);
  await settle();
  expectNoMismatch();
  expect(container.querySelector("button")).toBe(button);
  expect(container.querySelector("[skullet-loading]")).toBeNull();
});

it("goes from no data to some and back after hydrating", async () => {
  parse((await serve("changing")).join(""), container);
  expect(container.querySelector("button")).toBeNull();
  start("changing");
  await settle();
  expect(reveal().getAttribute("aria-busy")).toBe("true");

  act.setUser(ADA);
  flush();
  await settle();
  expect(container.querySelector("button")?.textContent).toBe("Ada Lovelace");
  expect(reveal().hasAttribute("aria-busy")).toBe(false);

  act.setUser(null);
  flush();
  await settle();
  expect(reveal().getAttribute("aria-busy")).toBe("true");
  expect(bonesIn(container)).toHaveLength(1);
  expectNoMismatch();
});
