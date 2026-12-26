// FIXME: Update this file to be type safe and remove this and next line
// @ts-strict-ignore
import { filter, mergeMap } from "rxjs";

import {
  AbstractStorageService,
  ObservableStorageService,
  StorageUpdateType,
} from "@bitwarden/common/platform/abstractions/storage.service";

import { fromChromeEvent } from "../../browser/from-chrome-event";

export const serializationIndicator = "__json__";

export type SerializedValue = { [serializationIndicator]: true; value: string };

/**
 * Serializes the given object and decorates it to indicate it is serialized.
 *
 * We have the problem that it is difficult to tell when a value has been serialized, by always
 * storing objects decorated with this method, we can easily tell when a value has been serialized and
 * deserialize it appropriately.
 * @param obj object to decorate and serialize
 * @returns a serialized version of the object, decorated to indicate that it is serialized
 */
export const objToStore = (obj: any) => {
  if (obj == null) {
    return null;
  }

  if (obj instanceof Set) {
    obj = Array.from(obj);
  }

  return {
    [serializationIndicator]: true as const,
    value: JSON.stringify(obj),
  };
};

type PendingGet<T = unknown> = {
  resolve: (value: T | null) => void;
  reject: (reason?: unknown) => void;
};

type PrefetchState = {
  pendingKeys: Set<string>;
  values: Map<string, unknown> | null;
  promise: Promise<void>;
  cleanup: () => void;
};

