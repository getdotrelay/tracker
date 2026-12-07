import {
  type RelayTracker,
  type RelayTrackerConfig,
  type RelayTrackerEnv,
  type RelayTrackOptions,
} from "./core";
import { browserEnv, createFromConfig, readScriptTagConfig } from "./script";

export type {
  RelayTracker,
  RelayTrackerConfig,
  RelayTrackOptions,
  RelayTrackerEnv,
} from "./core";

const NOOP: RelayTracker = { track: () => undefined, destroy: () => {} };

let client: RelayTracker | null = null;
let activeWebsiteId: string | null = null;

interface RelayWindow extends Window {
  relay?: RelayTracker;
}

function adopt(config: RelayTrackerConfig, env: RelayTrackerEnv): RelayTracker {
  const tracker = createFromConfig(config, env);
  client = tracker;
  activeWebsiteId = config.websiteId;
  (env.window as RelayWindow).relay = tracker;
  return tracker;
}

/**
 * Initializes the Relay tracker. Safe to call in SSR (returns a no-op client)
 * and idempotent for the same `websiteId` (React StrictMode friendly).
 *
 * Call once per page, ideally in a client-only entry point.
 */
export function init(config: RelayTrackerConfig): RelayTracker {
  const env = browserEnv();
  if (!env) return NOOP;

  // A `<script data-website-id>` tag may have already booted the tracker.
  if (!client) {
    const scriptConfig = readScriptTagConfig(env);
    if (scriptConfig) return adopt(scriptConfig, env);
  }

  if (client) {
    if (activeWebsiteId && activeWebsiteId !== config.websiteId) {
      console.warn(
        "[relay] init() called with a different websiteId; keeping the existing tracker. Call destroy() first.",
      );
    }
    return client;
  }

  return adopt(config, env);
}

/** Track a custom event or pageview. No-op before `init()`. */
export function track(
  nameOrObj?: string | RelayTrackOptions,
  data?: Record<string, unknown>,
): string | undefined {
  return client?.track(nameOrObj, data);
}

/** Track a pageview. No-op before `init()`. */
export function pageview(options?: RelayTrackOptions): string | undefined {
  return client?.track(options);
}

/** Returns the active tracker, if initialized. */
export function getClient(): RelayTracker | null {
  return client;
}

/** Tears down the tracker and clears the module state. */
export function destroy(): void {
  client?.destroy();
  client = null;
  activeWebsiteId = null;
}
