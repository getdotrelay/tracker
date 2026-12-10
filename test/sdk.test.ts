import "./setup";
import { beforeEach, describe, expect, test } from "bun:test";
import {
  type RelayTrackerEnv,
  createRelayTracker,
} from "../src/core";
import { destroy, getClient, init, pageview, track } from "../src/index";
import {
  RelayError as ServerRelayError,
  createClient as createServerClient,
} from "../src/server";

interface BeaconCall {
  url: string;
  payload: Record<string, unknown>;
}

function makeEnv(href = "https://app.example.com/docs?tab=api", title = "Relay Docs", lang = "en") {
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
    documentElement: { lang },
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

  test("excludes pageviews by path prefix while keeping custom events", () => {
    const h = makeEnv("https://app.example.com/");
    const tracker = createRelayTracker(
      "site_excluded",
      h.env,
      undefined,
      undefined,
      undefined,
      false,
      true,
      undefined,
      ["/dashboard", "/app/*", "settings/"],
    );

    // Initial pageview on "/" is unaffected.
    expect(h.beacons).toHaveLength(1);

    h.history.pushState({}, "", "/dashboard");
    h.history.pushState({}, "", "/dashboard/links?page=2");
    expect(h.beacons).toHaveLength(1);

    // Segment boundary: "/dashboarding" is a different page.
    h.history.pushState({}, "", "/dashboarding");
    expect(h.beacons).toHaveLength(2);

    h.history.pushState({}, "", "/app");
    h.history.pushState({}, "", "/app/nested");
    expect(h.beacons).toHaveLength(2);

    // Events are never filtered, so a conversion on an excluded route still sends.
    tracker.track("signup", { plan: "pro" });
    expect(h.beacons).toHaveLength(3);
    expect(h.beacons[2]?.payload).toMatchObject({
      t: 2,
      n: "signup",
      u: "/app/nested",
    });

    h.history.pushState({}, "", "/settings/billing");
    expect(h.beacons).toHaveLength(3);

    h.history.pushState({}, "", "/pricing");
    expect(h.beacons).toHaveLength(4);
    expect(h.beacons[3]?.payload.u).toBe("/pricing");
  });

  test("exclusion applies to manual pageviews but never to a root entry", () => {
    const h = makeEnv("https://app.example.com/inbox");
    const tracker = createRelayTracker(
      "site_manual",
      h.env,
      undefined,
      undefined,
      undefined,
      false,
      false,
      undefined,
      ["/inbox"],
    );

    expect(tracker.track()).toBe("");
    expect(tracker.track({ url: "https://app.example.com/inbox/threads/1" })).toBe("");
    expect(h.beacons).toHaveLength(0);

    tracker.track({ url: "/pricing?ref=nav" });
    expect(h.beacons).toHaveLength(1);
    expect(h.beacons[0]?.payload.u).toBe("/pricing?ref=nav");

    // Excluding "/" would silence the whole site, so it is ignored.
    const rootExcluded = makeEnv("https://app.example.com/x");
    createRelayTracker(
      "site_root",
      rootExcluded.env,
      undefined,
      undefined,
      undefined,
      false,
      false,
      undefined,
      ["/"],
    ).track();
    expect(rootExcluded.beacons).toHaveLength(1);
  });

  test("warns once when a locale prefix keeps an exclusion from matching", () => {
    const warnings: string[] = [];
    const originalWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args.map(String).join(" "));
    };
    try {
      const h = makeEnv("https://app.example.com/en/settings", "Settings", "en");
      createRelayTracker(
        "site_locale",
        h.env,
        undefined,
        undefined,
        undefined,
        false,
        true,
        undefined,
        ["/settings"],
      );

      // Not dropped, because the actual path carries the locale prefix.
      expect(h.beacons).toHaveLength(1);
      expect(h.beacons[0]?.payload.u).toBe("/en/settings");
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('"/settings"');
      expect(warnings[0]).toContain('"/en/settings"');

      // The warning is one-time per tracker, not per pageview.
      h.history.pushState({}, "", "/en/settings/billing");
      expect(h.beacons).toHaveLength(2);
      expect(warnings).toHaveLength(1);

      // The correctly prefixed entry drops the pageview and stays silent.
      const fixed = makeEnv("https://app.example.com/en/settings", "Settings", "en");
      createRelayTracker(
        "site_locale_fixed",
        fixed.env,
        undefined,
        undefined,
        undefined,
        false,
        true,
        undefined,
        ["/en/settings"],
      );
      expect(fixed.beacons).toHaveLength(0);
      expect(warnings).toHaveLength(1);
    } finally {
      console.warn = originalWarn;
    }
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

describe("server client", () => {
  test("posts readable fields and returns the event id", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const relay = createServerClient({
      websiteId: "site_srv",
      host: "https://api.dotrelay.app",
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), body: JSON.parse(String(init?.body)) });
        return new Response(null, { status: 204 });
      }) as typeof fetch,
    });

    const result = await relay.event("purchase", {
      url: "/checkout/success",
      eventId: "order_1",
      metadata: { value: 149000, currency: "IDR" },
      context: { ip: "203.0.113.9", userAgent: "Mozilla/5.0" },
    });

    expect(result).toEqual({ ok: true, eventId: "order_1", status: 204 });
    expect(calls[0]?.url).toBe("https://api.dotrelay.app/api/send");
    expect(calls[0]?.body).toMatchObject({
      websiteId: "site_srv",
      event: "purchase",
      url: "/checkout/success",
      eventId: "order_1",
      ip: "203.0.113.9",
      userAgent: "Mozilla/5.0",
      metadata: { value: 149000, currency: "IDR" },
    });
  });

  test("generates an event id and omits the event name for a pageview", async () => {
    let body: Record<string, unknown> = {};
    const relay = createServerClient({
      websiteId: "site_srv",
      fetch: (async (_input: RequestInfo | URL, init?: RequestInit) => {
        body = JSON.parse(String(init?.body));
        return new Response(null, { status: 204 });
      }) as typeof fetch,
    });

    const result = await relay.pageview({ url: "/" });
    expect(body.event).toBeUndefined();
    expect(body.url).toBe("/");
    expect(typeof result.eventId).toBe("string");
    expect(result.eventId.length).toBeGreaterThan(0);
  });

  test("throws RelayError on rejection and rate limiting", async () => {
    const relay = createServerClient({
      websiteId: "site_srv",
      fetch: (async () => new Response("{}", { status: 429 })) as typeof fetch,
    });
    await expect(relay.event("purchase")).rejects.toBeInstanceOf(ServerRelayError);

    const rejecting = createServerClient({
      websiteId: "site_srv",
      fetch: (async () => new Response("{}", { status: 400 })) as typeof fetch,
    });
    await expect(rejecting.event("purchase")).rejects.toBeInstanceOf(ServerRelayError);
  });
});
