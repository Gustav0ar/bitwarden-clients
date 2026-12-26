import * as zxcvbnModule from "zxcvbn";

type LazyZxcvbn = { load?: () => Promise<unknown> };

/**
 * Loads the deferred `zxcvbn` dictionary chunk before routes that evaluate password strength mount.
 * Resolves immediately when `zxcvbn` is bundled directly (e.g. Jest or non-standalone builds).
 */
export function ensureZxcvbnLoaded(): Promise<unknown> {
  const candidate = zxcvbnModule as unknown as LazyZxcvbn & { default?: LazyZxcvbn };
  const loader = candidate.load ?? candidate.default?.load;
  return loader ? loader() : Promise.resolve();
}
