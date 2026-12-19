export const RELEASE_CHANNELS = ["release", "rc", "alpha", "nightly", "dev"] as const;
export type ReleaseChannel = (typeof RELEASE_CHANNELS)[number];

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
