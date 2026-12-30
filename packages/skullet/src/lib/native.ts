/** Not a node itself, so it can't be passed as one. */
type Native<T> = Readonly<Omit<T, "ELEMENT_NODE">>;

/** `node` to read and call by its built-in names: a form's own answer with any field of that name instead. */
export function native<T extends Node>(node: T): Native<T> {
  // By its tag, as it can come from another window, and a field can be named `localName`
  if ((node as { [Symbol.toStringTag]?: string })[Symbol.toStringTag] !== FORM)
    return node;
  return new Proxy(Object.getPrototypeOf(node) as T, {
    get(prototype, name) {
      const value: unknown = Reflect.get(prototype, name, node);
      return typeof value === "function" ? value.bind(node) : value;
    },
  });
}

const FORM = "HTMLFormElement";
