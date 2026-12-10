export interface RelayTrackOptions {
  url?: string;
  title?: string;
  referrer?: string;
}

export interface RelayTrackerConfig {
  websiteId: string;
  /** Dashboard origin (derives `/api/send`) or a full ingestion endpoint. */
  host?: string;
  /** Script URL used to derive the ingestion origin when `host` is omitted. */
  sourceUrl?: string;
  /** Comma-separated hostname allowlist. */
  domains?: string;
  /** Honor browser DNT and Global Privacy Control signals. */
  respectDNT?: boolean;
  /** Track initial pageview and SPA (`pushState`/`replaceState`/`popstate`) navigation. */
  autoTrack?: boolean;
  /** Auto-track clicks on WhatsApp links (`wa.me`, `api.whatsapp.com`, `chat.whatsapp.com`). */
  autoWhatsApp?: boolean;
  /**
   * Path prefixes whose pageviews are dropped before they leave the browser.
   * `"/app"` matches `/app`, `/app/anything`, and `/app?x=1`, but not `/apple`.
   * Custom events are never filtered. npm SDK only — the IIFE bundle omits it.
   */
  excludePaths?: string[];
}

export interface RelayTracker {
  track(
    nameOrObj?: string | RelayTrackOptions,
    data?: Record<string, unknown>,
  ): string | undefined;
  destroy(): void;
}

interface ExtendedNavigator extends Navigator {
  msDoNotTrack?: string | number | null;
  globalPrivacyControl?: boolean | string;
}

interface ExtendedWindow extends Window {
  doNotTrack?: string | number | null;
}

export interface RelayTrackerEnv {
  window: ExtendedWindow;
  document: Document;
  navigator: ExtendedNavigator;
  location: Location;
  history: History;
  screen?: Screen;
}

interface BeaconPayload {
  w: string;
  t: 1 | 2;
  u: string;
  h: string;
  r: string;
  ti: string;
  s: string;
  l: string;
  ei: string;
  n?: string;
  d?: Record<string, unknown>;
}

const noop = () => {};
const NOOP: RelayTracker = { track: () => undefined, destroy: noop };
const WA_RE = /(?:^|\/\/)(?:wa\.me\/|(?:api|chat)\.whatsapp\.com\/)/i;

// Build-time flag: `false` for the IIFE script bundle, `true` for the npm SDK.
// Set via Bun.build `define`; tests/tsc run with the global undefined.
declare const __RELAY_SDK__: boolean;

/**
 * Positional signature keeps the minified IIFE small; the SDK entry maps its
 * object config onto these arguments.
 */
