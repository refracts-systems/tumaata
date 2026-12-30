export const SVG = "http://www.w3.org/2000/svg";

/** An `<svg>` to draw flat and filled, placed in px from the bone's corner. */
export type Shape = {
  svg: SVGSVGElement;
  x: number;
  y: number;
  width: number;
  height: number;
};

const GROUPS = new Set(["svg", "g", "a"]);
const SOLIDS = new Set(["circle", "ellipse", "polygon", "rect"]);
const SHAPES = new Set([...SOLIDS, "line", "path", "polyline"]);
const REFERENCES = "use, image, text, foreignObject";
const UNSURE = "svg, animate"; // another set of units, or a shape on the move: no details cut

export const GEOMETRY =
  "cx cy d height pathLength points preserveAspectRatio r rx ry transform viewBox width x x1 x2 y y1 y2";

const MAX_SHAPES = 60; // past this it's an illustration, whose outline is mostly its box
const INSIDE = 2 / 3; // of a shape's points within another for it to be a detail of it
const GRID = 8; // points across a fill, each way
const ALONG = 8; // points along a stroke, each slow to find on a curve
const MIN_DETAIL = 1; // px: a finer cut-out is noise

export const svgNode = <T extends keyof SVGElementTagNameMap>(
  tag: T,
  attributes: Record<string, string | number> = {},
): SVGElementTagNameMap[T] => {
  const node = document.createElementNS(SVG, tag);
  for (const [name, value] of Object.entries(attributes)) {
    node.setAttribute(name, String(value));
  }
  return node;
};

// Loading text is transparent, so `currentColor` is too: only "none" says there's no paint
const paints = (element: Element, name: "fill" | "stroke", value: string) =>
  value !== "none" && element.getAttribute(name) !== "transparent";

// An outlined icon fills in, unless it's only straight strokes: a chevron or a tick is its lines
const encloses = (element: Element) =>
  SOLIDS.has(element.localName) ||
  (element.localName === "path" &&
    /[zacsqt]/i.test(element.getAttribute("d") ?? ""));

// A gradient or a translucent paint over another is shading as often as detail
const FAINT = /^url|[,/] 0?\.\d+\)$/;

type Box = { left: number; top: number; right: number; bottom: number };

/** A shape as painted: a null fill or stroke paints nothing. */
type Part = {
  element: SVGGeometryElement;
  flat: SVGElement;
  fill: string | null;
  stroke: string | null;
  strokeWidth: number;
  faint: boolean;
};

const tone = (cut: boolean) => (cut ? "#000" : "#fff");

const geometryOf = (element: Element) => {
  const copy = document.createElementNS(SVG, element.localName);
  for (const name of GEOMETRY.split(" ")) {
    const value = element.getAttribute(name);
    if (value !== null) copy.setAttribute(name, value);
  }
  return copy as SVGElement;
};

function flatten(element: Element, parts: Part[]): SVGElement | null {
  const style = getComputedStyle(element);
  if (style.display === "none" || style.opacity === "0") return null;

  if (GROUPS.has(element.localName)) {
    const group = geometryOf(element);
    for (const child of element.children) {
      const flat = flatten(child, parts);
      if (flat) group.append(flat);
    }
    return group.firstChild ? group : null;
  }

  if (!SHAPES.has(element.localName)) return null;
  const filled = paints(element, "fill", style.fill);
  const stroked =
    paints(element, "stroke", style.stroke) && parseFloat(style.strokeWidth);
  if (!filled && !stroked) return null;

  const shape = geometryOf(element);
  shape.setAttribute("fill", filled || encloses(element) ? "#fff" : "none");
  shape.setAttribute("fill-rule", style.fillRule);
  if (stroked) {
    shape.setAttribute("stroke", "#fff");
    shape.setAttribute("stroke-width", style.strokeWidth);
    shape.setAttribute("stroke-linecap", style.strokeLinecap);
    shape.setAttribute("stroke-linejoin", style.strokeLinejoin);
    shape.setAttribute("vector-effect", style.vectorEffect);
  }
  parts.push({
    element: element as SVGGeometryElement,
    flat: shape,
    fill: filled ? style.fill : null,
    stroke: stroked ? style.stroke : null,
    strokeWidth: stroked || 0,
    faint:
      Number(style.opacity) < 1 ||
      Number(filled ? style.fillOpacity : style.strokeOpacity) < 1 ||
      FAINT.test(filled ? style.fill : style.stroke),
  });
  return shape;
}

