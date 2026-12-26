// Set Zone.js flags in a separate module imported before `zone.js` so ES module import hoisting
// does not evaluate `zone.js` before these flags take effect.
// Angular templates bind via EventTarget.addEventListener (still patched); skipping DOM on*
// property descriptors avoids ~6.5ms of startup patching per popup open.
const zoneFlags = globalThis as Record<string, unknown>;
zoneFlags.__Zone_disable_on_property = true;
zoneFlags.__Zone_disable_geolocation = true;
zoneFlags.__Zone_disable_customElements = true;
