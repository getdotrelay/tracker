import { describe, expect, test } from "bun:test";
import { TRACKER_SCRIPT } from "../src/assets";

interface BeaconCall {
  url: string;
  body: string;
  payload: Record<string, unknown>;
}

interface FetchCall {
  url: string;
  init: RequestInit;
  payload: Record<string, unknown>;
}

interface MockElement {
  attributes: Array<{ name: string; value: string }>;
  getAttribute(name: string): string | null;
  closest(selector: string): MockElement | null;
  parent?: MockElement | null;
}

function makeElement(
  attrs: Record<string, string>,
  parent: MockElement | null = null,
): MockElement {
  const entries = Object.entries(attrs).map(([name, value]) => ({
    name,
    value,
  }));
  const el: MockElement = {
    attributes: entries,
    parent,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(attrs, name)
        ? (attrs[name] ?? null)
        : null;
    },
    closest(selector: string) {
      if (selector === "[data-relay-event]") {
        if (el.getAttribute("data-relay-event") !== null) return el;
        return el.parent ? el.parent.closest(selector) : null;
      }
      if (selector === "a[href]") {
        if (el.getAttribute("href") !== null) return el;
        return el.parent ? el.parent.closest(selector) : null;
      }
      return null;
    },
  };
  return el;
}

interface EnvOptions {
  scriptAttrs?: Record<string, string>;
  scriptSrc?: string;
  omitCurrentScript?: boolean;
  href?: string;
  title?: string;
  referrer?: string;
  visibilityState?: string;
  screenWidth?: number;
  screenHeight?: number;
  language?: string;
  navDoNotTrack?: string | number | null;
  winDoNotTrack?: string | number | null;
  msDoNotTrack?: string | number | null;
  globalPrivacyControl?: boolean | string;
  sendBeaconImpl?: ((url: string, body: string) => boolean) | null;
}

function runTrackerInMockDOM(opts: EnvOptions = {}) {
  const beacons: BeaconCall[] = [];
  const fetches: FetchCall[] = [];
  const docListeners = new Map<string, Set<(event: unknown) => void>>();
  const winListeners = new Map<string, Set<(event: unknown) => void>>();

  const addListener = (
    map: Map<string, Set<(event: unknown) => void>>,
    type: string,
    fn: (event: unknown) => void,
  ) => {
    let set = map.get(type);
    if (!set) {
      set = new Set();
      map.set(type, set);
    }
    set.add(fn);
  };

  const removeListener = (
    map: Map<string, Set<(event: unknown) => void>>,
    type: string,
    fn: (event: unknown) => void,
  ) => {
    map.get(type)?.delete(fn);
  };

  const dispatch = (
    map: Map<string, Set<(event: unknown) => void>>,
    type: string,
    event: unknown = {},
  ) => {
    for (const fn of [...(map.get(type) ?? [])]) {
      fn(event);
    }
  };

  let currentUrl = new URL(opts.href ?? "https://app.example.com/docs?tab=api");

  const location = {
    get href() {
      return currentUrl.href;
    },
    get origin() {
      return currentUrl.origin;
    },
    get hostname() {
      return currentUrl.hostname;
    },
    get pathname() {
      return currentUrl.pathname;
    },
    get search() {
      return currentUrl.search;
    },
    get hash() {
      return currentUrl.hash;
    },
  };

  const updateUrl = (url?: string | URL | null) => {
    if (url !== undefined && url !== null) {
      currentUrl = new URL(String(url), currentUrl.href);
    }
  };

  const history = {
    pushState(_data: unknown, _unused: string, url?: string | URL | null) {
      updateUrl(url);
    },
    replaceState(_data: unknown, _unused: string, url?: string | URL | null) {
      updateUrl(url);
    },
  };

  const scriptSrc = opts.scriptSrc ?? "https://analytics.relay.dev/script.js";
  const scriptAttrs: Record<string, string> = {
    src: scriptSrc,
    ...(opts.scriptAttrs ?? { "data-website-id": "site_123" }),
  };

  const scriptEl = {
    src: scriptSrc,
    getAttribute(name: string) {
      return Object.prototype.hasOwnProperty.call(scriptAttrs, name)
        ? (scriptAttrs[name] ?? null)
        : null;
    },
  };

  const document = {
    currentScript: opts.omitCurrentScript ? null : scriptEl,
    title: opts.title ?? "Relay Docs",
    referrer: opts.referrer ?? "https://google.com/search?q=relay",
    visibilityState: opts.visibilityState ?? "visible",
    querySelector(selector: string) {
      if (selector === "script[data-website-id]" && !opts.omitCurrentScript) {
        return scriptEl;
      }
      return null;
    },
    addEventListener(type: string, fn: (event: unknown) => void) {
      addListener(docListeners, type, fn);
    },
    removeEventListener(type: string, fn: (event: unknown) => void) {
      removeListener(docListeners, type, fn);
    },
  };

  const defaultSendBeacon = (url: string, body: string) => {
    beacons.push({ url, body, payload: JSON.parse(body) });
    return true;
  };

  const navigator: Record<string, unknown> = {
    language: opts.language ?? "en-US",
    doNotTrack: opts.navDoNotTrack ?? null,
    msDoNotTrack: opts.msDoNotTrack ?? null,
    globalPrivacyControl: opts.globalPrivacyControl,
  };

  if (opts.sendBeaconImpl !== null) {
    navigator.sendBeacon = opts.sendBeaconImpl ?? defaultSendBeacon;
  }

  const screen = {
    width: opts.screenWidth ?? 1440,
    height: opts.screenHeight ?? 900,
  };

  const fetchMock = (url: string, init: RequestInit) => {
    const body = String(init.body ?? "");
    fetches.push({ url, init, payload: JSON.parse(body) });
    return Promise.resolve({ ok: true, status: 204 });
  };

  const windowObj: Record<string, unknown> = {
    doNotTrack: opts.winDoNotTrack ?? null,
    addEventListener(type: string, fn: (event: unknown) => void) {
      addListener(winListeners, type, fn);
    },
    removeEventListener(type: string, fn: (event: unknown) => void) {
      removeListener(winListeners, type, fn);
    },
  };

  const runner = new Function(
    "window",
    "document",
    "navigator",
    "location",
    "history",
    "screen",
    "fetch",
    TRACKER_SCRIPT,
  );

  runner(windowObj, document, navigator, location, history, screen, fetchMock);

  return {
    window: windowObj as {
      relay?: {
        track(
          nameOrObj?: string | { url?: string; title?: string; referrer?: string },
          data?: Record<string, unknown>,
        ): string | undefined;
      };
    },
    document,
    history,
    location,
    beacons,
    fetches,
    setUrl(url: string) {
      updateUrl(url);
    },
    dispatchDoc(type: string, event: unknown = {}) {
      dispatch(docListeners, type, event);
    },
    dispatchWin(type: string, event: unknown = {}) {
      dispatch(winListeners, type, event);
    },
  };
}

