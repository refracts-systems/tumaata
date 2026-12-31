import {
  affects,
  createComponent,
  createMemo,
  createSignal,
  Errored,
  flush,
  refresh,
  type Accessor,
} from "solid-js";
import { insert, render } from "@solidjs/web";
import { afterEach, describe, expect, it, vi } from "vitest";
import { bonesIn, settle as settled } from "@skullet/test-cases";
import { FADE_DURATION, forgetShapes } from "../../lib";
import { Skeleton, SkulletProvider } from "..";

type User = { name: string; bio: string };

const ADA: User = {
  name: "Ada Lovelace",
  bio: "Wrote the first algorithm meant to be carried out by a machine.",
};
const GRACE: User = {
  name: "Grace Hopper",
  bio: "Wrote the first compiler and popularised the term debugging.",
};

const settle = () => settled(FADE_DURATION + 50);

const card = (user: Accessor<User>) => {
  const div = document.createElement("div");
  div.style.cssText = "padding: 16px; border: 1px solid #ccc";
  const name = div.appendChild(document.createElement("h3"));
  name.style.margin = "0";
  insert(name, () => user().name);
  const bio = div.appendChild(document.createElement("p"));
  bio.style.margin = "4px 0 0";
  insert(bio, () => user().bio);
  return div;
};

// A fetch the test answers by hand
function source() {
  let answer: (user: User) => void = () => {};
  let fail: (error: Error) => void = () => {};
  const fetches = vi.fn((_id: string) => {
    return new Promise<User>((resolve, reject) => {
      answer = resolve;
      fail = reject;
    });
  });
  return {
    fetches,
    answer: (user: User) => answer(user),
    fail: (error: Error) => fail(error),
  };
}

let dispose: (() => void) | null = null;

function mount(code: () => unknown) {
  const container = document.body.appendChild(document.createElement("div"));
  container.style.width = "320px";
  dispose = render(code as never, container);
  return container;
}

const reveal = (container: HTMLElement) =>
  container.querySelector<HTMLElement>("[skullet-reveal]")!;
const panes = (container: HTMLElement) =>
  reveal(container).querySelectorAll(":scope > [skullet-pane]");

afterEach(() => {
  dispose?.();
  dispose = null;
  vi.restoreAllMocks();
  forgetShapes();
  document.body.replaceChildren();
});

