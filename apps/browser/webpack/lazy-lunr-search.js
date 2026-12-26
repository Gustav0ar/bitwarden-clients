// Browser popup proxy that defers loading lunr until an advanced `>` query runs.
export class LunrSearchService {
  constructor(logService) {
    this.logService = logService;
    this.innerPromise = undefined;
  }

  async searchCiphers(userId, organizationId, query, ciphers) {
    this.innerPromise ??=
      import("../../../libs/common/src/vault/services/lunr-search.service").then(
        ({ LunrSearchService: Real }) => new Real(this.logService),
      );
    return (await this.innerPromise).searchCiphers(userId, organizationId, query, ciphers);
  }
}
