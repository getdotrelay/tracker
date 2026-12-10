/**
 * Server-side Relay client.
 *
 * Use this from webhooks, checkout handlers, and cron jobs to report events
 * that never pass through a browser. It is a thin typed wrapper over the
 * ingestion endpoint — no buffering, no background timers. Each call is one
 * `fetch`, which is the right shape for serverless runtimes.
 *
 * This module is intentionally separate from `./index` (the browser SDK) so a
 * bundler never pulls DOM code into a server build, and so the `<script>`
 * bundle stays untouched.
 */

/** Event names Relay maps to a standard event on Meta CAPI / TikTok Events API. */
export type RelayKnownEventName =
  | "purchase"
  | "checkout_success"
  | "order_paid"
  | "add_to_cart"
  | "initiate_checkout"
  | "checkout"
  | "lead"
  | "signup"
  | "form_submit"
  | "submit_form"
  | "whatsapp_click"
  | "wa_click"
  | "contact";

/**
 * Known names complete in the editor; any custom name is still accepted.
 * `string & {}` is what keeps the literals offerable without rejecting a
 * user-defined event.
 */
export type RelayEventName = RelayKnownEventName | (string & {});

/** ISO 4217 code. Common values complete; any three-letter code is accepted. */
export type RelayCurrency = "IDR" | "USD" | "SGD" | "MYR" | (string & {});

export interface RelayEventMetadata {
  /** Conversion amount, e.g. `149000`. */
  value?: number;
  /** Currency for `value`. Defaults to `IDR` server-side when `value` is set. */
  currency?: RelayCurrency;
  /** Hashed before it reaches an ad platform; never stored in plain text. */
  email?: string;
  /** Hashed before it reaches an ad platform; never stored in plain text. */
  phone?: string;
  [key: string]: unknown;
}

/**
 * Details about the browser the event belongs to. Optional, but supplying them
 * raises match quality on relayed ad conversions.
 *
 * Do not forward your own server's IP here — that would attribute the
 * conversion to your infrastructure instead of the buyer.
 */
export interface RelayEventContext {
  ip?: string;
  userAgent?: string;
}

export interface RelayEventOptions {
  /** Page path, e.g. `/checkout/success`. Defaults to `/`. */
  url?: string;
  /** Page hostname, e.g. `acme.com`. */
  hostname?: string;
  /** Page title. */
  title?: string;
  /** Referrer URL. */
  referrer?: string;
  /** Screen size, `WIDTHxHEIGHT`. */
  screen?: string;
  /** Visitor language, e.g. `id-ID`. */
  language?: string;
  /**
   * Shared identifier for deduplication. Pass your order id so a retried
   * request or a browser pixel can be matched against the server event.
   */
  eventId?: string;
  metadata?: RelayEventMetadata;
  context?: RelayEventContext;
}

export interface RelayClientConfig {
  /** Website ID from the Relay dashboard. */
  websiteId: string;
  /** Relay origin or full ingestion endpoint. Defaults to `https://api.dotrelay.app`. */
  host?: string;
  /** Custom fetch implementation. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

export interface RelayEventResult {
  /** `true` when the endpoint accepted the write. */
  ok: boolean;
  /** The event id sent (or generated), for ad-platform deduplication. */
  eventId: string;
  /** The HTTP status the endpoint returned. */
  status: number;
}

/** Thrown when the endpoint rejects a request outright (4xx other than 429, or 5xx). */
export class RelayError extends Error {
  readonly status: number;
  readonly body: unknown;

  constructor(message: string, status: number, body: unknown) {
    super(message);
    this.name = "RelayError";
    this.status = status;
    this.body = body;
  }
}

export interface RelayClient {
  event(name: RelayEventName, options?: RelayEventOptions): Promise<RelayEventResult>;
  pageview(options?: RelayEventOptions): Promise<RelayEventResult>;
}

const DEFAULT_HOST = "https://api.dotrelay.app";

function resolveEndpoint(host: string): string {
  const trimmed = host.trim().replace(/\/+$/, "");
  if (!trimmed) return `${DEFAULT_HOST}/api/send`;
  return trimmed.includes("/api/") ? trimmed : `${trimmed}/api/send`;
}

function generateEventId(): string {
  const cryptoRef = globalThis.crypto;
  if (cryptoRef && typeof cryptoRef.randomUUID === "function") {
    return cryptoRef.randomUUID().replace(/-/g, "").slice(0, 24);
  }
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

/**
 * Creates a server-side client. Safe to call at module scope in a long-lived
 * process; it holds no connections.
 */
export function createClient(config: RelayClientConfig): RelayClient {
  if (!config || typeof config.websiteId !== "string" || !config.websiteId.trim()) {
    throw new Error("createClient requires a websiteId");
  }

  const endpoint = resolveEndpoint(config.host ?? DEFAULT_HOST);
  const websiteId = config.websiteId.trim();
  const fetchImpl = config.fetch ?? globalThis.fetch;

  if (typeof fetchImpl !== "function") {
    throw new Error("No fetch implementation available. Pass `fetch` in the client config.");
  }

  async function send(
    name: RelayEventName | null,
    options: RelayEventOptions = {},
  ): Promise<RelayEventResult> {
    const eventId = options.eventId ?? generateEventId();

    const body: Record<string, unknown> = {
      websiteId,
      url: options.url ?? "/",
      eventId,
    };
    if (name) body.event = name;
    if (options.hostname) body.hostname = options.hostname;
    if (options.title) body.title = options.title;
    if (options.referrer) body.referrer = options.referrer;
    if (options.screen) body.screen = options.screen;
    if (options.language) body.language = options.language;
    if (options.context?.ip) body.ip = options.context.ip;
    if (options.context?.userAgent) body.userAgent = options.context.userAgent;
    if (options.metadata) body.metadata = options.metadata;

    const response = await fetchImpl(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    // 2xx is the only success shape: the endpoint replies 204 when it accepts a
    // write, and may drop it silently when a quota is exhausted.
    if (response.status >= 200 && response.status < 300) {
      return { ok: true, eventId, status: response.status };
    }

    if (response.status === 429) {
      throw new RelayError(
        "Relay ingestion rate limit reached. Retry after a short delay.",
        response.status,
        null,
      );
    }

    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = await response.text().catch(() => null);
    }

    throw new RelayError(
      `Relay rejected the event with status ${response.status}.`,
      response.status,
      parsed,
    );
  }

  return {
    event(name, options) {
      if (!name) return Promise.reject(new Error("event() requires a non-empty name"));
      return send(name, options);
    },
    pageview(options) {
      return send(null, options);
    },
  };
}
