export interface AdminChunkGroupRule {
  readonly name: string;
  readonly priority: number;
  readonly test: RegExp | ((id: string) => boolean);
}

const LOCALE_KEYS = ["zh-CN", "zh-TW", "en", "ja"] as const;

export function isAdminPluginsBootModule(id: string): boolean {
  return /(?:[\\/]plugins[\\/][^\\/]+[\\/]src[\\/]admin\.ts|[\\/]@openrin[\\/]plugin-[^\\/]+(?:[\\/](?:src|dist))?[\\/]admin\.(?:ts|js)|[\\/]node_modules[\\/].+[\\/]src[\\/]admin\.ts|[\\/]i18n[\\/]admin-async\.(?:ts|js))$/.test(
    id,
  );
}

export function isAdminUiOrRuntimeHelperModule(id: string): boolean {
  return /(?:[\\/]@openrin[\\/](?:ui|admin-ui)[\\/]|[\\/]@openrin[\\/]admin-runtime[\\/](?!i18n[\\/]dictionaries[\\/])|[\\/]admin-runtime[\\/](?:src|dist)[\\/](?!i18n[\\/]dictionaries[\\/])|rolldown[:\\/]runtime|rolldown-runtime|plugin-vue:export-helper|_plugin-vue_export-helper)/.test(
    id,
  );
}

export function createAdminCodeSplittingGroups(): AdminChunkGroupRule[] {
  const localeGroups: AdminChunkGroupRule[] = LOCALE_KEYS.map((loc) => ({
    name: `admin-locale-${loc}`,
    priority: 35,
    test: new RegExp(
      `(?:[\\\\/](?:dictionaries|errors)[\\\\/]${loc}(?:[\\\\/]|\\.(?:ts|js)$)|[\\\\/](?:@openrin[\\\\/]plugin-[^\\\\/]+(?:[\\\\/]dist)?|dist)[\\\\/]${loc}-[A-Za-z0-9_-]+\\.js$)`,
    ),
  }));

  return [
    ...localeGroups,
    {
      name: "admin-ui",
      priority: 30,
      test: isAdminUiOrRuntimeHelperModule,
    },
    {
      name: "admin-icons",
      priority: 25,
      test: /[\\/]node_modules[\\/]lucide-vue-next[\\/]/,
    },
    {
      name: "admin-plugins-boot",
      priority: 20,
      test: isAdminPluginsBootModule,
    },
  ];
}

export function matchAdminChunkGroup(id: string): string | null {
  const sorted = createAdminCodeSplittingGroups().sort((a, b) => b.priority - a.priority);
  for (const group of sorted) {
    const matched = typeof group.test === "function" ? group.test(id) : group.test.test(id);
    if (matched) return group.name;
  }
  return null;
}
