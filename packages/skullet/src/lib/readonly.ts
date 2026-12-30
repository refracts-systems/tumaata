import { isMarked, isStandIn } from "./standin";

/*
 * What the page gives the components it draws without data, for them to read and no more: a write, or a call
 * given what it could keep, does nothing but tell `refuse`. Wrapped around an empty object, as a proxy has to
 * give a frozen one's fields as they are.
 */

const WRITES =
  /^(?:set|update|add|put|insert|append|push|unshift|pop|shift|splice|sort|reverse|fill|copyWithin|delete|remove|clear|reset|toggle|dispatch|emit)(?![a-z])/;

type Call = (...args: unknown[]) => unknown;

const isObject = (value: unknown): value is object =>
  (typeof value === "object" && value !== null) || typeof value === "function";

export function makeReader(refuse: () => void) {
  const wrapped = new WeakMap<object, object>();
  const sources = new WeakMap<object, object>();
  const refused = () => {
    refuse();
    return true;
  };

  /** Whether a call could keep something made up from `value`, as a callback may return it. */
  const isUnsafe = (value: unknown, depth = 0): boolean => {
    if (typeof value === "string") return isMarked(value);
    if (!isObject(value)) return Number.isNaN(value);
    if (sources.has(value)) return false;
    if (isStandIn(value) || typeof value === "function" || depth > 3) {
      return true;
    }
    const proto = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto && proto !== Object.prototype) {
      return true;
    }
    return Object.values(value).some((each) => isUnsafe(each, depth + 1));
  };

  const call = (source: Call, self: unknown, args: unknown[], name = "") => {
    const [listener] = args;
    // How a Svelte store is read
    if (name === "subscribe" && typeof listener === "function") {
      const hear = (value: unknown) => listener(read(value));
      return read(source.call(self, hear));
    }
    if (WRITES.test(name) || args.some((arg) => isUnsafe(arg))) {
      refuse();
      return undefined;
    }
    const given = args.map((arg) => (isObject(arg) && sources.get(arg)) || arg);
    return read(source.apply(self, given));
  };

  const read = <T>(source: T, name?: string): T => {
    if (!isObject(source) || isStandIn(source) || sources.has(source)) {
      return source;
    }
    const known = wrapped.get(source);
    if (known) return known as T;

    const empty =
      typeof source === "function" ? () => {} : Array.isArray(source) ? [] : {};
    const reader = new Proxy(empty, {
      get(_, key) {
        const value: unknown = Reflect.get(source, key);
        // Run on the reader, so what a callback is given is one too, and a write is refused
        if (
          Array.isArray(source) &&
          value === Array.prototype[key as keyof unknown[]]
        ) {
          return value;
        }
        return read(value, String(key));
      },
      apply: (_, self, args) =>
        call(
          source as Call,
          (isObject(self) && sources.get(self)) || self,
          args,
          name,
        ),
      has: (_, key) => Reflect.has(source, key),
      ownKeys: () => Reflect.ownKeys(source),
      getPrototypeOf: () => Reflect.getPrototypeOf(source),
      getOwnPropertyDescriptor(_, key) {
        const found = Reflect.getOwnPropertyDescriptor(source, key);
        if (!found) return undefined;
        const own = Reflect.getOwnPropertyDescriptor(empty, key);
        return {
          value: read(Reflect.get(source, key), String(key)),
          enumerable: found.enumerable,
          configurable: own?.configurable ?? true,
          writable: true,
        };
      },
      set: refused,
      defineProperty: refused,
      deleteProperty: refused,
      setPrototypeOf: refused,
      construct() {
        refuse();
        return {};
      },
    });
    wrapped.set(source, reader);
    sources.set(reader, source);
    return reader as T;
  };
  return read;
}
