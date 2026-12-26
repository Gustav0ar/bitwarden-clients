import { mock } from "jest-mock-extended";
import { firstValueFrom, of } from "rxjs";

import { VaultTimeoutSettingsService } from "@bitwarden/common/key-management/vault-timeout";
import { ConfigService } from "@bitwarden/common/platform/abstractions/config/config.service";
import { LogService } from "@bitwarden/common/platform/abstractions/log.service";
import { MessagingService } from "@bitwarden/common/platform/abstractions/messaging.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { IpcService } from "@bitwarden/common/platform/ipc";
import { FakeGlobalStateProvider, makeSymmetricCryptoKey } from "@bitwarden/common/spec";
import { UserId } from "@bitwarden/common/types/guid";
import { UserKey } from "@bitwarden/common/types/key";
import {
  KeyService,
  BiometricStateService,
  BiometricsCommands,
  BiometricsStatus,
} from "@bitwarden/key-management";
import {
  BiometricsStatus as SdkBiometricsStatus,
  ipcRequestAuthenticateBiometrics,
  ipcRequestGetBiometricsStatus,
  ipcRequestUnlockBiometrics,
} from "@bitwarden/sdk-internal";
import { UnlockMethod, UnlockService } from "@bitwarden/unlock";

import { NativeMessagingBackground } from "../../background/nativeMessaging.background";
import { BrowserApi } from "../../platform/browser/browser-api";

import { BackgroundBrowserBiometricsService } from "./background-browser-biometrics.service";
import {
  PENDING_STANDALONE_UNENROLL,
  StandaloneLinuxBiometrics,
} from "./standalone-linux-biometrics";

let mockStandaloneLinuxBiometrics = false;
jest.mock("./standalone-linux-biometrics", () => {
  const actual = jest.requireActual("./standalone-linux-biometrics");
  return Object.defineProperty({ ...actual }, "standaloneLinuxBiometrics", {
    get: () => mockStandaloneLinuxBiometrics,
  });
});

jest.mock("@bitwarden/sdk-internal", () => ({
  ...jest.requireActual("@bitwarden/sdk-internal"),
  ipcRequestAuthenticateBiometrics: jest.fn(),
  ipcRequestGetBiometricsStatus: jest.fn(),
  ipcRequestUnlockBiometrics: jest.fn(),
}));

const userId = "bc205928-7552-491a-b4c4-b4a9015cf4e0" as UserId;
const userKey = makeSymmetricCryptoKey<UserKey>();

