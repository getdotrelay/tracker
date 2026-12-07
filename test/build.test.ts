import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import {
  TRACKER_BYTES,
  TRACKER_ETAG,
  TRACKER_GZIP_BYTES,
  TRACKER_SCRIPT,
} from "../src/assets";

const MAX_GZIP_BYTES = 1536;
const DIST_JS_PATH = path.resolve(import.meta.dir, "..", "dist", "relay.min.js");

describe("@getdotrelay/tracker build artifacts & budget", () => {
  test("dist/relay.min.js exists and matches generated exports", () => {
    expect(existsSync(DIST_JS_PATH)).toBe(true);
    const diskCode = readFileSync(DIST_JS_PATH, "utf8");
    expect(diskCode).toBe(TRACKER_SCRIPT);
    expect(TRACKER_BYTES).toBe(Buffer.byteLength(TRACKER_SCRIPT, "utf8"));

    const actualGzip = Bun.gzipSync(Buffer.from(TRACKER_SCRIPT, "utf8")).byteLength;
    expect(TRACKER_GZIP_BYTES).toBe(actualGzip);
    expect(TRACKER_GZIP_BYTES).toBeLessThanOrEqual(MAX_GZIP_BYTES);
    expect(TRACKER_ETAG).toMatch(/^W\/"[0-9a-f]{16}"$/);
  });

  test("contains zero cookies or web storage usage", () => {
    expect(TRACKER_SCRIPT).not.toContain("cookie");
    expect(TRACKER_SCRIPT).not.toContain("localStorage");
    expect(TRACKER_SCRIPT).not.toContain("sessionStorage");
  });
});
