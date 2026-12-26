import { BIOMETRIC_SETTINGS_DISK, KeyDefinition } from "@bitwarden/common/platform/state";
import { UserId } from "@bitwarden/common/types/guid";

import { BrowserApi } from "../../platform/browser/browser-api";

export const standaloneLinuxBiometrics = process.env.BW_STANDALONE_LINUX_BIOMETRICS === "true";
export const setStandaloneBiometrics = "setStandaloneBiometrics";
export const refreshStandaloneBiometrics = "refreshStandaloneBiometrics";
export const unlockWithStandaloneBiometrics = "unlockWithStandaloneBiometrics";
export const IDLE_DISCONNECT_MS = 5_000;

/**
 * Tracks accounts whose persistent Secret Service enrollment still needs deletion (for example,
 * when logout or cleanup ran while the Linux keyring was locked).
 */
export const PENDING_STANDALONE_UNENROLL = KeyDefinition.record<boolean, UserId>(
  BIOMETRIC_SETTINGS_DISK,
  "pendingStandaloneUnenroll",
  {
    deserializer: (value) => Boolean(value),
  },
);

const hostName = "com.gustavo.bw_bio_handler";

const rejectionReasons = [
  "denied",
  "not_enrolled",
  "invalid_key",
  "invalid_request",
  "keyring_locked",
  "keyring_unavailable",
  "key_unavailable",
] as const;

type StandaloneRejectionReason = (typeof rejectionReasons)[number];

export type StandaloneEnrollmentResult =
  { ok: true } | { ok: false; reason: StandaloneRejectionReason | "unavailable" };

export type StandaloneRequest =
  | { op: "status"; userId?: UserId }
  | { op: "authenticate" }
  | { op: "provide"; userId: UserId; userKeyB64: string }
  | { op: "unlock" | "unenroll"; userId: UserId };

export type StandaloneStatusReply = {
  kind: "status";
  available: boolean;
  enrolled: boolean;
  persistent: boolean;
  keyringLocked: boolean;
};

export type StandaloneReply =
  | StandaloneStatusReply
  | { kind: "ok"; persistent?: boolean }
  | { kind: "unlock"; userKeyB64: string; persistent?: boolean }
  | { kind: "rejected"; reason: StandaloneRejectionReason; persistent?: boolean };

function isRejectionReason(value: unknown): value is StandaloneRejectionReason {
  return rejectionReasons.some((reason) => reason === value);
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === "boolean";
}

function parseReply(value: unknown): StandaloneReply | null {
  if (value === null || typeof value !== "object" || !("kind" in value)) {
    return null;
  }
  const persistent = "persistent" in value ? value.persistent : undefined;
  if (!isOptionalBoolean(persistent)) {
    return null;
  }
  const storage = persistent === undefined ? {} : { persistent };
  switch (value.kind) {
    case "ok":
      return { kind: "ok", ...storage };
    case "status": {
      const keyringLocked = "keyringLocked" in value ? value.keyringLocked : undefined;
      return "available" in value &&
        typeof value.available === "boolean" &&
        "enrolled" in value &&
        typeof value.enrolled === "boolean" &&
        isOptionalBoolean(keyringLocked)
        ? {
            kind: "status",
            available: value.available,
            enrolled: value.enrolled,
            // Default missing fields conservatively so an older helper stays connected.
            persistent: persistent ?? false,
            keyringLocked: keyringLocked ?? false,
          }
        : null;
    }
    case "unlock":
      return "userKeyB64" in value &&
        typeof value.userKeyB64 === "string" &&
        /^[A-Za-z0-9+/]{43,1368}={0,2}$/.test(value.userKeyB64)
        ? { kind: "unlock", userKeyB64: value.userKeyB64, ...storage }
        : null;
    case "rejected":
      return "reason" in value && isRejectionReason(value.reason)
        ? { kind: "rejected", reason: value.reason, ...storage }
        : null;
    default:
      return null;
  }
}

type Port = ReturnType<typeof BrowserApi.connectNative>;
type Pending = {
  request: StandaloneRequest;
  resolvers: ((reply: StandaloneReply | null) => void)[];
};

/** Owns the connection to the helper and queues requests in order. */
export class StandaloneLinuxBiometrics {
  private port: Port | undefined;
  private portPersistent: boolean | undefined;
  private readonly pending: Pending[] = [];
  private timer: ReturnType<typeof setTimeout> | undefined;
  private idleTimer: ReturnType<typeof setTimeout> | undefined;

  request(request: StandaloneRequest): Promise<StandaloneReply | null> {
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    return new Promise((resolve) => {
      // Only adjacent reads can share a reply. A write or prompt must remain a barrier.
      const last = this.pending.at(-1);
      if (
        request.op === "status" &&
        last?.request.op === "status" &&
        last.request.userId === request.userId
      ) {
        last.resolvers.push(resolve);
        return;
      }
      this.pending.push({ request, resolvers: [resolve] });
      if (this.pending.length === 1) {
        this.sendNext();
      }
    });
  }

  async unenroll(userId: UserId): Promise<StandaloneReply | null> {
    const inFlight = this.pending[0]?.request.op;
    if (inFlight === "authenticate" || inFlight === "unlock") {
      // Logout and disable must not wait for an outstanding system prompt.
      this.close();
    }
    // The keyring entry can outlive the original connection and must be deleted explicitly.
    const reply = await this.request({ op: "unenroll", userId });
    if (reply?.kind !== "ok") {
      this.close();
    }
    return reply;
  }

  private sendNext(): void {
    const next = this.pending[0];
    if (!next) {
      this.scheduleIdleDisconnect();
      return;
    }
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    try {
      const port = (this.port ??= this.open());
      this.timer = setTimeout(() => this.close(), 130_000);
      port.postMessage(next.request);
    } catch {
      this.close();
    }
  }

  private scheduleIdleDisconnect(): void {
    if (this.portPersistent !== true || !this.port || this.pending.length > 0) {
      return;
    }
    clearTimeout(this.idleTimer);
    // Persistent keyring storage survives process exit, so let the helper and service worker sleep.
    this.idleTimer = setTimeout(() => this.close(), IDLE_DISCONNECT_MS);
  }

  private open(): Port {
    const port = BrowserApi.connectNative(hostName);
    this.portPersistent = undefined;
    port.onMessage.addListener((value: unknown) => {
      if (this.port !== port) {
        return;
      }
      const pending = this.pending.shift();
      if (!pending) {
        this.close();
        return;
      }
      clearTimeout(this.timer);
      const reply = parseReply(value);
      if (reply?.persistent !== undefined) {
        this.portPersistent = reply.persistent;
      }
      pending.resolvers.forEach((resolve) => resolve(reply));
      this.sendNext();
    });
    port.onDisconnect.addListener(() => {
      if (this.port === port) {
        this.close(false);
      }
    });
    return port;
  }

  private close(disconnect = true): void {
    const port = this.port;
    this.port = undefined;
    this.portPersistent = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    clearTimeout(this.idleTimer);
    this.idleTimer = undefined;
    for (const pending of this.pending.splice(0)) {
      pending.resolvers.forEach((resolve) => resolve(null));
    }
    if (disconnect) {
      port?.disconnect();
    }
  }
}
