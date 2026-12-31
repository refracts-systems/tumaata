import {
  affects,
  createComponent,
  createMemo,
  createSignal,
  refresh,
  type Accessor,
  type Element as SolidElement,
} from "solid-js";
import {
  generateHydrationScript,
  isServer,
  renderToStream,
  renderToString,
} from "@solidjs/web";
import { Skeleton, SkulletProvider } from "..";
import { element } from "./tag";

/* What the hydration tests render in Node, through the `serve` command, then hydrate in the browser. */

export type User = { name: string };
export const ADA: User = { name: "Ada Lovelace" };
export const SAMPLE: User = { name: "Sample Person" };

/** What happened on the client. */
export const log: string[] = [];

/** What a test does to a page once it's hydrated. */
export const act = {
  setUser: (_user: User | null) => {},
  reload: () => {},
};

const card = (user: Accessor<User>) =>
  element("button", { onClick: () => log.push(`clicked ${user().name}`) }, () =>
    element("b", {}, () => user().name),
  );

const fetched = () =>
  createMemo(async () => {
    await new Promise((resolve) => setTimeout(resolve, 100));
    // Only here: hydrating calls it to see what it reads, then drops it for the server's answer
    if (!isServer) log.push("fetched");
    return ADA;
  });

const after = () => element("i", {}, () => "after");

const page = (children: () => unknown) => element("main", {}, children);

export const pages: Record<string, () => SolidElement> = {
  ready: () =>
    page(() => [
      createComponent(Skeleton<User>, { data: ADA, children: card }),
      after(),
    ]),
  missing: () =>
    page(() => [
      createComponent(Skeleton<User>, {
        data: null,
        sample: SAMPLE,
        label: "Loading profile",
        children: card,
      }),
      after(),
    ]),
  forced: () =>
    page(() =>
      createComponent(Skeleton<User>, {
        loading: true,
        data: ADA,
        children: card,
      }),
    ),
  awaited: () => {
    const user = fetched();
    act.reload = () => {
      affects(user);
      refresh(user);
    };
    return page(() => [
      createComponent(Skeleton<User>, {
        get data() {
          return user();
        },
        sample: SAMPLE,
        onReveal: () => log.push("revealed"),
        children: card,
      }),
      after(),
    ]);
  },
  // Its children wait on more than its data
  twofold: () => {
    const user = fetched();
    return page(() =>
      createComponent(Skeleton<User>, {
        data: ADA,
        onReveal: () => log.push("revealed"),
        children: (data) =>
          card(() => ({ name: `${data().name}, ${user().name}` })),
      }),
    );
  },
  // Its children fetch something of their own, which the sample's skeleton waits for too
  nested: () => {
    const user = fetched();
    return page(() => [
      createComponent(Skeleton<User>, {
        get data() {
          return user();
        },
        sample: SAMPLE,
        onReveal: () => log.push("revealed"),
        children: (data) => {
          const more = fetched();
          return card(() => ({ name: `${data().name}, ${more().name}` }));
        },
      }),
      after(),
    ]);
  },
  changing: () => {
    const [user, setUser] = createSignal<User | null>(null);
    act.setUser = setUser;
    return page(() =>
      createComponent(Skeleton<User>, {
        get data() {
          return user();
        },
        children: card,
      }),
    );
  },
  provided: () =>
    createComponent(SkulletProvider, {
      nonce: "abc123",
      theme: { radius: "2px" },
      get children() {
        return page(() =>
          [1, 2].map(() =>
            createComponent(Skeleton<User>, {
              data: null,
              sample: SAMPLE,
              children: card,
            }),
          ),
        );
      },
    }),
  // Two skeletons under a provider, each waiting on its own data
  streamed: () =>
    createComponent(SkulletProvider, {
      get children() {
        return page(() => [
          ...[fetched(), fetched()].map((user) =>
            createComponent(Skeleton<User>, {
              get data() {
                return user();
              },
              sample: SAMPLE,
              onReveal: () => log.push("revealed"),
              children: card,
            }),
          ),
          after(),
        ]);
      },
    }),
};

/** The script a page needs in its head to hydrate, then the page: as it's streamed, or whole for `string:<name>`. */
export const serve = (name: string) =>
  new Promise<string[]>((resolve) => {
    const chunks = [generateHydrationScript()];
    if (name.startsWith("string:")) {
      chunks.push(renderToString(pages[name.slice(7)]!));
      return resolve(chunks);
    }
    renderToStream(pages[name]!).pipe({
      write: (chunk: string) => void chunks.push(chunk),
      end: () => resolve(chunks),
    });
  });