export function createRelayTracker(
  websiteId: string,
  env: RelayTrackerEnv,
  host?: string,
  sourceUrl?: string,
  domains?: string,
  respectDNT?: boolean,
  autoTrack?: boolean,
  autoWhatsApp?: boolean,
  excludePaths?: string[],
): RelayTracker {
  const { window: w, document: d, navigator: n, location: l, history: h, screen: sc } = env;

  const hostname = l.hostname.toLowerCase();
  const domainAllowed =
    !domains ||
    domains.split(",").some((item) => item.trim().toLowerCase() === hostname);

  const dntVal = n.doNotTrack || w.doNotTrack || n.msDoNotTrack;
  const gpcVal = n.globalPrivacyControl;
  const dntBlocked =
    respectDNT === true &&
    (dntVal === "1" ||
      dntVal === "yes" ||
      dntVal === 1 ||
      gpcVal === true ||
      gpcVal === "1");

  if (!websiteId || !domainAllowed || dntBlocked) return NOOP;

  let endpoint: string;
  if (host) {
    const parsed = new URL(host, l.href);
    endpoint = parsed.pathname === "/" ? parsed.origin + "/api/send" : host;
  } else if (sourceUrl) {
    endpoint = new URL(sourceUrl, l.href).origin + "/api/send";
  } else {
    endpoint = "/api/send";
  }

  const currentUrl = () => l.pathname + l.search;
  let ref = d.referrer || "";
  let lastUrl = "";
  let destroyed = false;

  const makeEventId = (data?: Record<string, unknown>) =>
    typeof data?.event_id === "string" && data.event_id
      ? data.event_id.slice(0, 64)
      : Date.now().toString(36) + Math.random().toString(36).slice(2, 8);

  const send = (
    type: 1 | 2,
    url?: string,
    title?: string,
    name?: string,
    data?: Record<string, unknown>,
    referrer?: string,
  ): string => {
    // Pageview path exclusion, npm SDK only. `__RELAY_SDK__` is `false` in the
    // IIFE build, so the minifier drops this whole statement and the script tag
    // keeps its 1.5 KB budget. Custom events (type 2) are never filtered.
    if (__RELAY_SDK__ && excludePaths && type === 1) {
      const path =
        (url ?? currentUrl()).replace(/^https?:\/\/[^/]+/, "").split(/[?#]/)[0] ?? "";
      const prefixOf = (raw: string) =>
        "/" + raw.trim().replace(/\/?\*$/, "").replace(/^\/+|\/+$/g, "");
      const matches = (value: string, raw: string) => {
        const prefix = prefixOf(raw);
        return prefix.length > 1 && (value === prefix || value.startsWith(prefix + "/"));
      };
      if (excludePaths.some((raw) => matches(path, raw))) return "";

      // Common misconfiguration: the page is locale-prefixed (`/en/settings`)
      // but the exclusion is not (`/settings`). Paths are compared in full, so
      // warn once instead of silently recording traffic meant to be dropped.
      // The flag lives on `send` so the IIFE bundle emits nothing for it.
      const warnState = send as typeof send & { localeWarned?: boolean };
      if (!warnState.localeWarned) {
        const lang = (d.documentElement?.lang || "").toLowerCase().split("-")[0];
        const segment = path.split("/")[1]?.toLowerCase() ?? "";
        if (lang && segment && segment.split("-")[0] === lang) {
          const unlocalized = path.slice(segment.length + 1) || "/";
          const entry = excludePaths.find((raw) => matches(unlocalized, raw));
          if (entry) {
            warnState.localeWarned = true;
            console.warn(
              `[relay] excludePaths entry "${entry}" did not drop "${path}" because matching includes the locale prefix. Add "${`/${segment}${prefixOf(entry)}`}" or track the app as a separate website.`,
            );
          }
        }
      }
    }
    const ei = makeEventId(data);
    try {
      const payload: BeaconPayload = {
        w: websiteId,
        t: type,
        u: url ?? currentUrl(),
        h: l.hostname,
        r: referrer ?? ref,
        ti: (title ?? d.title ?? "").slice(0, 200),
        s: sc ? sc.width + "x" + sc.height : "",
        l: n.language || "",
        ei,
      };

      if (type === 2 && name) {
        payload.n = name;
        if (data && typeof data === "object" && !Array.isArray(data)) {
          payload.d = data;
        }
      }

      const body = JSON.stringify(payload);
      let sent = false;
      try {
        if (n.sendBeacon) {
          sent = n.sendBeacon(endpoint, body);
        }
      } catch {
        sent = false;
      }

      if (!sent && typeof fetch === "function") {
        fetch(endpoint, {
          method: "POST",
          body,
          keepalive: true,
          mode: "cors",
          credentials: "omit",
          headers: { "Content-Type": "text/plain" },
        }).catch(() => {});
      }
    } catch {}
    return ei;
  };

  const trackPage = () => {
    lastUrl = currentUrl();
    send(1, lastUrl);
  };

  const onRoute = () => {
    const next = currentUrl();
    if (next !== lastUrl) {
      lastUrl = next;
      ref = "";
      send(1, next);
    }
  };

  const onClick = (e: Event) => {
    try {
      const target = e.target as Element | null;
      const node = target?.closest?.("[data-relay-event]");
      if (node) {
        const name = node.getAttribute("data-relay-event");
        if (!name) return;

        const eventData: Record<string, string> = {};
        let hasData = false;
        const attrs = node.attributes;
        for (let i = 0; i < attrs.length; i++) {
          const a = attrs[i];
          if (a && a.name.startsWith("data-relay-event-")) {
            eventData[a.name.slice(17)] = a.value;
            hasData = true;
          }
        }

        send(2, undefined, undefined, name, hasData ? eventData : undefined);
        return;
      }

      if (autoWhatsApp) {
        const link = target?.closest?.("a[href]") as HTMLAnchorElement | null;
        const href = link?.getAttribute("href") || "";
        if (href && WA_RE.test(href)) {
          const cleanHref = href.split(/[?#]/)[0] || href;
          send(2, undefined, undefined, "whatsapp_click", {
            href: cleanHref.slice(0, 120),
          });
        }
      }
    } catch {}
  };

  const originalPush = h.pushState;
  const originalReplace = h.replaceState;
  let wrappedPush: History["pushState"] | null = null;
  let wrappedReplace: History["replaceState"] | null = null;
  let onVisibility: (() => void) | null = null;
  let started = false;

  const wrapHistory = <T extends History["pushState"]>(fn: T): T =>
    function (this: History, ...args: Parameters<T>) {
      const result = fn.apply(this, args);
      onRoute();
      return result;
    } as T;

  const start = () => {
    started = true;
    wrappedPush = wrapHistory(h.pushState);
    h.pushState = wrappedPush;
    wrappedReplace = wrapHistory(h.replaceState);
    h.replaceState = wrappedReplace;
    w.addEventListener("popstate", onRoute);
    trackPage();
  };

  if (autoTrack) {
    if ((d.visibilityState as string) === "prerender") {
      onVisibility = () => {
        if ((d.visibilityState as string) !== "prerender") {
          if (onVisibility) d.removeEventListener("visibilitychange", onVisibility);
          if (!destroyed) start();
        }
      };
      d.addEventListener("visibilitychange", onVisibility);
    } else {
      start();
    }
  }

  d.addEventListener("click", onClick, true);

  const api: RelayTracker = {
    track(nameOrObj?: string | RelayTrackOptions, data?: Record<string, unknown>) {
      if (destroyed) return undefined;
      if (typeof nameOrObj === "string") {
        if (nameOrObj) return send(2, undefined, undefined, nameOrObj, data);
        return undefined;
      } else if (nameOrObj && typeof nameOrObj === "object") {
        return send(
          1,
          nameOrObj.url,
          nameOrObj.title,
          undefined,
          undefined,
          nameOrObj.referrer,
        );
      } else {
        return send(1);
      }
    },
    destroy: noop,
  };

  if (__RELAY_SDK__) {
    api.destroy = () => {
      if (destroyed) return;
      destroyed = true;
      d.removeEventListener("click", onClick, true);
      if (onVisibility) d.removeEventListener("visibilitychange", onVisibility);
      if (started) {
        w.removeEventListener("popstate", onRoute);
        if (wrappedPush && h.pushState === wrappedPush) {
          h.pushState = originalPush;
        }
        if (wrappedReplace && h.replaceState === wrappedReplace) {
          h.replaceState = originalReplace;
        }
      }
    };
  }

  return api;
}