describe("Solid Skeleton", () => {
  it("draws the sample until the first answer, without holding the page", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const api = source();
    const container = mount(() => {
      const user = createMemo(() => api.fetches("ada"));
      const heading = document.createElement("h1");
      heading.textContent = "Profile";
      return [
        heading,
        createComponent(Skeleton<User>, {
          id: "profile",
          get data() {
            return user();
          },
          sample: ADA,
          children: card,
        }),
      ];
    });
    await settle();

    expect(container.querySelector("h1")?.textContent).toBe("Profile");
    expect(reveal(container).getAttribute("aria-busy")).toBe("true");
    expect(bonesIn(container).length).toBeGreaterThan(1);
    const before = reveal(container).offsetHeight;

    api.answer(ADA);
    await settle();
    expect(reveal(container).hasAttribute("aria-busy")).toBe(false);
    expect(reveal(container).offsetHeight).toBe(before);
    expect(panes(container)).toHaveLength(1);
    expect(bonesIn(container)).toHaveLength(0);
    expect(container.textContent).toContain("Ada Lovelace");
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("jumped"));
    // Reading the data must never re-ask for it
    await settle();
    expect(api.fetches).toHaveBeenCalledTimes(1);
  });

  it("draws a refetch from what was on screen, then shows the new answer", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const api = source();
    let reload!: () => void;
    const container = mount(() => {
      const user = createMemo(() => api.fetches("ada"));
      reload = () => {
        affects(user);
        refresh(user);
      };
      return createComponent(Skeleton<User>, {
        get data() {
          return user();
        },
        sample: ADA,
        children: card,
      });
    });
    api.answer(ADA);
    await settle();
    const list = panes(container)[0]?.firstElementChild;

    reload();
    flush();
    await settle();
    expect(reveal(container).getAttribute("aria-busy")).toBe("true");
    expect(bonesIn(container).length).toBeGreaterThan(1);
    expect(container.querySelector("[skullet-ghost]")?.textContent).toContain(
      "Ada Lovelace",
    );

    api.answer(GRACE);
    await settle();
    expect(reveal(container).hasAttribute("aria-busy")).toBe(false);
    expect(container.textContent).toContain("Grace Hopper");
    expect(panes(container)).toHaveLength(1);
    // The same live content, moved back in rather than rendered again
    expect(panes(container)[0]?.firstElementChild).toBe(list);
  });

  it("draws a skeleton while a new query loads", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const api = source();
    const [id, setId] = createSignal("ada");
    const container = mount(() => {
      const user = createMemo(() => api.fetches(id()));
      return createComponent(Skeleton<User>, {
        get data() {
          return user();
        },
        sample: ADA,
        children: card,
      });
    });
    api.answer(ADA);
    await settle();

    setId("grace");
    flush();
    await settle();
    expect(api.fetches).toHaveBeenLastCalledWith("grace");
    expect(reveal(container).getAttribute("aria-busy")).toBe("true");

    api.answer(GRACE);
    await settle();
    expect(reveal(container).hasAttribute("aria-busy")).toBe(false);
    expect(container.textContent).toContain("Grace Hopper");
  });

  it("shows data that's already there at once", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const container = mount(() =>
      createComponent(Skeleton<User>, { data: ADA, children: card }),
    );
    flush();
    expect(reveal(container).hasAttribute("aria-busy")).toBe(false);
    await settle();
    expect(panes(container)).toHaveLength(1);
    expect(container.querySelector("[skullet-loading]")).toBeNull();
    expect(container.textContent).toContain("Ada Lovelace");
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("jumped"));
  });

  it("shows the skeleton with loading, even over data", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const [loading, setLoading] = createSignal(false);
    const container = mount(() =>
      createComponent(Skeleton<User>, {
        data: ADA,
        get loading() {
          return loading();
        },
        children: card,
      }),
    );
    await settle();
    expect(bonesIn(container)).toHaveLength(0);

    setLoading(true);
    flush();
    await settle();
    expect(bonesIn(container).length).toBeGreaterThan(1);

    setLoading(false);
    flush();
    await settle();
    expect(bonesIn(container)).toHaveLength(0);
    expect(container.textContent).toContain("Ada Lovelace");
  });

  it("draws a skeleton that starts with loading from its data", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const [loading, setLoading] = createSignal(true);
    const container = mount(() =>
      createComponent(Skeleton<User>, {
        data: ADA,
        get loading() {
          return loading();
        },
        children: card,
      }),
    );
    await settle();
    expect(container.querySelector("[skullet-ghost]")?.textContent).toContain(
      "Ada Lovelace",
    );
    expect(bonesIn(container).length).toBeGreaterThan(1);

    setLoading(false);
    flush();
    await settle();
    expect(reveal(container).hasAttribute("aria-busy")).toBe(false);
    expect(container.textContent).toContain("Ada Lovelace");
  });

  it("leaves a failure to Errored, and comes back on a retry", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    const api = source();
    let retry!: () => void;
    const container = mount(() => {
      const user = createMemo(() => api.fetches("ada"));
      return createComponent(Errored, {
        fallback: (_: unknown, reset: () => void) => {
          retry = reset;
          const p = document.createElement("p");
          p.textContent = "Could not load";
          return p;
        },
        get children() {
          return createComponent(Skeleton<User>, {
            get data() {
              return user();
            },
            sample: ADA,
            children: card,
          });
        },
      });
    });
    api.fail(new Error("offline"));
    await settle();
    expect(container.textContent).toContain("Could not load");

    retry();
    flush();
    await settle();
    api.answer(GRACE);
    await settle();
    expect(container.textContent).toContain("Grace Hopper");
    expect(reveal(container).hasAttribute("aria-busy")).toBe(false);
    expect(bonesIn(container)).toHaveLength(0);
  });

  it("calls onReveal once content has come in over the skeleton", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const api = source();
    const onReveal = vi.fn();
    mount(() => {
      const user = createMemo(() => api.fetches("ada"));
      return createComponent(Skeleton<User>, {
        get data() {
          return user();
        },
        sample: ADA,
        onReveal,
        children: card,
      });
    });
    api.answer(ADA);
    await settle();
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it("stores nothing under a provider with remember off", async () => {
    const container = mount(() =>
      createComponent(SkulletProvider, {
        remember: false,
        theme: { radius: "2px" },
        get children() {
          return createComponent(Skeleton<User>, {
            id: "profile",
            data: ADA,
            children: card,
          });
        },
      }),
    );
    await settle();
    expect(container.textContent).toContain("Ada Lovelace");
    expect(container.querySelector("style")?.textContent).toContain(
      "--skullet-radius",
    );
    expect(localStorage.getItem("skullet:shapes")).toBeNull();
  });

  it("gives its children nothing to read until there's data, and keeps the last when it goes back to null", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const [user, setUser] = createSignal<User | null>(null);
    const seen: unknown[] = [];
    const children = vi.fn((data: Accessor<User>) => {
      const p = document.createElement("p");
      insert(p, () => {
        seen.push(data());
        return data().name;
      });
      return p;
    });
    const container = mount(() =>
      createComponent(Skeleton<User>, {
        get data() {
          return user();
        },
        children,
      }),
    );
    await settle();
    expect(seen).toEqual([]);
    expect(reveal(container).getAttribute("aria-busy")).toBe("true");

    setUser(ADA);
    flush();
    await settle();
    expect(container.textContent).toContain("Ada Lovelace");
    expect(reveal(container).hasAttribute("aria-busy")).toBe(false);

    setUser(null);
    flush();
    await settle();
    expect(reveal(container).getAttribute("aria-busy")).toBe("true");
    expect(container.querySelector("[skullet-ghost]")?.textContent).toContain(
      "Ada Lovelace",
    );

    setUser(GRACE);
    flush();
    await settle();
    expect(container.textContent).toContain("Grace Hopper");
    expect(children).toHaveBeenCalledTimes(1);
    expect(seen).not.toContain(null);
  });

  it("starts what its children fetch without waiting for its data", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const api = source();
    const bios = source();
    const container = mount(() => {
      const user = createMemo(() => api.fetches("ada"));
      return createComponent(Skeleton<User>, {
        get data() {
          return user();
        },
        children: (data) => {
          const bio = createMemo(() => bios.fetches("bio"));
          return card(() => ({ name: data().name, bio: bio().bio }));
        },
      });
    });
    await settle();
    expect(bios.fetches).toHaveBeenCalledTimes(1);

    bios.answer(ADA);
    await settle();
    expect(reveal(container).getAttribute("aria-busy")).toBe("true");

    api.answer(ADA);
    await settle();
    expect(reveal(container).hasAttribute("aria-busy")).toBe(false);
    expect(container.textContent).toContain(ADA.bio);
    expect(bios.fetches).toHaveBeenCalledTimes(1);
  });

  it("never holds the rest of the page for missing data", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const [open, setOpen] = createSignal(false);
    const [user, setUser] = createSignal<User | null>(null);
    const container = mount(() => {
      const outside = document.createElement("output");
      insert(outside, () => String(open()));
      return [
        outside,
        createComponent(Skeleton<User>, {
          get data() {
            return user();
          },
          // Reads its data only once open
          children: (data) =>
            card(() => (open() ? data() : { name: "Closed", bio: "" })),
        }),
      ];
    });
    await settle();
    expect(reveal(container).getAttribute("aria-busy")).toBe("true");

    setOpen(true);
    flush();
    await settle();
    expect(container.querySelector("output")?.textContent).toBe("true");
    expect(reveal(container).getAttribute("aria-busy")).toBe("true");

    setUser(ADA);
    flush();
    await settle();
    expect(reveal(container).hasAttribute("aria-busy")).toBe(false);
    expect(container.textContent).toContain("Ada Lovelace");
  });

  it("keeps the skeleton until everything its children read is ready", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const api = source();
    const container = mount(() => {
      const bio = createMemo(() => api.fetches("bio"));
      return createComponent(Skeleton<User>, {
        data: ADA,
        sample: ADA,
        children: (user) => card(() => ({ name: user().name, bio: bio().bio })),
      });
    });
    await settle();
    expect(reveal(container).getAttribute("aria-busy")).toBe("true");
    expect(bonesIn(container).length).toBeGreaterThan(1);

    api.answer(ADA);
    await settle();
    expect(reveal(container).hasAttribute("aria-busy")).toBe(false);
    expect(container.textContent).toContain(ADA.bio);
    expect(panes(container)).toHaveLength(1);
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("jumped"));
  });

  it("keeps a picked radio through a refetch", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const api = source();
    let reload!: () => void;
    const container = mount(() => {
      const user = createMemo(() => api.fetches("ada"));
      reload = () => {
        affects(user);
        refresh(user);
      };
      return createComponent(Skeleton<User>, {
        get data() {
          return user();
        },
        sample: ADA,
        children: (data) => {
          const div = card(data);
          div.insertAdjacentHTML(
            "beforeend",
            '<input type="radio" name="plan" value="free" checked><input type="radio" name="plan" value="pro">',
          );
          return div;
        },
      });
    });
    api.answer(ADA);
    await settle();
    const pro =
      panes(container)[0]!.querySelector<HTMLInputElement>("[value=pro]")!;
    pro.click();

    reload();
    flush();
    expect(pro.checked).toBe(true);
    await settle();
    expect(pro.checked).toBe(true);

    api.answer(GRACE);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(pro.checked).toBe(true);
    await settle();
    expect(pro.isConnected).toBe(true);
    expect(pro.checked).toBe(true);
  });
});
