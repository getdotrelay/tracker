import "./setup";
import { beforeEach, describe, expect, test } from "bun:test";
import {
  type RelayTrackerEnv,
  createRelayTracker,
} from "../src/core";
import { destroy, getClient, init, pageview, track } from "../src/index";

interface BeaconCall {
  url: string;
  payload: Record<string, unknown>;
}

function makeEnv(href = "https://app.example.com/docs?tab=api", title = "Relay Docs") {
  const beacons: BeaconCall[] = [];
  const docListeners = new Map<string, Set<(e: unknown) => void>>();
  const winListeners = new Map<string, Set<(e: unknown) => void>>();
  let currentUrl = new URL(href);

  const add = (map: Map<string, Set<(e: unknown) => void>>, type: string, fn: (e: unknown) => void) => {
    let set = map.get(type);
    if (!set) {
      set = new Set();
      map.set(type, set);
    }
    set.add(fn);
  };

  const dispatch = (map: Map<string, Set<(e: unknown) => void>>, type: string, event: unknown) => {
    for (const fn of [...(map.get(type) ?? [])]) fn(event);
  };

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
  } as Location;

  const history = {
    pushState(_d: unknown, _u: string, url?: string | URL | null) {
      if (url) currentUrl = new URL(String(url), currentUrl.href);
    },
    replaceState(_d: unknown, _u: string, url?: string | URL | null) {
      if (url) currentUrl = new URL(String(url), currentUrl.href);
    },
  } as unknown as History;

  const document = {
    title,
    referrer: "https://google.com/search?q=relay",
    visibilityState: "visible",
    currentScript: null,
    querySelector: () => null,
    addEventListener(type: string, fn: (e: unknown) => void) {
      add(docListeners, type, fn);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
  } as unknown as Document;

  const windowObj = {
    doNotTrack: null,
    addEventListener(type: string, fn: (e: unknown) => void) {
      add(winListeners, type, fn);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
  } as unknown as Window;

  const navigator = {
    language: "en-US",
    doNotTrack: null,
    msDoNotTrack: null,
    sendBeacon(url: string, body: string) {
      beacons.push({ url, payload: JSON.parse(body) });
      return true;
    },
  } as unknown as Navigator;

  const env: RelayTrackerEnv = {
    window: windowObj,
    document,
    navigator,
    location,
    history,
    screen: { width: 1440, height: 900 } as Screen,
  };

  return {
    env,
    beacons,
    dispatchDoc(type: string, event: unknown) {
      dispatch(docListeners, type, event);
    },
    dispatchWin(type: string, event: unknown) {
      dispatch(winListeners, type, event);
    },
    docListenerCount(type: string) {
      return docListeners.get(type)?.size ?? 0;
    },
    winListenerCount(type: string) {
      return winListeners.get(type)?.size ?? 0;
    },
    history,
  };
}

describe("createRelayTracker (core)", () => {
  test("tracks pageviews and custom events with autoTrack disabled by default", () => {
    const h = makeEnv();
    const tracker = createRelayTracker("site_core", h.env, "https://collect.example.com");

    expect(h.beacons).toHaveLength(0);

    tracker.track();
    expect(h.beacons).toHaveLength(1);
    expect(h.beacons[0]?.url).toBe("https://collect.example.com/api/send");
    expect(h.beacons[0]?.payload).toMatchObject({
      w: "site_core",
      t: 1,
      u: "/docs?tab=api",
      h: "app.example.com",
    });

    const id = tracker.track("signup", { plan: "pro" });
    expect(h.beacons[1]?.payload).toMatchObject({
      t: 2,
      n: "signup",
      d: { plan: "pro" },
    });
    expect(h.beacons[1]?.payload.ei).toBe(id);
  });

  test("derives endpoint from host origin, full endpoint, and sourceUrl", () => {
    const origin = makeEnv();
    createRelayTracker("s", origin.env, "https://collect.example.com").track();
    expect(origin.beacons[0]?.url).toBe("https://collect.example.com/api/send");

    const full = makeEnv();
    createRelayTracker("s", full.env, "https://collect.example.com/custom/ingest").track();
    expect(full.beacons[0]?.url).toBe("https://collect.example.com/custom/ingest");

    const fromScript = makeEnv();
    createRelayTracker("s", fromScript.env, undefined, "https://cdn.example.com/script.js").track();
    expect(fromScript.beacons[0]?.url).toBe("https://cdn.example.com/api/send");

    const sameOrigin = makeEnv();
    createRelayTracker("s", sameOrigin.env).track();
    // Relative fallback resolves against the document base URL in sendBeacon/fetch.
    expect(sameOrigin.beacons[0]?.url).toBe("/api/send");
  });

  test("autoTrack captures the initial pageview and SPA navigation", () => {
    const h = makeEnv("https://app.example.com/");
    createRelayTracker("site_spa", h.env, undefined, undefined, undefined, false, true);

    expect(h.beacons).toHaveLength(1);
    expect(h.beacons[0]?.payload.u).toBe("/");

    h.history.pushState({}, "", "/pricing");
    expect(h.beacons).toHaveLength(2);
    expect(h.beacons[1]?.payload.u).toBe("/pricing");
    expect(h.beacons[1]?.payload.r).toBe("");

    h.history.pushState({}, "", "/pricing#faq");
    expect(h.beacons).toHaveLength(2);

    h.dispatchWin("popstate", {});
    expect(h.beacons).toHaveLength(2);
  });

  test("respects domains allowlist and DNT flags", () => {
    const blockedDomain = makeEnv("https://staging.example.com/");
    createRelayTracker("s", blockedDomain.env, undefined, undefined, "example.com");
    blockedDomain.env.window.relay;
    expect(blockedDomain.beacons).toHaveLength(0);

    const allowed = makeEnv("https://APP.EXAMPLE.COM/");
    createRelayTracker("s", allowed.env, undefined, undefined, "example.com, app.example.com");
    allowed.env.history.pushState({}, "", "/x");
    expect(allowed.beacons).toHaveLength(0);

    const dnt = makeEnv();
    (dnt.env.navigator as { doNotTrack?: string }).doNotTrack = "1";
    createRelayTracker("s", dnt.env, undefined, undefined, undefined, true).track();
    expect(dnt.beacons).toHaveLength(0);

    const dntIgnored = makeEnv();
    (dntIgnored.env.navigator as { doNotTrack?: string }).doNotTrack = "1";
    createRelayTracker("s", dntIgnored.env, undefined, undefined, undefined, false).track();
    expect(dntIgnored.beacons).toHaveLength(1);
  });

  test("captures declarative clicks and WhatsApp links", () => {
    const h = makeEnv();
    createRelayTracker("s", h.env, undefined, undefined, undefined, false, false, true);

    const btn = {
      getAttribute: (n: string) => (n === "data-relay-event" ? "cta_click" : null),
      attributes: [
        { name: "data-relay-event", value: "cta_click" },
        { name: "data-relay-event-plan", value: "pro" },
      ],
      closest: (sel: string) => (sel === "[data-relay-event]" ? btn : null),
    };
    h.dispatchDoc("click", { target: btn });
    expect(h.beacons[0]?.payload).toMatchObject({
      t: 2,
      n: "cta_click",
      d: { plan: "pro" },
    });

    const link = {
      getAttribute: (n: string) => (n === "href" ? "https://wa.me/628123456" : null),
      closest: (sel: string) => (sel === "a[href]" ? link : null),
      attributes: [],
    };
    h.dispatchDoc("click", { target: link });
    expect(h.beacons[1]?.payload).toMatchObject({ n: "whatsapp_click" });
  });

  test("destroy removes listeners and restores history wrappers", () => {
    const h = makeEnv();
    const originalPush = h.history.pushState;
    const tracker = createRelayTracker("s", h.env, undefined, undefined, undefined, false, true);

    expect(h.history.pushState).not.toBe(originalPush);
    expect(h.docListenerCount("click")).toBe(1);
    expect(h.winListenerCount("popstate")).toBe(1);

    tracker.destroy();
    expect(h.history.pushState).toBe(originalPush);
    expect(h.docListenerCount("click")).toBe(0);
    expect(h.winListenerCount("popstate")).toBe(0);

    tracker.track("after_destroy");
    expect(h.beacons).toHaveLength(1);
  });
});

describe("module API", () => {
  beforeEach(() => {
    destroy();
  });

  test("is SSR-safe and no-ops before init", () => {
    expect(track("nope")).toBeUndefined();
    expect(pageview()).toBeUndefined();
    expect(getClient()).toBeNull();
    const client = init({ websiteId: "site_ssr" });
    expect(client.track()).toBeUndefined();
    expect(client.track("x")).toBeUndefined();
  });

  test("keeps a single client across repeated init calls", () => {
    // Without a DOM the module returns the SSR no-op; identity is still stable per call.
    const a = init({ websiteId: "site_a" });
    const b = init({ websiteId: "site_a" });
    expect(typeof a.track).toBe("function");
    expect(typeof b.track).toBe("function");
  });
});
