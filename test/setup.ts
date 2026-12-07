// Mirrors the build-time `__RELAY_SDK__` define so `bun test` exercises the
// full SDK code path (including destroy()).
(globalThis as { __RELAY_SDK__?: boolean }).__RELAY_SDK__ = true;