const meet = (a: Box, b: Box) =>
  a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

const contains = (outer: Box, inner: Box) =>
  outer.left <= inner.left &&
  outer.top <= inner.top &&
  outer.right >= inner.right &&
  outer.bottom >= inner.bottom;

type Point = { x: number; y: number };

// By hand: a DOMPoint for each would cost more than testing it
const through = ({ a, b, c, d, e, f }: DOMMatrix, { x, y }: Point): Point => ({
  x: a * x + c * y + e,
  y: b * x + d * y + f,
});

// From the attributes: a CSS transform may be mid-animation, and the silhouette leaves it out
function matrixOf(shape: SVGGraphicsElement) {
  let matrix = new DOMMatrix();
  for (
    let element = shape;
    element.localName !== "svg";
    element = element.parentElement as Element as SVGGraphicsElement
  ) {
    for (const item of [...element.transform.baseVal].reverse()) {
      const { a, b, c, d, e, f } = item.matrix;
      matrix = new DOMMatrix([a, b, c, d, e, f]).multiply(matrix);
    }
  }
  return matrix;
}

/** `part` with its box in the svg's units. */
function place(part: Part) {
  const { element } = part;
  const matrix = matrixOf(element);
  const { x, y, width, height } = element.getBBox();
  const corners = [x, x + width].flatMap((x) =>
    [y, y + height].map((y) => through(matrix, { x, y })),
  );
  const xs = corners.map((corner) => corner.x);
  const ys = corners.map((corner) => corner.y);
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  const right = Math.max(...xs);
  const bottom = Math.max(...ys);
  return {
    ...part,
    matrix,
    box: { left, top, right, bottom },
    area: (right - left) * (bottom - top),
    thickness: Math.min(right - left, bottom - top),
    inverse: matrix.inverse(),
    scale: Math.sqrt(Math.abs(matrix.a * matrix.d - matrix.b * matrix.c)),
    cut: false,
  };
}

type Placed = ReturnType<typeof place>;

const covers = ({ box, element, inverse }: Placed, point: Point) =>
  point.x > box.left &&
  point.x < box.right &&
  point.y > box.top &&
  point.y < box.bottom &&
  element.isPointInFill(through(inverse, point));

/** Points across what `part` paints: its fill, or else its stroke. */
function pointsOf(part: Placed): Point[] {
  const { element, box, matrix } = part;
  if (part.fill === null) {
    const step = element.getTotalLength() / ALONG;
    return Array.from({ length: ALONG }, (_, i) =>
      through(matrix, element.getPointAtLength((i + 0.5) * step)),
    );
  }
  const at = (from: number, to: number, i: number) =>
    from + ((i + 0.5) / GRID) * (to - from);
  return Array.from({ length: GRID * GRID }, (_, i) => ({
    x: at(box.left, box.right, i % GRID),
    y: at(box.top, box.bottom, Math.floor(i / GRID)),
  })).filter((point) => covers(part, point));
}

