import { createSignal, flush } from "solid-js";
import { render } from "@solidjs/testing-library";
import { describe, expect, test, vi } from "vitest";

import { Squircle, StaticSquircle } from "./index";

describe("Squircle", () => {
  // The test of upstream.
  test("renders a div with data-squircle and a path() clip-path", () => {
    const { container } = render(() => (
      <Squircle cornerRadius={16} defaultHeight={100} defaultWidth={100}>
        <span>content</span>
      </Squircle>
    ));

    const el = container.firstElementChild as HTMLElement;
    expect(el.tagName).toBe("DIV");
    expect(el.getAttribute("data-squircle")).toBe("16");
    expect(el.style.clipPath.startsWith("path(")).toBe(true);
    expect(el.textContent).toBe("content");
  });

  test("follows the radius and the size of the element", async () => {
    const [radius, setRadius] = createSignal(16);
    const [size, setSize] = createSignal("120px");

    const { container } = render(() => (
      <div style={{ width: size() }}>
        <Squircle cornerRadius={radius()}>
          <div style={{ height: "80px" }} />
        </Squircle>
      </div>
    ));

    const el = container.querySelector<HTMLElement>("[data-squircle]")!;
    await vi.waitFor(() => expect(el.style.clipPath).toContain("120"));
    const before = el.style.clipPath;
    setRadius(32);
    flush();
    expect(el.dataset.squircle).toBe("32");
    expect(el.style.clipPath).not.toBe(before);
    setSize("200px");
    await vi.waitFor(() => expect(el.style.clipPath).toContain("200"));
  });

  test("gives its shape to the child and keeps what the child has", () => {
    const pressed = vi.fn();
    const inner = vi.fn();

    const { container } = render(() => (
      <StaticSquircle
        asChild
        class="shape"
        cornerRadius={12}
        cornerSmoothing={0.6}
        height={40}
        onPointerDown={pressed}
        width={120}
      >
        <button onClick={inner} type="button">
          Simpan
        </button>
      </StaticSquircle>
    ));

    const el = container.firstElementChild as HTMLElement;
    expect(el.tagName).toBe("BUTTON");
    expect(el.className).toBe("shape");
    expect(el.textContent).toBe("Simpan");
    expect(el.style.clipPath.startsWith("path(")).toBe(true);
    el.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    el.click();
    expect(pressed).toHaveBeenCalledOnce();
    expect(inner).toHaveBeenCalledOnce();
  });

  test("follows new children", () => {
    const [count, setCount] = createSignal(1);
    const { container } = render(() => (
      <Squircle cornerRadius={6}>{count()}</Squircle>
    ));
    setCount(12);
    flush();
    expect(container.textContent).toBe("12");
  });
});
