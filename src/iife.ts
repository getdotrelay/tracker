// IIFE entry point: bootstraps from the embedding <script data-*> tag.
// Any failure is swallowed so analytics never breaks the host page.
import {
  type RelayTracker,
  createRelayTracker,
} from "./core";

interface RelayWindow extends Window {
  relay?: RelayTracker;
}

try {
  const w = window;
  const d = document;
  const el =
    (d.currentScript as HTMLScriptElement | null) ||
    d.querySelector<HTMLScriptElement>("script[data-website-id]");

  if (el) {
    const attr = (k: string) => el.getAttribute("data-" + k);
    const websiteId = attr("website-id");

    if (websiteId) {
      const client = createRelayTracker(
        websiteId,
        { window: w, document: d, navigator, location, history, screen },
        attr("host-url") ?? undefined,
        el.getAttribute("src") || el.src || undefined,
        attr("domains") ?? undefined,
        attr("do-not-track") === "true",
        attr("auto-track") !== "false",
        attr("auto-whatsapp") !== "false",
      );
      (w as RelayWindow).relay = client;
    }
  }
} catch {}
