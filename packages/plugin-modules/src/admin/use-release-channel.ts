import { toastApiError, useAdminI18n } from "@openrin/admin-runtime";
import {
  type PluginDeployStatusDTO,
  type ReleaseChannel,
  type ReleaseChannelsDTO,
  SELECTABLE_RELEASE_CHANNELS,
} from "@openrin/contracts";
import { confirmDialog, type RinSegmentedOption, type RinSelectOption, toast } from "@openrin/ui";
import { computed, onMounted, type Ref, ref, watch } from "vue";
import {
  isReleaseChannelValue,
  normalizePinnedSemver,
  RELEASE_CHANNEL_KEYS,
  resolveChannelPreview,
} from "../plugin-deploy/helpers.ts";
import { pluginDeployApi } from "./deploy-api.ts";

export function useReleaseChannel(deps: {
  connected: Ref<boolean>;
  onSaved: (status: PluginDeployStatusDTO) => void;
  onDeployed: (status: PluginDeployStatusDTO) => void;
}) {
  const { t } = useAdminI18n();
  const cached = pluginDeployApi.peekReleaseChannels();
  const info = ref<ReleaseChannelsDTO | null>(cached ?? null);
  const loading = ref(!cached);
  const refreshing = ref(false);
  const action = ref<"save" | "deploy" | null>(null);
  const mode = ref<"channel" | "pinned">("channel");
  const selectedChannel = ref<ReleaseChannel>("release");
  const pinnedVersion = ref("");
  const devWarningOpen = ref(false);
  let draftInitialized = false;

  const syncDraft = (dto: ReleaseChannelsDTO) => {
    draftInitialized = true;
    mode.value = dto.mode;
    const cfg = dto.configuredVersion;
    if (dto.mode === "pinned" && cfg) {
      pinnedVersion.value = cfg;
      return;
    }
    selectedChannel.value = cfg && isReleaseChannelValue(cfg) ? cfg : "release";
    pinnedVersion.value = "";
  };
  if (cached) syncDraft(cached);

  async function load(refresh = false, forceSyncDraft = false) {
    if (refresh) refreshing.value = true;
    try {
      const res = await pluginDeployApi.getReleaseChannels(refresh);
      info.value = res;
      if (!draftInitialized || forceSyncDraft) {
        syncDraft(res);
      }
      if (refresh) {
        toast[res.fetchError ? "error" : "success"](
          res.fetchError
            ? t("adminPlugins.versionFetchError", { error: res.fetchError })
            : t("adminPlugins.versionRefreshedToast"),
        );
      }
    } catch (err) {
      if (refresh) toastApiError(err, t("common.error"));
    } finally {
      loading.value = false;
      refreshing.value = false;
    }
  }

  onMounted(() => void load(false));
  watch(deps.connected, (next, prev) => next && !prev && void load(false, true));

  const normalizedPinned = computed(() => normalizePinnedSemver(pinnedVersion.value));
  const pinnedError = computed(() =>
    mode.value === "pinned" && pinnedVersion.value.trim() && normalizedPinned.value === null
      ? t("adminPlugins.versionPinInvalid")
      : undefined,
  );
  const draftSpec = computed(() =>
    mode.value === "channel" ? selectedChannel.value : normalizedPinned.value || null,
  );
  const preview = computed(() =>
    resolveChannelPreview({
      mode: mode.value,
      selectedChannel: selectedChannel.value,
      pinnedVersion: normalizedPinned.value,
      currentVersion: info.value?.currentVersion ?? "",
      channels: info.value?.channels ?? {},
      fetchError: info.value?.fetchError,
    }),
  );
  const isDirty = computed(() =>
    Boolean(
      info.value &&
        draftSpec.value &&
        draftSpec.value !== (info.value.configuredVersion ?? "release"),
    ),
  );
  const modeOptions = computed<RinSegmentedOption[]>(() => [
    { value: "channel", label: t("adminPlugins.versionModeChannel") },
    { value: "pinned", label: t("adminPlugins.versionModePinned") },
  ]);
  const channelOptions = computed<RinSelectOption[]>(() =>
    SELECTABLE_RELEASE_CHANNELS.map((ch) => {
      const ver = ch === "dev" ? undefined : info.value?.channels[ch];
      const name = t(RELEASE_CHANNEL_KEYS[ch][0]);
      return { value: ch, label: ver ? `${name} · v${ver}` : name };
    }),
  );
  const activeChannelHint = computed(() => t(RELEASE_CHANNEL_KEYS[selectedChannel.value][1]));
  const activeChannelBadge = computed(() => {
    if (mode.value === "channel") {
      if (selectedChannel.value === "dev") return "Dev";
      return t(RELEASE_CHANNEL_KEYS[selectedChannel.value][0]);
    }
    return normalizedPinned.value
      ? `v${normalizedPinned.value}`
      : t("adminPlugins.versionModePinned");
  });
  const busy = computed(() => action.value !== null);
  const canSave = computed(() =>
    Boolean(deps.connected.value && isDirty.value && draftSpec.value && !busy.value),
  );
  const canDeploy = computed(() =>
    Boolean(
      deps.connected.value &&
        draftSpec.value &&
        (preview.value.updateAvailable || preview.value.isSourceChannel || isDirty.value) &&
        !busy.value,
    ),
  );

  async function submit(deploy: boolean) {
    if (!draftSpec.value || !info.value) return;
    const spec = draftSpec.value;
    if (deploy) {
      const resolved =
        spec === "dev" ? undefined : isReleaseChannelValue(spec) ? info.value.channels[spec] : spec;
      const targetLabel = resolved
        ? `v${resolved}`
        : spec === "dev"
          ? t("adminPlugins.channelDevSourceBadge")
          : spec;
      const ok = await confirmDialog({
        title: t("adminPlugins.versionDeployConfirmTitle"),
        description: t("adminPlugins.versionDeployConfirmDesc", {
          current: info.value.currentVersion ? `v${info.value.currentVersion}` : "—",
          target: targetLabel,
        }),
        confirmLabel: t("adminPlugins.versionDeploy"),
        cancelLabel: t("common.cancel"),
      });
      if (!ok) return;
    }
    action.value = deploy ? "deploy" : "save";
    try {
      const res = await pluginDeployApi.updateDeployVersion(spec, deploy);
      info.value = res.releaseChannels;
      syncDraft(res.releaseChannels);
      (deploy ? deps.onDeployed : deps.onSaved)(res.status);
      toast.success(
        deploy
          ? t("adminPlugins.versionDeployedToast")
          : t("adminPlugins.versionSavedToast", { version: spec }),
      );
    } catch (err) {
      toastApiError(err, t("common.error"));
    } finally {
      action.value = null;
    }
  }

  return {
    t,
    info,
    loading,
    refreshing,
    busy,
    deploying: computed(() => action.value === "deploy"),
    mode,
    selectedChannel,
    pinnedVersion,
    pinnedError,
    modeOptions,
    channelOptions,
    activeChannelHint,
    activeChannelBadge,
    effectiveTargetVersion: computed(() => preview.value.targetVersion),
    effectiveUpdateAvailable: computed(() => preview.value.updateAvailable),
    effectiveUpToDate: computed(() => preview.value.upToDate),
    isDevChannel: computed(() => preview.value.isSourceChannel),
    effectiveSpec: computed(() => preview.value.effectiveSpec),
    devWarningOpen,
    canSave,
    canDeploy,
    load: (refresh = false) => load(refresh, false),
    setMode: (v: string) => {
      mode.value = v === "pinned" ? "pinned" : "channel";
    },
    setChannel: (v: string) => {
      if (!isReleaseChannelValue(v)) return;
      if (v === "dev" && selectedChannel.value !== "dev") {
        devWarningOpen.value = true;
        return;
      }
      selectedChannel.value = v;
    },
    confirmDevChannel: () => {
      selectedChannel.value = "dev";
      devWarningOpen.value = false;
    },
    handleSave: () => submit(false),
    handleDeploy: () => submit(true),
  };
}
