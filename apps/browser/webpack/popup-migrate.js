// Popup only waits for background migrations; keep the 89 migration classes out of popup bundles.
export {
  CURRENT_VERSION,
  MIN_VERSION,
  currentVersion,
  waitForMigrations,
} from "../../../libs/state/src/state-migrations/wait-for-migrations";

export function createMigrationBuilder() {
  throw new Error("State migrations run only in the background worker.");
}