export default abstract class AbstractChromeStorageService
  implements AbstractStorageService, ObservableStorageService
{
  private static readonly prefetches = new WeakMap<chrome.storage.StorageArea, PrefetchState>();

  updates$;
  protected pendingGets = new Map<string, PendingGet[]>();
  private flushScheduled = false;

  /**
   * Fires a single batched `chrome.storage.*.get(keys)` during popup startup before Angular
   * bootstraps so sequential startup reads resolve immediately without IPC waterfalls.
   * Each key is consumed at most once and invalidated immediately on any local write or `onChanged`.
   */
  static prefetchKeys(
    storageArea: chrome.storage.StorageArea | undefined,
    keys: readonly string[],
    options?: { requiredStateVersion?: number },
  ): void {
    if (!storageArea || keys.length === 0) {
      return;
    }

    AbstractChromeStorageService.clearPrefetch(storageArea);

    const pendingKeys = new Set(keys);
    const onChangedListener = (changes: Record<string, chrome.storage.StorageChange>) => {
      for (const changedKey of Object.keys(changes)) {
        pendingKeys.delete(changedKey);
        state.values?.delete(changedKey);
      }
      if (pendingKeys.size === 0) {
        state.cleanup();
      }
    };

    const cleanup = () => {
      pendingKeys.clear();
      state.values?.clear();
      storageArea.onChanged?.removeListener(onChangedListener);
      if (AbstractChromeStorageService.prefetches.get(storageArea) === state) {
        AbstractChromeStorageService.prefetches.delete(storageArea);
      }
    };

    storageArea.onChanged?.addListener(onChangedListener);

    let resolvePrefetch!: () => void;
    const promise = new Promise<void>((resolve) => {
      resolvePrefetch = resolve;
    });

    const state: PrefetchState = {
      pendingKeys,
      values: null,
      promise,
      cleanup,
    };
    AbstractChromeStorageService.prefetches.set(storageArea, state);

    storageArea.get(Array.from(pendingKeys), (store) => {
      if (chrome.runtime.lastError || store == null) {
        cleanup();
        resolvePrefetch();
        return;
      }

      if (options?.requiredStateVersion != null) {
        const rawVersion = store["stateVersion"] as number | SerializedValue | undefined;
        const version =
          rawVersion != null &&
          typeof rawVersion === "object" &&
          rawVersion[serializationIndicator] &&
          typeof rawVersion.value === "string"
            ? (JSON.parse(rawVersion.value) as number)
            : (rawVersion as number | undefined);
        if (typeof version !== "number" || version < options.requiredStateVersion) {
          cleanup();
          resolvePrefetch();
          return;
        }
      }

      const values = new Map<string, unknown>();
      for (const key of pendingKeys) {
        values.set(key, store[key]);
      }
      state.values = values;
      if (pendingKeys.size === 0) {
        cleanup();
      }
      resolvePrefetch();
    });
  }

  private static clearPrefetch(storageArea: chrome.storage.StorageArea): void {
    AbstractChromeStorageService.prefetches.get(storageArea)?.cleanup();
  }

  private static invalidatePrefetchedKey(
    storageArea: chrome.storage.StorageArea | undefined,
    key: string,
  ): void {
    if (!storageArea) {
      return;
    }
    const state = AbstractChromeStorageService.prefetches.get(storageArea);
    if (!state) {
      return;
    }
    state.pendingKeys.delete(key);
    state.values?.delete(key);
    if (state.pendingKeys.size === 0) {
      state.cleanup();
    }
  }

  constructor(protected chromeStorageApi: chrome.storage.StorageArea) {
    this.updates$ = fromChromeEvent(this.chromeStorageApi.onChanged).pipe(
      filter(([changes]) => {
        // Our storage services support changing only one key at a time. If more are changed, it's due to
        // reseeding storage and we should ignore the changes.
        return Object.keys(changes).length === 1;
      }),
      mergeMap(([changes]) => {
        return Object.entries(changes).map(([key, change]) => {
          // The `newValue` property isn't on the StorageChange object
          // when the change was from a remove. Similarly a check of the `oldValue`
          // could be used to tell if the operation was the first creation of this key
          // but we currently do not differentiate that.
          // Ref: https://developer.chrome.com/docs/extensions/reference/storage/#type-StorageChange
          // Ref: https://developer.mozilla.org/en-US/docs/Mozilla/Add-ons/WebExtensions/API/storage/StorageChange
          const updateType: StorageUpdateType = "newValue" in change ? "save" : "remove";

          return {
            key: key,
            // For removes this property will not exist but then it will just be
            // undefined which is fine.
            updateType: updateType,
          };
        });
      }),
    );
  }

  get valuesRequireDeserialization(): boolean {
    return true;
  }

  async get<T>(key: string): Promise<T> {
    const prefetched = AbstractChromeStorageService.prefetches.get(this.chromeStorageApi);
    if (prefetched && prefetched.pendingKeys.has(key)) {
      if (prefetched.values == null) {
        await prefetched.promise;
      }
      if (prefetched.pendingKeys.has(key) && prefetched.values != null) {
        const raw = prefetched.values.get(key) as T | SerializedValue | undefined;
        prefetched.pendingKeys.delete(key);
        prefetched.values.delete(key);
        if (prefetched.pendingKeys.size === 0) {
          prefetched.cleanup();
        }
        return raw != null ? this.processGetObject<T>(raw) : null;
      }
    }

    return new Promise<T>((resolve, reject) => {
      let waiters = this.pendingGets.get(key);
      if (!waiters) {
        waiters = [];
        this.pendingGets.set(key, waiters);
      }
      waiters.push({ resolve: resolve as (value: unknown) => void, reject });
      this.scheduleGetFlush();
    });
  }

  protected scheduleGetFlush(): void {
    if (this.flushScheduled) {
      return;
    }
    this.flushScheduled = true;
    queueMicrotask(() => this.flushPendingGets());
  }

  protected takePendingGets(): Map<string, PendingGet[]> | null {
    this.flushScheduled = false;
    if (this.pendingGets.size === 0) {
      return null;
    }

    const batch = this.pendingGets;
    this.pendingGets = new Map();
    return batch;
  }

  /**
   * Flushes any microtask-queued `get()` requests in a single Chrome storage IPC call.
   * Passing a string for single-key reads preserves compatibility with single-key API mocks.
   */
  protected flushPendingGets(): void {
    const batch = this.takePendingGets();
    if (batch == null) {
      return;
    }

    const keys = Array.from(batch.keys());
    const requestKeys = keys.length === 1 ? keys[0] : keys;

    this.chromeStorageApi.get(requestKeys, (obj) => {
      const lastError = chrome.runtime.lastError;
      if (lastError) {
        for (const waiters of batch.values()) {
          for (const waiter of waiters) {
            waiter.reject(lastError);
          }
        }
        return;
      }

      for (const [key, waiters] of batch.entries()) {
        const raw = obj != null && obj[key] != null ? obj[key] : null;
        for (const waiter of waiters) {
          waiter.resolve(raw != null ? this.processGetObject(raw) : null);
        }
      }
    });
  }

  async has(key: string): Promise<boolean> {
    return (await this.get(key)) != null;
  }

  async save(key: string, obj: any): Promise<void> {
    this.flushPendingGets();
    AbstractChromeStorageService.invalidatePrefetchedKey(this.chromeStorageApi, key);
    obj = objToStore(obj);

    if (obj == null) {
      // Safari does not support set of null values
      return this.remove(key);
    }

    const keyedObj = { [key]: obj };
    return new Promise<void>((resolve, reject) => {
      this.chromeStorageApi.set(keyedObj, () => {
        if (chrome.runtime.lastError) {
          return reject(chrome.runtime.lastError);
        }

        resolve();
      });
    });
  }

  async remove(key: string): Promise<void> {
    this.flushPendingGets();
    AbstractChromeStorageService.invalidatePrefetchedKey(this.chromeStorageApi, key);
    return new Promise<void>((resolve, reject) => {
      this.chromeStorageApi.remove(key, () => {
        if (chrome.runtime.lastError) {
          return reject(chrome.runtime.lastError);
        }

        resolve();
      });
    });
  }

  /** Backwards compatible resolution of retrieved object with new serialized storage */
  protected processGetObject<T>(obj: T | SerializedValue): T | null {
    if (this.isSerialized(obj)) {
      obj = JSON.parse(obj.value);
    }
    return obj as T;
  }

  /** Type guard for whether an object is tagged as serialized */
  protected isSerialized<T>(value: T | SerializedValue): value is SerializedValue {
    const asSerialized = value as SerializedValue;
    return (
      asSerialized != null &&
      asSerialized[serializationIndicator] &&
      typeof asSerialized.value === "string"
    );
  }
}
