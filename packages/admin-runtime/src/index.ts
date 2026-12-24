export {
  type UseBatchSelectionOptions,
  useBatchSelection,
} from "./composables/useBatchSelection.ts";
export { type UseCachedListOptions, useCachedList } from "./composables/useCachedList.ts";
export { usePolling } from "./composables/usePolling.ts";
export {
  type AdminMediaService,
  type AdminNavItem,
  type AdminPluginDefinition,
  adminNavItems,
  adminRootComponents,
  attachAdminRouter,
  createAdminPluginHost,
  ensureAdminPluginLocalesLoaded,
  getAdminPluginHost,
  getAdminSlotItems,
  initAdminPluginHost,
  lookupAdminPluginMessage,
  peekAdminPluginHost,
  type RegisteredAdminNavItem,
  type RegisteredAdminSlotItem,
  reconcileAdminPlugins,
} from "./lib/admin-kernel.ts";
export {
  ADMIN_CONSOLE_PLUGIN_ID,
  type AdminMenuItemOrigin,
  type AdminNavGroupCandidate,
  type AdminSidebarRenderGroup,
  buildAdminSidebarGroups,
  buildDefaultAdminNavGroups,
  classifyAdminNavOrigin,
  cloneAdminMenu,
  isCoreAdminPluginId,
  isLockedAdminMenuItem,
  resolveAdminMenuGroupLabel,
  resolveDefaultAdminMenuOrder,
} from "./lib/admin-menu.ts";
export {
  type AvatarUploader,
  appendImageUploadMetadata,
  getRegisteredAvatarUploader,
  registerAvatarUploader,
  uploadAvatarToDefaultAssets,
  useAvatarUpload,
  useImageUpload,
} from "./lib/avatar-upload.ts";
export {
  adminBootstrapState,
  loadAdminBootstrap,
  patchAdminBootstrapSite,
  resetAdminBootstrap,
} from "./lib/bootstrap.ts";
export {
  type CacheFetchResult,
  cachedFetch,
  clearCache,
  invalidateCache,
  patchCache,
  patchCacheByPrefix,
  peekCache,
  setCache,
} from "./lib/cache.ts";
export { coreApi } from "./lib/core-api.ts";
export { syncDocumentFavicon } from "./lib/favicon.ts";
export {
  ApiClientError,
  apiRequest,
  apiRequestWithMeta,
  CONFIG_TTL_MS,
  cachedGet,
  LIST_TTL_MS,
  mutateJson,
  onApiResponse,
} from "./lib/http.ts";
export {
  type AdminTranslateFn,
  type AdminTranslationKey,
  ensureAdminLocaleLoaded,
  getAdminLocale,
  setAdminLocale,
  useAdminI18n,
} from "./lib/i18n.ts";
export {
  type CompressedMediaResult,
  compressBlobToVariants,
  compressUrlToVariants,
} from "./lib/image-compressor.ts";
export {
  hasLoadedModuleStates,
  isModuleEnabled,
  moduleStates,
  setModuleStates,
} from "./lib/modules.ts";
export {
  type AdminPluginMetaInfo,
  ensureAdminPluginMetaLoaded,
  getPluginSettingsSlotId,
  hasLoadedPluginMeta,
  pluginRuntimeRecords,
  resetAdminPluginMeta,
  resolveAdminPluginMeta,
  setAdminPluginRuntimeList,
} from "./lib/plugin-meta.ts";
export { adminResourceApi } from "./lib/resource-api.ts";
export {
  clearSession,
  ensureCurrentUser,
  ensureSetupStatus,
  hasAdminPermission,
  hasAnyAdminPermission,
  markInitialized,
  sessionState,
  setSessionUser,
} from "./lib/session.ts";
export {
  applySettingsToForm,
  buildSettingsUpdatePayload,
  commitSettingsSecrets,
  createDefaultSettingsForm,
  ensureSettingsSection,
  hasSettingsFormChanges,
  recordSettingsBaseline,
  type SettingsFormState,
  snapshotSettingsForm,
} from "./lib/settings-form.ts";
export {
  applyPendingMigrations,
  checkPendingMigrations,
  migrationState,
  refreshSystemNotices,
  resetSystemNoticesForTest,
} from "./lib/system-notices.ts";
export {
  acquireTaskLivePolling,
  cancelTask,
  clearTaskHistory,
  clearTasksState,
  dismissTaskFailure,
  formatRemainingSeconds,
  getTaskById,
  getTaskRetentionPolicy,
  hasActiveTaskActivity,
  hasOverlayContent,
  isTaskFailureDismissed,
  listTasks,
  refreshTaskSummary,
  resetTasksStateForTest,
  retryTask,
  runTaskNow,
  taskNowMs,
  taskSummaryState,
  triggerCacheNoticeAction,
  updateTaskRetentionPolicy,
  visibleRecentFailures,
} from "./lib/tasks.ts";
export {
  setTopbarPublicLink,
  type TopbarPublicLinkOverride,
  topbarPublicLink,
  useTopbarPublicLink,
} from "./lib/topbar-link.ts";
export {
  copyWithToast,
  type FormatIsoOptions,
  formatIsoDate,
  formatIsoDateTime,
  getApiErrorMessage,
  toastApiError,
} from "./lib/ui-utils.ts";
