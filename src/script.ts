import {
  type RelayTracker,
  type RelayTrackerConfig,
  type RelayTrackerEnv,
  createRelayTracker,
} from "./core";

interface ExtendedNavigator extends Navigator {
  msDoNotTrack?: string | number | null;
  globalPrivacyControl?: boolean | string;
}

interface ExtendedWindow extends Window {
  doNotTrack?: string | number | null;
  relay?: RelayTracker;
  __relayInit?: boolean;
}

export type { RelayTracker, RelayTrackerConfig, RelayTrackerEnv };

export function browserEnv(): RelayTrackerEnv | null {
  if (typeof window === "undefined" || typeof document === "undefined") return null;
  if (typeof navigator === "undefined" || typeof location === "undefined") return null;
  return {
    window: window as ExtendedWindow,
    document,
    navigator: navigator as ExtendedNavigator,
    location,
    history,
    screen,
  };
}

/** Reads tracker configuration from the embedding `<script>` tag, if present. */
export function readScriptTagConfig(env: RelayTrackerEnv): RelayTrackerConfig | null {
  const d = env.document;
  const el =
    (d.currentScript as HTMLScriptElement | null) ||
    d.querySelector<HTMLScriptElement>("script[data-website-id]");
  if (!el) return null;

  const attr = (k: string) => el.getAttribute("data-" + k);
  const websiteId = attr("website-id");
  if (!websiteId) return null;

  return {
    websiteId,
    host: attr("host-url") ?? undefined,
    sourceUrl: el.getAttribute("src") || el.src || undefined,
    domains: attr("domains") ?? undefined,
    respectDNT: attr("do-not-track") === "true",
    autoTrack: attr("auto-track") !== "false",
    autoWhatsApp: attr("auto-whatsapp") !== "false",
  };
}

export function createFromConfig(config: RelayTrackerConfig, env: RelayTrackerEnv): RelayTracker {
  return createRelayTracker(
    config.websiteId,
    env,
    config.host,
    config.sourceUrl,
    config.domains,
    config.respectDNT,
    config.autoTrack,
    config.autoWhatsApp,
    config.excludePaths,
  );
}
