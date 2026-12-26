import { catchError, EMPTY, filter, firstValueFrom, map, merge, switchMap, timer } from "rxjs";

import { LogService } from "@bitwarden/logging";
import { AbstractStorageService, ObservableStorageService } from "@bitwarden/storage-core";

export const MIN_VERSION = 3;
export const CURRENT_VERSION = 87;
export type MinVersion = typeof MIN_VERSION;

export async function currentVersion(
  storageService: AbstractStorageService,
  logService: LogService,
) {
  let state = await storageService.get<number>("stateVersion");
  if (state == null) {
    // Pre v8
    state = (await storageService.get<{ stateVersion: number }>("global"))?.stateVersion;
  }
  if (state == null) {
    logService.info("No state version found, assuming empty state.");
    return -1;
  }
  logService.info(`State version: ${state}`);
  return state;
}

/**
 * Waits for migrations to have a chance to run and will resolve the promise once they are.
 *
 * @param storageService Disk storage where the `stateVersion` will or is already saved in.
 * @param logService Log service
 */
export async function waitForMigrations(
  storageService: AbstractStorageService & Partial<ObservableStorageService>,
  logService: LogService,
) {
  const isReady = async () => (await currentVersion(storageService, logService)) >= CURRENT_VERSION;
  if (await isReady()) {
    return;
  }

  // A save can be an intermediate migration. Always re-read the version before proceeding.
  const updates$ = "updates$" in storageService ? storageService.updates$ : undefined;
  const readyOnSave$ = (updates$ ?? EMPTY).pipe(
    filter(({ key, updateType }) => key === "stateVersion" && updateType === "save"),
    switchMap(isReady),
    filter(Boolean),
    catchError(() => EMPTY),
  );

  // Keep the original ~8s polling budget for missed events and non-observable storage.
  for (let delay = 2; delay <= 4096; delay *= 2) {
    const poll$ = timer(delay).pipe(map(() => false));
    const ready = await firstValueFrom(merge(readyOnSave$, poll$));
    if (ready || (await isReady())) {
      return;
    }
  }
}