describe("@getdotrelay/tracker runtime behavior", () => {
  test("sends compact pageview payload via sendBeacon to derived script origin", () => {
    const longTitle = "A".repeat(240);
    const env = runTrackerInMockDOM({ title: longTitle });

    expect(env.beacons).toHaveLength(1);
    expect(env.fetches).toHaveLength(0);
    expect(env.beacons[0]?.url).toBe("https://analytics.relay.dev/api/send");
    expect(env.beacons[0]?.payload).toMatchObject({
      w: "site_123",
      t: 1,
      u: "/docs?tab=api",
      h: "app.example.com",
      r: "https://google.com/search?q=relay",
      ti: "A".repeat(200),
      s: "1440x900",
      l: "en-US",
    });
    expect(typeof env.beacons[0]?.payload.ei).toBe("string");
    expect((env.beacons[0]?.payload.ei as string).length).toBeGreaterThan(6);
  });

  test("supports data-host-url as origin or explicit endpoint path", () => {
    const originOnly = runTrackerInMockDOM({
      scriptAttrs: {
        "data-website-id": "site_host",
        "data-host-url": "https://collector.mybrand.io",
      },
    });
    expect(originOnly.beacons[0]?.url).toBe("https://collector.mybrand.io/api/send");

    const fullPath = runTrackerInMockDOM({
      scriptAttrs: {
        "data-website-id": "site_host",
        "data-host-url": "https://collector.mybrand.io/custom/ingest",
      },
    });
    expect(fullPath.beacons[0]?.url).toBe("https://collector.mybrand.io/custom/ingest");
  });

  test("aborts silently when data-website-id is missing", () => {
    const env = runTrackerInMockDOM({ scriptAttrs: {} });
    expect(env.beacons).toHaveLength(0);
    expect(env.fetches).toHaveLength(0);
    expect(env.window.relay).toBeUndefined();
  });

  test("respects data-domains allowlist (case-insensitive, trimmed)", () => {
    const blocked = runTrackerInMockDOM({
      href: "https://staging.example.com/home",
      scriptAttrs: {
        "data-website-id": "site_123",
        "data-domains": "example.com, app.example.com",
      },
    });
    expect(blocked.beacons).toHaveLength(0);
    // Calling track on a blocked domain should be a safe no-op
    blocked.window.relay?.track("signup");
    expect(blocked.beacons).toHaveLength(0);

    const allowed = runTrackerInMockDOM({
      href: "https://APP.EXAMPLE.COM/home",
      scriptAttrs: {
        "data-website-id": "site_123",
        "data-domains": "example.com, app.example.com",
      },
    });
    expect(allowed.beacons).toHaveLength(1);
  });

  test("respects data-do-not-track across navigator/window/ms/GPC signals", () => {
    const cases: EnvOptions[] = [
      { navDoNotTrack: "1" },
      { navDoNotTrack: "yes" },
      { winDoNotTrack: "1" },
      { msDoNotTrack: "1" },
      { globalPrivacyControl: true },
    ];

    for (const signal of cases) {
      const blocked = runTrackerInMockDOM({
        ...signal,
        scriptAttrs: {
          "data-website-id": "site_123",
          "data-do-not-track": "true",
        },
      });
      expect(blocked.beacons).toHaveLength(0);
    }

    // Without data-do-not-track="true", DNT signal does not suppress tracking
    const ignored = runTrackerInMockDOM({
      navDoNotTrack: "1",
      scriptAttrs: { "data-website-id": "site_123" },
    });
    expect(ignored.beacons).toHaveLength(1);
  });

  test("falls back to keepalive text/plain fetch when sendBeacon is unavailable or returns false", () => {
    const noBeacon = runTrackerInMockDOM({ sendBeaconImpl: null });
    expect(noBeacon.beacons).toHaveLength(0);
    expect(noBeacon.fetches).toHaveLength(1);
    expect(noBeacon.fetches[0]?.url).toBe("https://analytics.relay.dev/api/send");
    expect(noBeacon.fetches[0]?.init).toMatchObject({
      method: "POST",
      keepalive: true,
      mode: "cors",
      credentials: "omit",
      headers: { "Content-Type": "text/plain" },
    });
    expect(noBeacon.fetches[0]?.payload.t).toBe(1);

    const failedBeacon = runTrackerInMockDOM({
      sendBeaconImpl: () => false,
    });
    expect(failedBeacon.fetches).toHaveLength(1);
    expect(failedBeacon.fetches[0]?.payload.w).toBe("site_123");
  });

  test("defers initial pageview while document.visibilityState is prerender", () => {
    const env = runTrackerInMockDOM({ visibilityState: "prerender" });
    expect(env.beacons).toHaveLength(0);

    env.document.visibilityState = "visible";
    env.dispatchDoc("visibilitychange");
    expect(env.beacons).toHaveLength(1);
    expect(env.beacons[0]?.payload.u).toBe("/docs?tab=api");

    // Subsequent visibilitychange does not double-fire
    env.dispatchDoc("visibilitychange");
    expect(env.beacons).toHaveLength(1);
  });

  test("tracks SPA pushState, replaceState, popstate, dedupes lastUrl, and clears referrer", () => {
    const env = runTrackerInMockDOM({
      href: "https://app.example.com/",
      referrer: "https://news.ycombinator.com/",
    });

    expect(env.beacons).toHaveLength(1);
    expect(env.beacons[0]?.payload.u).toBe("/");
    expect(env.beacons[0]?.payload.r).toBe("https://news.ycombinator.com/");

    // pushState to new route -> sends pageview with cleared referrer
    env.history.pushState({}, "", "/pricing");
    expect(env.beacons).toHaveLength(2);
    expect(env.beacons[1]?.payload.u).toBe("/pricing");
    expect(env.beacons[1]?.payload.r).toBe("");

    // Hash-only or identical pathname+search -> deduplicated
    env.history.replaceState({}, "", "/pricing#faq");
    expect(env.beacons).toHaveLength(2);

    // replaceState with query change -> tracked
    env.history.replaceState({}, "", "/pricing?billing=annual");
    expect(env.beacons).toHaveLength(3);
    expect(env.beacons[2]?.payload.u).toBe("/pricing?billing=annual");
    expect(env.beacons[2]?.payload.r).toBe("");

    // popstate back to /
    env.setUrl("https://app.example.com/");
    env.dispatchWin("popstate");
    expect(env.beacons).toHaveLength(4);
    expect(env.beacons[3]?.payload.u).toBe("/");
    expect(env.beacons[3]?.payload.r).toBe("");
  });

  test("supports data-auto-track='false' with manual window.relay.track API", () => {
    const env = runTrackerInMockDOM({
      scriptAttrs: {
        "data-website-id": "site_manual",
        "data-auto-track": "false",
      },
    });

    expect(env.beacons).toHaveLength(0);
    env.history.pushState({}, "", "/ignored-spa");
    expect(env.beacons).toHaveLength(0);

    // Manual pageview
    env.window.relay?.track();
    expect(env.beacons).toHaveLength(1);
    expect(env.beacons[0]?.payload).toMatchObject({
      w: "site_manual",
      t: 1,
      u: "/ignored-spa",
    });

    // Custom event with properties
    env.window.relay?.track("signup", { plan: "pro", seats: 5 });
    expect(env.beacons).toHaveLength(2);
    expect(env.beacons[1]?.payload).toMatchObject({
      t: 2,
      n: "signup",
      d: { plan: "pro", seats: 5 },
    });

    // Custom pageview override
    env.window.relay?.track({ url: "/virtual/checkout", title: "Checkout" });
    expect(env.beacons).toHaveLength(3);
    expect(env.beacons[2]?.payload).toMatchObject({
      t: 1,
      u: "/virtual/checkout",
      ti: "Checkout",
    });
    expect(env.beacons[2]?.payload.n).toBeUndefined();
  });

  test("tracks declarative click events via [data-relay-event] and data-relay-event-*", () => {
    const env = runTrackerInMockDOM({
      scriptAttrs: {
        "data-website-id": "site_clicks",
        "data-auto-track": "false",
      },
    });

    const button = makeElement({
      "data-relay-event": "cta_click",
      "data-relay-event-plan": "pro",
      "data-relay-event-slot": "hero",
      class: "btn-primary",
    });
    const innerSpan = makeElement({}, button);

    env.dispatchDoc("click", { target: innerSpan });
    expect(env.beacons).toHaveLength(1);
    expect(env.beacons[0]?.payload).toMatchObject({
      w: "site_clicks",
      t: 2,
      n: "cta_click",
      d: { plan: "pro", slot: "hero" },
    });

    // Element with event name only -> omits `d`
    const plainBtn = makeElement({ "data-relay-event": "logout" });
    env.dispatchDoc("click", { target: plainBtn });
    expect(env.beacons).toHaveLength(2);
    expect(env.beacons[1]?.payload.n).toBe("logout");
    expect(env.beacons[1]?.payload.d).toBeUndefined();

    // Unannotated element -> ignored
    const plainDiv = makeElement({ id: "wrapper" });
    env.dispatchDoc("click", { target: plainDiv });
    expect(env.beacons).toHaveLength(2);
  });

  test("auto-tracks WhatsApp links and returns event_id for ad deduplication", () => {
    const env = runTrackerInMockDOM({
      scriptAttrs: {
        "data-website-id": "site_wa",
        "data-auto-track": "false",
      },
    });

    const waLink = makeElement({ href: "https://wa.me/628123456789?text=Halo" });
    const iconChild = makeElement({}, waLink);
    env.dispatchDoc("click", { target: iconChild });

    expect(env.beacons).toHaveLength(1);
    expect(env.beacons[0]?.payload).toMatchObject({
      w: "site_wa",
      t: 2,
      n: "whatsapp_click",
      d: { href: "https://wa.me/628123456789?text=Halo" },
    });

    // Non-WhatsApp link is not auto-tracked
    const regularLink = makeElement({ href: "https://example.com/pricing" });
    env.dispatchDoc("click", { target: regularLink });
    expect(env.beacons).toHaveLength(1);

    // track() returns event_id and honors caller-supplied event_id
    const generatedId = env.window.relay?.track("purchase", { value: 149000, currency: "IDR" });
    expect(typeof generatedId).toBe("string");
    expect(env.beacons[1]?.payload.ei).toBe(generatedId);

    const customId = env.window.relay?.track("lead", { event_id: "dedup_evt_42" });
    expect(customId).toBe("dedup_evt_42");
    expect(env.beacons[2]?.payload.ei).toBe("dedup_evt_42");

    // Opting out of auto WhatsApp tracking works
    const optOutEnv = runTrackerInMockDOM({
      scriptAttrs: {
        "data-website-id": "site_wa_off",
        "data-auto-track": "false",
        "data-auto-whatsapp": "false",
      },
    });
    optOutEnv.dispatchDoc("click", {
      target: makeElement({ href: "https://api.whatsapp.com/send?phone=62812" }),
    });
    expect(optOutEnv.beacons).toHaveLength(0);
  });
});