/** Draws over `flat`, in black, what each shape paints inside another of a different paint. `scale` is px per unit. */
function cutDetails(flat: SVGElement, all: Part[], scale: number, id: string) {
  const parts = all.map(place);
  // See-through, so they hold what's drawn before them as well as after
  const outlines = parts
    .filter(({ fill, element }) => fill === null && encloses(element))
    .sort((a, b) => Math.round(b.area) - Math.round(a.area)); // rounded: a globe's lines are as big as its circle
  const clipped = new Map<Placed, string>();
  const placedCopy = ({ flat, matrix }: Placed) => {
    const copy = flat.cloneNode() as SVGElement;
    const { a, b, c, d, e, f } = matrix;
    copy.setAttribute("transform", `matrix(${[a, b, c, d, e, f].join(" ")})`);
    return copy;
  };

  const details = parts.flatMap((part, index) => {
    const rank = outlines.indexOf(part);
    const holders = [
      ...parts
        .slice(0, index)
        .filter(({ fill }) => fill !== null)
        .reverse(),
      ...(rank < 0 ? outlines : outlines.slice(0, rank)),
    ].filter(({ box }) => meet(box, part.box));
    if (!holders.length) return [];
    const points = pointsOf(part);
    const under = points.map((point) =>
      holders.find((holder) => covers(holder, point)),
    );
    const holder = holders.find(
      (one) =>
        under.filter((found) => found === one).length > points.length * INSIDE,
    );
    if (!holder) return [];

    const cuts = (paint: string | null, size: number) =>
      paint === null || part.faint || paint === holder.fill || size < MIN_DETAIL
        ? holder.cut
        : !holder.cut;
    const fill = cuts(part.fill, part.thickness * scale);
    const stroke = cuts(part.stroke, part.strokeWidth * part.scale * scale);
    if (part.fill !== null) part.cut = fill;
    if (fill === holder.cut && stroke === holder.cut) return [];

    const copy = placedCopy(part);
    copy.setAttribute("fill", part.fill === null ? "none" : tone(fill));
    if (part.stroke !== null) copy.setAttribute("stroke", tone(stroke));
    if (holder.cut) return [copy];

    // What pokes out of its holder, like a calendar's rings, still shows there
    let clip = clipped.get(holder);
    const nodes: SVGElement[] = [];
    if (!clip) {
      clipped.set(holder, (clip = `${id}-${clipped.size}`));
      const path = svgNode("clipPath", { id: clip });
      const shape = placedCopy(holder);
      shape.setAttribute("clip-rule", shape.getAttribute("fill-rule")!);
      path.append(shape);
      nodes.push(path);
    }
    const group = svgNode("g", { "clip-path": `url(#${clip})` });
    group.append(copy);
    return [...nodes, group];
  });

  // A fill under its own outline, drawn after it: a hairline closes the seam where their edges meet
  parts.forEach(({ fill, stroke, box, flat, scale: own }, index) => {
    if (fill === null || stroke !== null) return;
    const outlined = parts
      .slice(index + 1)
      .some(
        (other) =>
          other.fill !== null &&
          other.fill !== fill &&
          contains(other.box, box),
      );
    if (!outlined) return;
    flat.setAttribute("stroke", "#fff");
    flat.setAttribute("stroke-width", String(1 / (own * scale)));
  });
  flat.append(...details);
}

/** What `svg` paints, in white, with its inner details in black; null where its box says it better. `id` is its own in the layer. */
export function silhouetteOf({ svg, x, y, width, height }: Shape, id: string) {
  if (svg.querySelector(REFERENCES)) return null;
  if (svg.getElementsByTagName("*").length > MAX_SHAPES) return null;
  const parts: Part[] = [];
  const flat = flatten(svg, parts);
  if (!flat) return null;
  const { width: across, height: down } = svg.viewBox.baseVal ?? {};
  if (
    parts.length > 1 &&
    "isPointInFill" in parts[0]!.element &&
    !svg.querySelector(UNSURE)
  ) {
    const scale = across && down ? Math.min(width / across, height / down) : 1;
    cutDetails(flat, parts, scale, id);
  }
  for (const [name, value] of Object.entries({ x, y, width, height })) {
    flat.setAttribute(name, String(value));
  }

  // Its place already counts any shift, so only the turn and the flip are left
  const style = getComputedStyle(svg);
  const turned = svgNode("g");
  const { a, b, c, d } = new DOMMatrix(
    style.transform === "none" ? "" : style.transform,
  );
  turned.style.transform = `matrix(${a}, ${b}, ${c}, ${d}, 0, 0)`;
  turned.style.rotate = style.rotate;
  turned.style.scale = style.scale;
  turned.style.transformOrigin = `${x + width / 2}px ${y + height / 2}px`;
  turned.append(flat);
  return turned;
}
