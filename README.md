# @getdotrelay/tracker

Privacy-first, cookie-less web analytics tracker for [DotRelay](https://dotrelay.app).
The same 1.5 KB (1,530 B) gzipped client, available as a script tag or an npm module.

- No cookies, no `localStorage`, no cross-site identifiers
- `navigator.sendBeacon` with a `text/plain` body (no CORS preflight)
- SPA navigation, declarative click tracking, and a tiny imperative API

## Install

```bash
npm install @getdotrelay/tracker
# or: bun add @getdotrelay/tracker
```

## SDK (bundlers, SSR frameworks)

```ts
import { init, track, pageview } from "@getdotrelay/tracker";

init({
  websiteId: "YOUR_WEBSITE_UUID",
  host: "https://analytics.example.com", // your Relay worker origin
});

track("signup_click", { plan: "pro" }); // returns the event_id (for ad dedupe)
pageview({ url: "/virtual-step", title: "Step 2" });
```

`init()` is safe to call during SSR (it returns a no-op client), is idempotent for
the same `websiteId`, and never runs DOM work at import time.

### Configuration

| Option | Type | Default | Description |
| :--- | :--- | :--- | :--- |
| `websiteId` | `string` | required | Website UUID from the Relay dashboard |
| `host` | `string` | `window.location.origin` | Worker origin or a full ingestion endpoint URL |
| `domains` | `string` | — | Comma-separated hostname allowlist (e.g. `"acme.com,www.acme.com"`) |
| `respectDNT` | `boolean` | `false` | Honor browser DNT and Global Privacy Control |
| `autoTrack` | `boolean` | `false` | Initial pageview + SPA `pushState`/`replaceState`/`popstate` |
| `autoWhatsApp` | `boolean` | `false` | Auto-track clicks on `wa.me` / WhatsApp links |
| `excludePaths` | `string[]` | — | Path prefixes whose pageviews are dropped (npm SDK only) |

> The script tag keeps its historical defaults (`autoTrack` and `autoWhatsApp` on).
> The module API defaults both to `false` so importing never touches the DOM.

### API

```ts
init(config): RelayTracker
track(name: string, data?: Record<string, unknown>): string | undefined
track({ url?, title?, referrer? }): string | undefined
pageview(options?): string | undefined
getClient(): RelayTracker | null
destroy(): void
```

Declarative click tracking works with the module too:

```html
<button data-relay-event="upgrade_cta" data-relay-event-plan="pro">Upgrade</button>
```

## Script tag

```html
<script
  defer
  src="https://analytics.example.com/script.js"
  data-website-id="YOUR_WEBSITE_UUID"
></script>
```

Or self-host the bundle from your own origin via the `./script.js` export
(`node_modules/@getdotrelay/tracker/dist/relay.min.js`).

### Script attributes

| Attribute | Required | Description |
| :--- | :--- | :--- |
| `data-website-id` | Yes | Website UUID |
| `data-host-url` | No | Custom origin or full endpoint (defaults to `${scriptOrigin}/api/send`) |
| `data-domains` | No | Hostname allowlist |
| `data-do-not-track` | No | `"true"` to honor DNT/GPC |
| `data-auto-track` | No | `"false"` to disable automatic pageviews |
| `data-auto-whatsapp` | No | `"false"` to disable WhatsApp click tracking |

## Important

Use **either** the script tag **or** the npm package on a given page — not both,
or pageviews will be double-counted.

## License

MIT
