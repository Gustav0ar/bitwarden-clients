import { firstValueFrom, map } from "rxjs";

import { AccountService } from "@bitwarden/common/auth/abstractions/account.service";
import { PlatformUtilsService } from "@bitwarden/common/platform/abstractions/platform-utils.service";
import { UserId } from "@bitwarden/common/types/guid";
import { UserKey } from "@bitwarden/common/types/key";
import { BiometricsCommands, BiometricsService, BiometricsStatus } from "@bitwarden/key-management";
// eslint-disable-next-line no-restricted-imports
import { SymmetricCryptoKey } from "@bitwarden/legacy-crypto";

import { BrowserApi } from "../../platform/browser/browser-api";

import {
  refreshStandaloneBiometrics,
  standaloneLinuxBiometrics,
} from "./standalone-linux-biometrics";

export class ForegroundBrowserBiometricsService extends BiometricsService {
  shouldAutopromptNow = true;

  constructor(
    private platformUtilsService: PlatformUtilsService,
    private accountService?: AccountService,
  ) {
    super();
  }

  private async activeUserId(): Promise<UserId | undefined> {
    if (!this.accountService) {
      return undefined;
    }
    return await firstValueFrom(this.accountService.activeAccount$.pipe(map((a) => a?.id)));
  }

  async authenticateWithBiometrics(userId?: UserId): Promise<boolean> {
    let payload: { userId?: UserId } = {};
    if (standaloneLinuxBiometrics) {
      const currentUserId = await this.activeUserId();
      const targetUserId = userId ?? currentUserId;
      if (!targetUserId || (currentUserId != null && targetUserId !== currentUserId)) {
        return false;
      }
      payload = { userId: targetUserId };
    }
    const response = await BrowserApi.sendMessageWithResponse<{
      result: boolean;
      error?: unknown;
    }>(BiometricsCommands.AuthenticateWithBiometrics, payload);
    if (response?.error) {
      throw response.error;
    }
    return response?.result === true;
  }

  async getBiometricsStatus(): Promise<BiometricsStatus> {
    let userId: UserId | undefined;
    if (standaloneLinuxBiometrics && this.accountService) {
      userId = await this.activeUserId();
    }
    const response = await BrowserApi.sendMessageWithResponse<{
      result: BiometricsStatus;
      error: string;
    }>(BiometricsCommands.GetBiometricsStatus, userId ? { userId } : {});
    return response.result;
  }

  async unlockWithBiometricsForUser(userId: UserId): Promise<UserKey | null> {
    const response = await BrowserApi.sendMessageWithResponse<{
      result: UserKey;
      error: string;
    }>(BiometricsCommands.UnlockWithBiometricsForUser, { userId });
    if (!response.result) {
      return null;
    }
    return SymmetricCryptoKey.fromString(response.result.keyB64) as UserKey;
  }

  async getBiometricsStatusForUser(id: UserId): Promise<BiometricsStatus> {
    const response = await BrowserApi.sendMessageWithResponse<{
      result: BiometricsStatus;
      error: string;
    }>(BiometricsCommands.GetBiometricsStatusForUser, { userId: id });
    if (response != null) {
      return response.result;
    } else {
      return BiometricsStatus.DesktopDisconnected;
    }
  }

  async getShouldAutopromptNow(): Promise<boolean> {
    return this.shouldAutopromptNow;
  }
  async setShouldAutopromptNow(value: boolean): Promise<void> {
    this.shouldAutopromptNow = value;
  }

  async canEnableBiometricUnlock(): Promise<boolean> {
    const needsPermissionPrompt =
      !(await BrowserApi.permissionsGranted(["nativeMessaging"])) &&
      !this.platformUtilsService.isSafari();
    return (
      needsPermissionPrompt ||
      (
        await BrowserApi.sendMessageWithResponse<{
          result: boolean;
          error: string;
        }>(BiometricsCommands.CanEnableBiometricUnlock)
      ).result
    );
  }
  async setBiometricProtectedUnlockKeyForUser(
    userId: UserId,
    value: SymmetricCryptoKey,
  ): Promise<void> {
    if (standaloneLinuxBiometrics) {
      // The background reads the unlocked key from state. This message carries only the user ID.
      await BrowserApi.sendMessageWithResponse(refreshStandaloneBiometrics, { userId });
    }
  }

  async enrollPersistent(userId: UserId, key: SymmetricCryptoKey): Promise<void> {}
  async hasPersistentKey(userId: UserId): Promise<boolean> {
    return false;
  }
  async deleteBiometricUnlockKeyForUser(userId: UserId): Promise<void> {}
}
