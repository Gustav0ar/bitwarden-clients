import { firstValueFrom } from "rxjs";

import { FeatureFlag } from "@bitwarden/common/enums/feature-flag.enum";
import { toTsBiometricsStatus } from "@bitwarden/common/key-management/biometrics-status-mapper";
import { fromTsUserId } from "@bitwarden/common/key-management/utils";
import { VaultTimeoutSettingsService } from "@bitwarden/common/key-management/vault-timeout";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { MessagingService } from "@bitwarden/common/platform/abstractions/messaging.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { IpcService } from "@bitwarden/common/platform/ipc";
import { Utils } from "@bitwarden/common/platform/misc/utils";
import { GlobalState, GlobalStateProvider } from "@bitwarden/common/platform/state";
import { UserId } from "@bitwarden/common/types/guid";
import { UserKey } from "@bitwarden/common/types/key";
import {
  BiometricsService,
  BiometricsCommands,
  BiometricsStatus,
  KeyService,
  BiometricStateService,
} from "@bitwarden/key-management";
// eslint-disable-next-line no-restricted-imports
import { SymmetricCryptoKey } from "@bitwarden/legacy-crypto";
import {
  BiometricsStatus as SdkBiometricsStatus,
  ipcRequestAuthenticateBiometrics,
  ipcRequestGetBiometricsStatus,
  ipcRequestUnlockBiometrics,
} from "@bitwarden/sdk-internal";
import { UnlockMethod } from "@bitwarden/unlock";

import { NativeMessagingBackground } from "../../background/nativeMessaging.background";
import { BrowserApi } from "../../platform/browser/browser-api";

import {
  PENDING_STANDALONE_UNENROLL,
  StandaloneEnrollmentResult,
  standaloneLinuxBiometrics,
  StandaloneLinuxBiometrics,
  StandaloneReply,
} from "./standalone-linux-biometrics";

export class BackgroundBrowserBiometricsService extends BiometricsService {
  private readonly standalone = standaloneLinuxBiometrics ? new StandaloneLinuxBiometrics() : null;
  private readonly pendingEnrollment = new Set<UserId>();
  private readonly pendingUnenrollFallback = new Set<UserId>();
  private readonly pendingUnenrollState?: GlobalState<Record<UserId, boolean> | null>;
  private flushPendingPromise: Promise<void> | null = null;
  BIOMETRICS_NO_INTERACTION_TIMEOUT = 500;
  BIOMETRICS_INTERACTION_TIMEOUT = 60_000;

  constructor(
    private nativeMessagingBackground: () => NativeMessagingBackground,
    private configService: () => ConfigService,
    private logService: LogService,
    private keyService: () => KeyService,
    private biometricStateService: BiometricStateService,
    private messagingService: MessagingService,
    private vaultTimeoutSettingsService: () => VaultTimeoutSettingsService,
    private ipcService: () => IpcService,
    private platformUtilsService: PlatformUtilsService,
    globalStateProvider?: GlobalStateProvider,
  ) {
    super();
    this.pendingUnenrollState = globalStateProvider?.get(PENDING_STANDALONE_UNENROLL);
  }

  /**
   * Returns true to use SDK IPC, false to use native messaging.
   * Safari always uses native messaging. It has no desktop IPC transport, and its Swift
   * handler only supports native messaging commands.
   */
  private async useSdkIpc(): Promise<boolean> {
    return (
      !this.platformUtilsService.isSafari() &&
      (await this.configService().getFeatureFlag(FeatureFlag.BiometricsSDKIPC))
    );
  }

  async authenticateWithBiometrics(): Promise<boolean> {
    if (this.standalone) {
      return (await this.standalone.request({ op: "authenticate" }))?.kind === "ok";
    }
    if (await this.useSdkIpc()) {
      try {
        return await ipcRequestAuthenticateBiometrics(
          this.ipcService().client,
          AbortSignal.timeout(this.BIOMETRICS_INTERACTION_TIMEOUT),
        );
      } catch {
        return false;
      }
    }

    if (!this.nativeMessagingBackground().connected) {
      return false;
    }

    try {
      const response = await this.nativeMessagingBackground().callCommand({
        command: BiometricsCommands.AuthenticateWithBiometrics,
      });
      return response.response;
    } catch (e) {
      this.logService.info("Biometric authentication failed", e);
      return false;
    }
  }