describe("background browser biometrics service tests", function () {
  let service: BackgroundBrowserBiometricsService;
  let globalStateProvider: FakeGlobalStateProvider;

  const nativeMessagingBackground = mock<NativeMessagingBackground>();
  const logService = mock<LogService>();
  const keyService = mock<KeyService>();
  const biometricStateService = mock<BiometricStateService>();
  const messagingService = mock<MessagingService>();
  const vaultTimeoutSettingsService = mock<VaultTimeoutSettingsService>();
  const mockConfigService = mock<ConfigService>();
  const ipcService = mock<IpcService>();
  const platformUtilsService = mock<PlatformUtilsService>();
  const unlockService = mock<UnlockService>();

  beforeEach(async () => {
    jest.resetAllMocks();
    mockStandaloneLinuxBiometrics = false;
    jest.useFakeTimers();
    // jsdom has no `AbortSignal.timeout`, which the SDK IPC path uses.
    AbortSignal.timeout = jest.fn(() => new AbortController().signal);
    nativeMessagingBackground.connected = true;
    globalStateProvider = new FakeGlobalStateProvider();
    service = new BackgroundBrowserBiometricsService(
      () => nativeMessagingBackground,
      () => mockConfigService,
      logService,
      () => keyService,
      biometricStateService,
      messagingService,
      () => vaultTimeoutSettingsService,
      () => ipcService,
      platformUtilsService,
      globalStateProvider,
    );
    await service.setUnlockService(unlockService);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe("authenticateWithBiometrics", () => {
    it.each([
      [true, true],
      [true, false],
      [false, false],
    ])(
      "returns the native messaging result when isSafari is %s and the SDK IPC flag is %s",
      async (isSafari, biometricsSdkIpcFlag) => {
        platformUtilsService.isSafari.mockReturnValue(isSafari);
        mockConfigService.getFeatureFlag.mockResolvedValue(biometricsSdkIpcFlag);
        nativeMessagingBackground.callCommand.mockResolvedValue({ response: true });

        const result = await service.authenticateWithBiometrics();

        expect(result).toBe(true);
        expect(nativeMessagingBackground.callCommand).toHaveBeenCalledWith({
          command: BiometricsCommands.AuthenticateWithBiometrics,
        });
        expect(ipcRequestAuthenticateBiometrics).not.toHaveBeenCalled();
      },
    );

    it("returns the SDK IPC result when not on Safari and the SDK IPC flag is on", async () => {
      platformUtilsService.isSafari.mockReturnValue(false);
      mockConfigService.getFeatureFlag.mockResolvedValue(true);
      jest.mocked(ipcRequestAuthenticateBiometrics).mockResolvedValue(true);

      const result = await service.authenticateWithBiometrics();

      expect(result).toBe(true);
      expect(ipcRequestAuthenticateBiometrics).toHaveBeenCalled();
      expect(nativeMessagingBackground.callCommand).not.toHaveBeenCalled();
    });
  });

  describe("getBiometricsStatus", () => {
    beforeEach(() => {
      jest.spyOn(BrowserApi, "permissionsGranted").mockResolvedValue(true);
    });

    it.each([
      [true, true],
      [true, false],
      [false, false],
    ])(
      "returns the native messaging status when isSafari is %s and the SDK IPC flag is %s",
      async (isSafari, biometricsSdkIpcFlag) => {
        platformUtilsService.isSafari.mockReturnValue(isSafari);
        mockConfigService.getFeatureFlag.mockResolvedValue(biometricsSdkIpcFlag);
        nativeMessagingBackground.callCommand.mockResolvedValue({
          response: BiometricsStatus.HardwareUnavailable,
        });

        const result = await service.getBiometricsStatus();

        expect(result).toBe(BiometricsStatus.HardwareUnavailable);
        expect(nativeMessagingBackground.callCommand).toHaveBeenCalledWith({
          command: BiometricsCommands.GetBiometricsStatus,
        });
      },
    );

    it("returns Available without native messaging when not on Safari and the SDK IPC flag is on", async () => {
      platformUtilsService.isSafari.mockReturnValue(false);
      mockConfigService.getFeatureFlag.mockResolvedValue(true);

      const result = await service.getBiometricsStatus();

      expect(result).toBe(BiometricsStatus.Available);
      expect(nativeMessagingBackground.callCommand).not.toHaveBeenCalled();
    });
  });

  describe("unlockWithBiometricsForUser", () => {
    it.each([
      [true, true],
      [true, false],
      [false, false],
    ])(
      "unlocks with the native messaging user key when isSafari is %s and the SDK IPC flag is %s",
      async (isSafari, biometricsSdkIpcFlag) => {
        platformUtilsService.isSafari.mockReturnValue(isSafari);
        mockConfigService.getFeatureFlag.mockResolvedValue(biometricsSdkIpcFlag);
        nativeMessagingBackground.callCommand.mockResolvedValue({
          response: true,
          userKeyB64: userKey.keyB64,
        });

        const result = await service.unlockWithBiometricsForUser(userId);

        expect(result).toEqual(userKey);
        expect(nativeMessagingBackground.callCommand).toHaveBeenCalledWith({
          command: BiometricsCommands.UnlockWithBiometricsForUser,
          userId,
        });
        expect(unlockService.unlockWithDecryptedUserKey).toHaveBeenCalledWith(
          userId,
          userKey,
          UnlockMethod.Biometrics,
        );
        expect(biometricStateService.setBiometricUnlockEnabled).toHaveBeenCalledWith(true, userId);
        expect(ipcRequestUnlockBiometrics).not.toHaveBeenCalled();
      },
    );

    it("unlocks with the SDK IPC user key when not on Safari and the SDK IPC flag is on", async () => {
      platformUtilsService.isSafari.mockReturnValue(false);
      mockConfigService.getFeatureFlag.mockResolvedValue(true);
      jest.mocked(ipcRequestUnlockBiometrics).mockResolvedValue({ user_key: userKey.toSdk() });
      keyService.validateUserKey.mockResolvedValue(true);

      const result = await service.unlockWithBiometricsForUser(userId);

      expect(result).toEqual(userKey);
      expect(ipcRequestUnlockBiometrics).toHaveBeenCalled();
      expect(unlockService.unlockWithDecryptedUserKey).toHaveBeenCalledWith(
        userId,
        userKey,
        UnlockMethod.Biometrics,
      );
      expect(biometricStateService.setBiometricUnlockEnabled).toHaveBeenCalledWith(true, userId);
      expect(nativeMessagingBackground.callCommand).not.toHaveBeenCalled();
    });
  });

  describe("getBiometricsStatusForUser", () => {
    it.each([
      [true, true],
      [true, false],
      [false, false],
    ])(
      "returns the native messaging status when isSafari is %s and the SDK IPC flag is %s",
      async (isSafari, biometricsSdkIpcFlag) => {
        platformUtilsService.isSafari.mockReturnValue(isSafari);
        mockConfigService.getFeatureFlag.mockResolvedValue(biometricsSdkIpcFlag);
        nativeMessagingBackground.callCommand.mockResolvedValue({
          response: BiometricsStatus.NotEnabledInConnectedDesktopApp,
        });

        const result = await service.getBiometricsStatusForUser(userId);

        expect(result).toBe(BiometricsStatus.NotEnabledInConnectedDesktopApp);
        expect(nativeMessagingBackground.callCommand).toHaveBeenCalledWith({
          command: BiometricsCommands.GetBiometricsStatusForUser,
          userId,
        });
        expect(ipcRequestGetBiometricsStatus).not.toHaveBeenCalled();
      },
    );

    it("returns the SDK IPC status when not on Safari and the SDK IPC flag is on", async () => {
      platformUtilsService.isSafari.mockReturnValue(false);
      mockConfigService.getFeatureFlag.mockResolvedValue(true);
      jest
        .mocked(ipcRequestGetBiometricsStatus)
        .mockResolvedValue(SdkBiometricsStatus.UnlockNeeded);

      const result = await service.getBiometricsStatusForUser(userId);

      expect(result).toBe(BiometricsStatus.UnlockNeeded);
      expect(nativeMessagingBackground.callCommand).not.toHaveBeenCalled();
    });

    it("returns NotEnabledInConnectedDesktopApp when the desktop app reports NotEnabled over SDK IPC", async () => {
      platformUtilsService.isSafari.mockReturnValue(false);
      mockConfigService.getFeatureFlag.mockResolvedValue(true);
      jest.mocked(ipcRequestGetBiometricsStatus).mockResolvedValue(SdkBiometricsStatus.NotEnabled);

      const result = await service.getBiometricsStatusForUser(userId);

      expect(result).toBe(BiometricsStatus.NotEnabledInConnectedDesktopApp);
    });
  });

  describe("canEnableBiometricUnlock", () => {
    const table: [BiometricsStatus, boolean, boolean][] = [
      // status, already enabled, expected

      // if the setting is not already on, it should only be possible to enable it if biometrics are available
      [BiometricsStatus.Available, false, true],
      [BiometricsStatus.HardwareUnavailable, false, false],
      [BiometricsStatus.NotEnabledInConnectedDesktopApp, false, false],
      [BiometricsStatus.DesktopDisconnected, false, false],

      // if the setting is already on, it should always be possible to disable it
      [BiometricsStatus.Available, true, true],
      [BiometricsStatus.HardwareUnavailable, true, true],
      [BiometricsStatus.NotEnabledInConnectedDesktopApp, true, true],
      [BiometricsStatus.DesktopDisconnected, true, true],
    ];
    test.each(table)(
      "status: %s, already enabled: %s, expected: %s",
      async (status, alreadyEnabled, expected) => {
        service.getBiometricsStatus = jest.fn().mockResolvedValue(status);
        vaultTimeoutSettingsService.isBiometricLockSet.mockResolvedValue(alreadyEnabled);
        const result = await service.canEnableBiometricUnlock();

        expect(result).toBe(expected);
      },
    );
  });

  describe("standalone Linux biometrics", () => {
    let standaloneService: BackgroundBrowserBiometricsService;
    let requestSpy: jest.SpyInstance;

    beforeEach(async () => {
      mockStandaloneLinuxBiometrics = true;
      standaloneService = new BackgroundBrowserBiometricsService(
        () => nativeMessagingBackground,
        () => mockConfigService,
        logService,
        () => keyService,
        biometricStateService,
        messagingService,
        () => vaultTimeoutSettingsService,
        () => ipcService,
        platformUtilsService,
        globalStateProvider,
      );
      await standaloneService.setUnlockService(unlockService);
      biometricStateService.biometricUnlockEnabled$.mockReturnValue(of(true));
      requestSpy = jest.spyOn(StandaloneLinuxBiometrics.prototype, "request");
    });

    it("requires process survival for ephemeral enrollments even when Polkit is temporarily unavailable", async () => {
      requestSpy.mockResolvedValueOnce({
        kind: "status",
        available: false,
        enrolled: true,
        persistent: false,
        keyringLocked: false,
      });
      await expect(standaloneService.needsProcessSurvival(userId)).resolves.toBe(true);

      requestSpy.mockResolvedValueOnce({
        kind: "status",
        available: true,
        enrolled: true,
        persistent: true,
        keyringLocked: false,
      });
      await expect(standaloneService.needsProcessSurvival(userId)).resolves.toBe(false);
    });

    it("retains pending deletion when logout hits a locked keyring and flushes it later", async () => {
      const unenrollSpy = jest
        .spyOn(StandaloneLinuxBiometrics.prototype, "unenroll")
        .mockResolvedValueOnce({ kind: "rejected", reason: "keyring_locked", persistent: true })
        .mockResolvedValueOnce({ kind: "ok", persistent: true });

      await standaloneService.deleteBiometricUnlockKeyForUser(userId);
      expect(unenrollSpy).toHaveBeenCalledTimes(1);

      // Next status check flushes the pending unenroll once the keyring is unlocked
      // and clears the local biometric unlock preference.
      requestSpy.mockResolvedValueOnce({
        kind: "status",
        available: true,
        enrolled: false,
        persistent: true,
        keyringLocked: false,
      });
      await expect(standaloneService.getBiometricsStatusForUser(userId)).resolves.toBe(
        BiometricsStatus.UnlockNeeded,
      );
      expect(unenrollSpy).toHaveBeenCalledTimes(2);
      expect(biometricStateService.setBiometricUnlockEnabled).toHaveBeenCalledWith(false, userId);
    });

    it("sends only one key when two refreshes overlap for the same account", async () => {
      requestSpy.mockResolvedValue({ kind: "ok", persistent: true });

      const results = await Promise.all([
        standaloneService.provisionStandaloneUnlockKey(userId, userKey),
        standaloneService.provisionStandaloneUnlockKey(userId, userKey),
      ]);

      expect(requestSpy).toHaveBeenCalledTimes(1);
      expect(results.filter(Boolean)).toHaveLength(1);
    });

    it("does not restore a vault key if revocation completes during provisionStandaloneUnlockKey", async () => {
      let enabled = true;
      biometricStateService.biometricUnlockEnabled$.mockImplementation(() => of(enabled));
      biometricStateService.setBiometricUnlockEnabled.mockImplementation(async (val) => {
        enabled = val;
      });
      const unenrollSpy = jest
        .spyOn(StandaloneLinuxBiometrics.prototype, "unenroll")
        .mockResolvedValueOnce({ kind: "rejected", reason: "keyring_locked", persistent: true })
        .mockResolvedValueOnce({ kind: "ok", persistent: true });

      // Queue a pending deletion first (simulates logout/disable against locked keyring).
      await standaloneService.deleteBiometricUnlockKeyForUser(userId);
      // Provisioning flushes the pending deletion, which disables the preference before provide.
      await expect(standaloneService.provisionStandaloneUnlockKey(userId, userKey)).resolves.toBe(
        false,
      );
      expect(unenrollSpy).toHaveBeenCalledTimes(2);
      expect(requestSpy).not.toHaveBeenCalled();

      // If revocation arrives while provide is in flight, provision revokes the newly written key.
      enabled = true;
      unenrollSpy.mockResolvedValueOnce({ kind: "ok", persistent: true });
      requestSpy.mockImplementationOnce(async () => {
        enabled = false;
        return { kind: "ok", persistent: true };
      });
      await expect(standaloneService.provisionStandaloneUnlockKey(userId, userKey)).resolves.toBe(
        false,
      );
      expect(unenrollSpy).toHaveBeenLastCalledWith(userId);
    });

    it("records durable cleanup intent before sending provide during enrollment", async () => {
      const pending = globalStateProvider.get(PENDING_STANDALONE_UNENROLL);
      let pendingDuringProvide = false;
      requestSpy
        .mockResolvedValueOnce({ kind: "ok", persistent: true })
        .mockImplementationOnce(async () => {
          pendingDuringProvide = (await firstValueFrom(pending.state$))?.[userId] === true;
          return { kind: "ok", persistent: true };
        });

      await expect(
        standaloneService.changeStandaloneEnrollment(userId, true, async () => userKey),
      ).resolves.toEqual({ ok: true });
      expect(pendingDuringProvide).toBe(true);
      await expect(firstValueFrom(pending.state$)).resolves.toBeNull();
    });

    it("cleans up uncertain provide failures and skips cleanup on pre-write rejections", async () => {
      const unenrollSpy = jest
        .spyOn(StandaloneLinuxBiometrics.prototype, "unenroll")
        .mockResolvedValue({ kind: "ok", persistent: true });

      // Pre-write rejection: no unenroll needed.
      requestSpy
        .mockResolvedValueOnce({ kind: "ok", persistent: true })
        .mockResolvedValueOnce({ kind: "rejected", reason: "keyring_locked", persistent: true });
      await expect(
        standaloneService.changeStandaloneEnrollment(userId, true, async () => userKey),
      ).resolves.toEqual({ ok: false, reason: "keyring_locked" });
      expect(unenrollSpy).not.toHaveBeenCalled();

      // Uncertain failure (disconnect/timeout): must clean up.
      requestSpy
        .mockResolvedValueOnce({ kind: "ok", persistent: true })
        .mockResolvedValueOnce(null);
      await expect(
        standaloneService.changeStandaloneEnrollment(userId, true, async () => userKey),
      ).resolves.toEqual({ ok: false, reason: "unavailable" });
      expect(unenrollSpy).toHaveBeenCalledWith(userId);
    });

    it("surfaces denied and keyring_locked reasons when changing enrollment", async () => {
      requestSpy.mockResolvedValueOnce({ kind: "rejected", reason: "denied" });
      await expect(
        standaloneService.changeStandaloneEnrollment(userId, true, async () => userKey),
      ).resolves.toEqual({ ok: false, reason: "denied" });

      requestSpy
        .mockResolvedValueOnce({ kind: "ok" })
        .mockResolvedValueOnce({ kind: "rejected", reason: "keyring_locked" });
      await expect(
        standaloneService.changeStandaloneEnrollment(userId, true, async () => userKey),
      ).resolves.toEqual({ ok: false, reason: "keyring_locked" });
    });
  });
});
