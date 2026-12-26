import { Jsonify } from "type-fest";

import { LoginUriView as SdkLoginUriView } from "@bitwarden/sdk-internal";

import { punycodeToUnicode } from "../../../autofill/utils/punycode";
import { UriMatchStrategy, UriMatchStrategySetting } from "../../../models/domain/domain-service";
import { View } from "../../../models/view/view";
import { SafeUrls, UrlType } from "../../../platform/misc/safe-urls";
import { Utils } from "../../../platform/misc/utils";
import { LoginUri } from "../domain/login-uri";

/**
 * Ranks how specifically a saved URI matched a target URL so URL filtering can prefer
 * exact host matches over broader base-domain fallbacks.
 */
export const UriMatchSpecificity = {
  None: 0,
  Domain: 1,
  Hostname: 2,
  Host: 3,
} as const;

export type UriMatchSpecificityLevel =
  (typeof UriMatchSpecificity)[keyof typeof UriMatchSpecificity];

/**
 * Extracts normalized lowercase `{ host, hostname }` for specificity comparisons, treating
 * `www.<domain>` and `<domain>` as the same host and preserving non-default ports.
 */
function parseNormalizedHostParts(uriString: string): { host: string; hostname: string } | null {
  if (Utils.isNullOrWhitespace(uriString)) {
    return null;
  }

  const trimmed = uriString.trim();
  // `Utils.getUrl` requires a scheme or a dot, so bare `localhost[:port]` needs a scheme first.
  const withScheme =
    !trimmed.includes("://") && /^localhost(?::\d+)?(?:[/?#]|$)/i.test(trimmed)
      ? `http://${trimmed}`
      : trimmed;

  const parsed = Utils.getUrl(withScheme);
  if (!parsed || !parsed.hostname) {
    return null;
  }

  let hostname = parsed.hostname.toLowerCase().replace(/\.+$/, "");
  const domain = hostname.startsWith("www.") ? Utils.getDomain(withScheme) : null;
  if (domain) {
    const normalizedDomain =
      Utils.getUrl(`http://${domain}`)?.hostname.toLowerCase().replace(/\.+$/, "") ??
      domain.toLowerCase();
    if (hostname === `www.${normalizedDomain}`) {
      hostname = normalizedDomain;
    }
  }

  const host = parsed.port ? `${hostname}:${parsed.port}` : hostname;
  return { host, hostname };
}

/** Prepare one target per lookup without adding domains to the caller's set. */
export class UriMatchTarget {
  private readonly domains = new Set<string>();
  private rawHost?: string | null;
  private normalizedHost?: ReturnType<typeof parseNormalizedHostParts>;

  constructor(
    readonly uri: string,
    equivalentDomains: ReadonlySet<string>,
    readonly defaultMatch: UriMatchStrategySetting = UriMatchStrategy.Domain,
    readonly overrideNever?: true,
  ) {
    for (const domain of [...equivalentDomains, Utils.getDomain(uri)]) {
      if (domain != null) {
        this.domains.add(punycodeToUnicode(domain));
      }
    }
  }

  get host() {
    if (this.rawHost === undefined) {
      this.rawHost = Utils.getHost(this.uri);
    }
    return this.rawHost;
  }

  get hostParts() {
    if (this.normalizedHost === undefined) {
      this.normalizedHost = parseNormalizedHostParts(this.uri);
    }
    return this.normalizedHost;
  }

  matchesDomain(domain: string | undefined): boolean {
    if (!domain) {
      return false;
    }
    // ASCII domains without a punycode label need no decoding.
    const normalized = /xn--/i.test(domain) ? punycodeToUnicode(domain) : domain;
    return this.domains.has(normalized) && !Utils.DomainMatchBlacklist.get(domain)?.has(this.host);
  }
}

export class LoginUriView implements View {
  match?: UriMatchStrategySetting;

  private _uri?: string;
  private _domain?: string;
  private _hostname?: string;
  private _host?: string;
  private _canLaunch?: boolean;

  constructor(u?: LoginUri) {
    if (!u) {
      return;
    }

    this.match = u.match;
  }

  get uri(): string | undefined {
    return this._uri;
  }
  set uri(value: string | undefined) {
    this._uri = value;
    this._domain = undefined;
    this._hostname = undefined;
    this._host = undefined;
    this._canLaunch = undefined;
  }

  get domain(): string | undefined {
    if (this._domain == null && this.uri != null) {
      this._domain = Utils.getDomain(this.uri);
      if (this._domain === "") {
        this._domain = undefined;
      }
    }

    return this._domain;
  }

  get hostname(): string | undefined {
    if (this.match === UriMatchStrategy.RegularExpression) {
      return undefined;
    }
    if (this._hostname == null && this.uri != null) {
      this._hostname = Utils.getHostname(this.uri);
      if (this._hostname === "") {
        this._hostname = undefined;
      }
    }

    return this._hostname;
  }

  get host(): string | undefined {
    if (this.match === UriMatchStrategy.RegularExpression) {
      return undefined;
    }
    if (this._host == null && this.uri != null) {
      this._host = Utils.getHost(this.uri);
      if (this._host === "") {
        this._host = undefined;
      }
    }

    return this._host;
  }

  get hostnameOrUri(): string | undefined {
    return this.hostname != null ? this.hostname : this.uri;
  }

  get hostOrUri(): string | undefined {
    return this.host != null ? this.host : this.uri;
  }

  get isWebsite(): boolean {
    return (
      this.uri != null &&
      (this.uri.indexOf("http://") === 0 ||
        this.uri.indexOf("https://") === 0 ||
        (this.uri.indexOf("://") < 0 && !Utils.isNullOrWhitespace(Utils.getDomain(this.uri))))
    );
  }

  get canLaunch(): boolean {
    if (this._canLaunch != null) {
      return this._canLaunch;
    }
    if (this.uri != null && this.match !== UriMatchStrategy.RegularExpression) {
      this._canLaunch = SafeUrls.canLaunch(this.launchUri, UrlType.CipherUri);
    } else {
      this._canLaunch = false;
    }
    return this._canLaunch;
  }

  get launchUri(): string | undefined {
    if (this.uri == null) {
      return undefined;
    }
    return this.uri.indexOf("://") < 0 && !Utils.isNullOrWhitespace(Utils.getDomain(this.uri))
      ? "http://" + this.uri
      : this.uri;
  }

  static fromJSON(obj: Partial<Jsonify<LoginUriView>>): LoginUriView {
    return Object.assign(new LoginUriView(), obj);
  }

  /**
   * Converts a LoginUriView object from the SDK to a LoginUriView object.
   */
  static fromSdkLoginUriView(obj: SdkLoginUriView): LoginUriView | undefined {
    if (obj == null) {
      return undefined;
    }

    const view = new LoginUriView();
    view.uri = obj.uri;
    view.match = obj.match;

    return view;
  }

  /** Converts a LoginUriView object to an SDK LoginUriView object. */
  toSdkLoginUriView(): SdkLoginUriView {
    return {
      uri: this.uri ?? undefined,
      match: this.match ?? undefined,
      uriChecksum: undefined, // SDK handles uri checksum generation internally
    };
  }

  matchesUri(
    targetUri: string,
    equivalentDomains: Set<string>,
    defaultUriMatch?: UriMatchStrategySetting,
    /** When present, will override the match strategy for the cipher if it is `Never` with `Domain` */
    overrideNeverMatchStrategy?: true,
  ): boolean {
    const target = new UriMatchTarget(
      targetUri,
      equivalentDomains,
      defaultUriMatch,
      overrideNeverMatchStrategy,
    );
    return this.getMatchSpecificity(target) !== UriMatchSpecificity.None;
  }

  getMatchSpecificity(target: UriMatchTarget): UriMatchSpecificityLevel {
    const { uri: targetUri, defaultMatch } = target;
    if (!this.uri || !targetUri) {
      return UriMatchSpecificity.None;
    }

    let matchType = this.match ?? defaultMatch ?? UriMatchStrategy.Domain;
    if (target.overrideNever && matchType === UriMatchStrategy.Never) {
      matchType = UriMatchStrategy.Domain;
    }

    switch (matchType) {
      case UriMatchStrategy.Domain: {
        if (!target.matchesDomain(this.domain)) {
          return UriMatchSpecificity.None;
        }
        // Respect an explicit per-URI Base Domain widening override when the global default is stricter.
        if (
          this.match === UriMatchStrategy.Domain &&
          defaultMatch != null &&
          defaultMatch !== UriMatchStrategy.Domain &&
          defaultMatch !== UriMatchStrategy.Never
        ) {
          return UriMatchSpecificity.Host;
        }
        const targetParts = target.hostParts;
        const uriParts = parseNormalizedHostParts(this.uri);
        if (targetParts && uriParts) {
          if (targetParts.host === uriParts.host) {
            return UriMatchSpecificity.Host;
          }
          if (targetParts.hostname === uriParts.hostname) {
            return UriMatchSpecificity.Hostname;
          }
        }
        return UriMatchSpecificity.Domain;
      }
      case UriMatchStrategy.Host: {
        return target.host != null && target.host === this.host
          ? UriMatchSpecificity.Host
          : UriMatchSpecificity.None;
      }
      case UriMatchStrategy.Exact:
        return targetUri === this.uri ? UriMatchSpecificity.Host : UriMatchSpecificity.None;
      case UriMatchStrategy.StartsWith:
        return targetUri.startsWith(this.uri) ? UriMatchSpecificity.Host : UriMatchSpecificity.None;
      case UriMatchStrategy.RegularExpression:
        try {
          const regex = new RegExp(this.uri, "i");
          return regex.test(targetUri) ? UriMatchSpecificity.Host : UriMatchSpecificity.None;
        } catch {
          return UriMatchSpecificity.None;
        }
      default:
        return UriMatchSpecificity.None;
    }
  }
}
