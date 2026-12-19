export const ADMIN_EXT_EN = {
  "adminModules.mod_admin_console": "Admin Console",
  "adminModules.mod_renderer_jsx": "JSX SSR Renderer",
  "adminModules.mod_themes": "Themes & Appearance",
  "adminModules.mod_modules": "Plugin Modules",
  "adminSettings.advancedSection": "Advanced & Security",
  "adminSettings.advancedToggleHint": "Cross-origin access and low-frequency options",
  "adminResource.searchPlaceholder": "Search…",
  "adminResource.allFilter": "All {label}",
  "adminResource.createTitle": "Create {label}",
  "adminResource.editTitle": "Edit {label}",
  "adminResource.deleteButton": "Delete",
  "adminResource.deleteConfirm": "Delete “{name}”? This action cannot be undone.",
  "adminResource.deleteSuccess": "Deleted successfully",
  "adminResource.createSuccess": "Created successfully",
  "adminResource.updateSuccess": "Updated successfully",
  "adminResource.actionDone": "Done",
  "adminResource.emptyState": "No records yet",
  "adminResource.pageInfo": "Page {page} / {total}",
  "adminResource.prevPage": "Previous",
  "adminResource.nextPage": "Next",
  "adminResource.yes": "Yes",
  "adminResource.no": "No",
  "adminResource.advancedOptions": "Advanced options",
} as const;

export type AdminExtKey = keyof typeof ADMIN_EXT_EN;

export default ADMIN_EXT_EN;