  async getBiometricsStatus(): Promise<BiometricsStatus> {
    if (!(await BrowserApi.permissionsGranted(["nativeMessaging"]))) {
      return BiometricsStatus.NativeMessagingPermissionMissing;
    }
    if (this.standalone) {
      await this.flushPendingUnenrolls();
      const reply = await this.standalone.request({ op: "status" });
      return reply?.kind === "status" && reply.available
        ? BiometricsStatus.Available
        : BiometricsStatus.HardwareUnavailable;
    }

    if (await this.useSdkIpc()) {
      return BiometricsStatus.Available;
    }

    try {
      const response = await this.nativeMessagingBackground().callCommand({
        command: BiometricsCommands.GetBiometricsStatus,
      });

      if (response.response) {
        return response.response;
      }
      return BiometricsStatus.Available;
      // FIXME: Remove when updating file. Eslint update
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (e) {
      return BiometricsStatus.DesktopDisconnected;
    }
  }

  async unlockWithBiometricsForUser(
    userId: UserId,
    canUnlock: () => Promise<boolean> = () => Promise.resolve(false),
  ): Promise<UserKey | null> {
    if (this.standalone) {
      await this.flushPendingUnenrolls();
      if (!(await this.isStandaloneEnabled(userId)) || (await this.isPendingUnenroll(userId))) {
        return null;
      }
      const reply = await this.standalone.request({ op: "unlock", userId });
      if (reply?.kind === "rejected" && reply.reason === "keyring_locked") {
        this.logService.warning("Standalone biometric unlock failed: Linux keyring is locked");
        return null;
      }
      if (reply?.kind !== "unlock" || !(await canUnlock())) {
        return null;
      }
      const userKey = SymmetricCryptoKey.fromString(reply.userKeyB64) as UserKey;
      if (!(await this.keyService().validateUserKey(userKey, userId))) {
        await this.revokeStandaloneEnrollment(userId);
        return null;
      }
      if (
        !(await this.isStandaloneEnabled(userId)) ||
        (await this.isPendingUnenroll(userId)) ||
        !(await canUnlock())
      ) {
        return null;
      }
      await this.unlockService!.unlockWithDecryptedUserKey(
        userId,
        userKey,
        UnlockMethod.Biometrics,
      );
      this.messagingService.send("switchAccount", { userId });
      return userKey;
    }
    if (await this.useSdkIpc()) {
      // Handle SDK-based biometric unlock
      try {
        const response = await ipcRequestUnlockBiometrics(
          this.ipcService().client,
          fromTsUserId(userId),
          AbortSignal.timeout(this.BIOMETRICS_INTERACTION_TIMEOUT),
        );
        if (response.user_key) {
          const userKey = SymmetricCryptoKey.fromSdk(response.user_key) as UserKey;
          if (!(await this.keyService().validateUserKey(userKey, userId))) {
            this.logService.info("Biometric unlock for user failed: invalid user key");
            return null;
          }

          await this.biometricStateService.setBiometricUnlockEnabled(true, userId);
          await this.unlockService!.unlockWithDecryptedUserKey(
            userId,
            userKey,
            UnlockMethod.Biometrics,
          );
          // to update badge and other things
          this.messagingService.send("switchAccount", { userId });
          return userKey;
        } else {
          return null;
        }
      } catch (e) {
        this.logService.info("Biometric unlock for user failed", e);
        return null;
      }
    }

    if (!this.nativeMessagingBackground().connected) {
      return null;
    }

    try {
      const response = await this.nativeMessagingBackground().callCommand({
        command: BiometricsCommands.UnlockWithBiometricsForUser,
        userId: userId,
      });
      if (response.response) {
        // In case the requesting foreground context dies (popup), the userkey should still be set, so the user is unlocked / the setting should be enabled
        const decodedUserkey = Utils.fromB64ToArray(response.userKeyB64);
        const userKey = new SymmetricCryptoKey(decodedUserkey) as UserKey;
        try {
          await this.unlockService!.unlockWithDecryptedUserKey(
            userId,
            userKey,
            UnlockMethod.Biometrics,
          );
          await this.biometricStateService.setBiometricUnlockEnabled(true, userId);
          // to update badge and other things
          this.messagingService.send("switchAccount", { userId });
          return userKey;
        } catch (e) {
          this.logService.info("Biometric unlock for user failed during unlock or validation", e);
        }
      } else {
        return null;
      }
    } catch (e) {
      this.logService.info("Biometric unlock for user failed", e);
      throw new Error("Biometric unlock failed");
    }

    return null;
  }

  async getBiometricsStatusForUser(id: UserId): Promise<BiometricsStatus> {
    if (this.standalone) {
      await this.flushPendingUnenrolls();
      if (!(await this.isStandaloneEnabled(id))) {
        return BiometricsStatus.NotEnabledLocally;
      }
      if (await this.isPendingUnenroll(id)) {
        return BiometricsStatus.UnlockNeeded;
      }
      const reply = await this.standalone.request({ op: "status", userId: id });
      if (reply?.kind !== "status" || !reply.available) {
        return BiometricsStatus.HardwareUnavailable;
      }
      return reply.enrolled ? BiometricsStatus.Available : BiometricsStatus.UnlockNeeded;
    }
    if (await this.useSdkIpc()) {
      try {
        const status = await ipcRequestGetBiometricsStatus(
          this.ipcService().client,
          fromTsUserId(id),
          AbortSignal.timeout(this.BIOMETRICS_NO_INTERACTION_TIMEOUT),
        );
        // The status comes from the desktop app, so "not enabled" means not enabled there.
        // Mirrors the legacy translation in the desktop's BiometricMessageHandlerService.
        if (status === SdkBiometricsStatus.NotEnabled) {
          return BiometricsStatus.NotEnabledInConnectedDesktopApp;
        }

        return toTsBiometricsStatus(status);
      } catch {
        return BiometricsStatus.DesktopDisconnected;
      }
    }

    try {
      if (!this.nativeMessagingBackground().connected) {
        return BiometricsStatus.DesktopDisconnected;
      }

      return (
        await this.nativeMessagingBackground().callCommand({
          command: BiometricsCommands.GetBiometricsStatusForUser,
          userId: id,
        })
      ).response;
      // FIXME: Remove when updating file. Eslint update
      // eslint-disable-next-line @typescript-eslint/no-unused-vars
    } catch (e) {
      return BiometricsStatus.DesktopDisconnected;
    }
  }

  async getShouldAutopromptNow(): Promise<boolean> {
    return false;
  }

  async setShouldAutopromptNow(value: boolean): Promise<void> {}
  async canEnableBiometricUnlock(): Promise<boolean> {
    const status = await this.getBiometricsStatus();
    const isBiometricsAlreadyEnabled =
      await this.vaultTimeoutSettingsService().isBiometricLockSet();
    const statusAllowsBiometric =
      status !== BiometricsStatus.DesktopDisconnected &&
      status !== BiometricsStatus.NotEnabledInConnectedDesktopApp &&
      status !== BiometricsStatus.HardwareUnavailable;

    return statusAllowsBiometric || isBiometricsAlreadyEnabled;
  }
  async setBiometricProtectedUnlockKeyForUser(
    userId: UserId,
    value: SymmetricCryptoKey,
  ): Promise<void> {
    await this.provisionStandaloneUnlockKey(userId, value);
  }

  async provisionStandaloneUnlockKey(userId: UserId, value: SymmetricCryptoKey): Promise<boolean> {
    if (!this.standalone || this.pendingEnrollment.has(userId)) {
      return false;
    }
    await this.flushPendingUnenrolls();
    if (
      this.pendingEnrollment.has(userId) ||
      !(await this.isStandaloneEnabled(userId)) ||
      (await this.isPendingUnenroll(userId))
    ) {
      return false;
    }
    this.pendingEnrollment.add(userId);
    try {
      const reply = await this.standalone.request({
        op: "provide",
        userId,
        userKeyB64: value.toBase64(),
      });
      if (reply?.kind !== "ok") {
        if (reply?.kind === "rejected" && reply.reason === "keyring_locked") {
          this.logService.warning(
            "Could not save standalone biometric enrollment because the Linux keyring is locked",
          );
        } else {
          this.logService.warning("Could not save standalone biometric enrollment");
        }
        return false;
      }
      // Recheck after the async provide in case logout/disable arrived while it was in flight.
      if (!(await this.isStandaloneEnabled(userId)) || (await this.isPendingUnenroll(userId))) {
        await this.revokeStandaloneEnrollment(userId);
        return false;
      }
      return true;
    } finally {
      this.pendingEnrollment.delete(userId);
    }
  }
  async enrollPersistent(userId: UserId, key: SymmetricCryptoKey): Promise<void> {}
  async hasPersistentKey(userId: UserId): Promise<boolean> {
    return false;
  }
  async deleteBiometricUnlockKeyForUser(userId: UserId): Promise<void> {
    if (!this.standalone) {
      return;
    }
    const reply = await this.revokeStandaloneEnrollment(userId);
    if (reply?.kind !== "ok") {
      this.logService.warning(
        "Could not remove standalone biometric enrollment; queued for retry when keyring is available",
      );
    }
  }

  isStandaloneEnabledForUser(userId: UserId): Promise<boolean> {
    return this.isStandaloneEnabled(userId);
  }

  /**
   * True when locking must skip extension reload because the standalone unlock key only lives in
   * the native helper's memory and would be lost on port disconnect. Checks where the key lives
   * independently of transient Polkit availability.
   */
  async needsProcessSurvival(userId: UserId): Promise<boolean> {
    if (
      !this.standalone ||
      !(await this.isStandaloneEnabled(userId)) ||
      (await this.isPendingUnenroll(userId))
    ) {
      return false;
    }
    const reply = await this.standalone.request({ op: "status", userId });
    return reply?.kind === "status" && reply.enrolled && !reply.persistent;
  }

  private async getPendingUnenrollMap(): Promise<Record<UserId, boolean>> {
    if (this.pendingUnenrollState) {
      return (
        (await firstValueFrom(this.pendingUnenrollState.state$)) ?? ({} as Record<UserId, boolean>)
      );
    }
    const map = {} as Record<UserId, boolean>;
    for (const id of this.pendingUnenrollFallback) {
      map[id] = true;
    }
    return map;
  }

  private async isPendingUnenroll(userId: UserId): Promise<boolean> {
    const pending = await this.getPendingUnenrollMap();
    return Boolean(pending[userId]);
  }

  private async markPendingUnenroll(userId: UserId): Promise<void> {
    if (this.pendingUnenrollState) {
      await this.pendingUnenrollState.update((current) => ({
        ...(current ?? {}),
        [userId]: true,
      }));
      return;
    }
    this.pendingUnenrollFallback.add(userId);
  }

  private async clearPendingUnenroll(userId: UserId): Promise<void> {
    if (this.pendingUnenrollState) {
      await this.pendingUnenrollState.update((current) => {
        if (!current || !(userId in current)) {
          return current;
        }
        const next = { ...current };
        delete next[userId];
        return Object.keys(next).length > 0 ? next : null;
      });
      return;
    }
    this.pendingUnenrollFallback.delete(userId);
  }

  private async revokeStandaloneEnrollment(userId: UserId): Promise<StandaloneReply | null> {
    if (!this.standalone) {
      return null;
    }
    await this.markPendingUnenroll(userId);
    const reply = await this.standalone.unenroll(userId);
    if (reply?.kind === "ok") {
      await this.clearPendingUnenroll(userId);
    }
    return reply;
  }

  private async flushPendingUnenrolls(): Promise<void> {
    if (!this.standalone) {
      return;
    }
    if (this.flushPendingPromise != null) {
      return this.flushPendingPromise;
    }
    this.flushPendingPromise = (async () => {
      const pendingIds = Object.keys(await this.getPendingUnenrollMap()) as UserId[];
      for (const id of pendingIds) {
        if (this.pendingEnrollment.has(id)) {
          continue;
        }
        const reply = await this.standalone!.unenroll(id);
        if (this.pendingEnrollment.has(id)) {
          continue;
        }
        if (reply?.kind === "ok") {
          await this.biometricStateService.setBiometricUnlockEnabled(false, id);
          await this.clearPendingUnenroll(id);
        } else if (reply?.kind === "rejected" && reply.reason === "keyring_locked") {
          // Stop trying the remaining accounts until the user unlocks the keyring.
          break;
        }
      }
    })().finally(() => {
      this.flushPendingPromise = null;
    });
    return this.flushPendingPromise;
  }

  private isStandaloneEnabled(userId: UserId): Promise<boolean> {
    return firstValueFrom(this.biometricStateService.biometricUnlockEnabled$(userId));
  }

  private static rejectionReason(
    reply: StandaloneReply | null,
  ): Extract<StandaloneEnrollmentResult, { ok: false }>["reason"] {
    return reply?.kind === "rejected" ? reply.reason : "unavailable";
  }

  private static isDefinitivePreWriteRejection(reply: StandaloneReply | null): boolean {
    return (
      reply?.kind === "rejected" &&
      (reply.reason === "keyring_locked" ||
        reply.reason === "invalid_key" ||
        reply.reason === "invalid_request")
    );
  }

  async changeStandaloneEnrollment(
    userId: UserId,
    enabled: boolean,
    getCurrentKey: () => Promise<UserKey | null>,
  ): Promise<StandaloneEnrollmentResult> {
    if (!this.standalone || this.pendingEnrollment.has(userId)) {
      return { ok: false, reason: "unavailable" };
    }
    this.pendingEnrollment.add(userId);
    let wroteDurableIntent = false;
    let wasPendingBefore = false;
    try {
      if (!enabled) {
        const removed = await this.revokeStandaloneEnrollment(userId);
        if (removed?.kind !== "ok") {
          return {
            ok: false,
            reason: BackgroundBrowserBiometricsService.rejectionReason(removed),
          };
        }
        await this.biometricStateService.setBiometricUnlockEnabled(false, userId);
        return { ok: true };
      }
      const auth = await this.standalone.request({ op: "authenticate" });
      if (auth?.kind !== "ok") {
        return { ok: false, reason: BackgroundBrowserBiometricsService.rejectionReason(auth) };
      }
      const key = await getCurrentKey();
      if (!key) {
        return { ok: false, reason: "unavailable" };
      }
      // Record cleanup intent on disk before sending `provide` so a browser exit after
      // Secret Service commits the item still reconciles on the next worker startup.
      wasPendingBefore = await this.isPendingUnenroll(userId);
      await this.markPendingUnenroll(userId);
      wroteDurableIntent = true;
      const reply = await this.standalone.request({
        op: "provide",
        userId,
        userKeyB64: key.toBase64(),
      });
      if (reply?.kind !== "ok") {
        if (BackgroundBrowserBiometricsService.isDefinitivePreWriteRejection(reply)) {
          if (!wasPendingBefore) {
            await this.clearPendingUnenroll(userId);
          }
        } else {
          await this.revokeStandaloneEnrollment(userId);
        }
        return { ok: false, reason: BackgroundBrowserBiometricsService.rejectionReason(reply) };
      }
      if ((await getCurrentKey())?.keyB64 !== key.keyB64) {
        await this.revokeStandaloneEnrollment(userId);
        return { ok: false, reason: "unavailable" };
      }
      await this.biometricStateService.setBiometricUnlockEnabled(true, userId);
      await this.clearPendingUnenroll(userId);
      return { ok: true };
    } catch {
      if (wroteDurableIntent) {
        await this.revokeStandaloneEnrollment(userId);
      }
      return { ok: false, reason: "unavailable" };
    } finally {
      this.pendingEnrollment.delete(userId);
    }
  }
}
