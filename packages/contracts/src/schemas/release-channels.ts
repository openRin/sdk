export const RELEASE_CHANNELS = ["release", "rc", "alpha", "nightly", "dev"] as const;
export type ReleaseChannel = (typeof RELEASE_CHANNELS)[number];

/**
 * Primary channels exposed in new UI selectors.
 * Legacy `rc` and `alpha` remain in `RELEASE_CHANNELS` for backward compatibility
 * and are kept monotonically aligned with `release` on npm.
 */
export const SELECTABLE_RELEASE_CHANNELS = ["release", "nightly", "dev"] as const;
export type SelectableReleaseChannel = (typeof SELECTABLE_RELEASE_CHANNELS)[number];

export interface BuildInfoDTO {
  sdkVersion: string;
  appVersion: string;
  releasePackage: string;
  releaseChannel?: string | null;
  commitSha?: string | null;
  builtAt?: string;
}

export interface ReleaseChannelsDTO {
  currentVersion: string;
  sdkVersion: string;
  releasePackage: string;
  configuredVersion: string | null;
  mode: "channel" | "pinned";
  channels: Partial<Record<ReleaseChannel, string>>;
  targetVersion: string | null;
  updateAvailable: boolean;
  checkedAt: string;
  fetchError?: string | null;
}
