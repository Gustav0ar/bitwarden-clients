// Browser popup proxy that defers loading @microsoft/signalr until login-with-device runs.
export class AnonymousHubService {
  constructor(environmentService, authRequestService, platformUtilsService) {
    this.environmentService = environmentService;
    this.authRequestService = authRequestService;
    this.platformUtilsService = platformUtilsService;
    this.inner = undefined;
  }

  async createHubConnection(token) {
    if (!this.inner) {
      const { AnonymousHubService: RealAnonymousHubService } =
        await import("../../../libs/common/src/auth/services/anonymous-hub.service");
      this.inner = new RealAnonymousHubService(
        this.environmentService,
        this.authRequestService,
        this.platformUtilsService,
      );
    }

    await this.inner.createHubConnection(token);
  }

  async stopHubConnection() {
    await this.inner?.stopHubConnection();
  }
}
