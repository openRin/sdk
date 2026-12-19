export interface AdminChunkGroupRule {
  readonly name: string;
  readonly priority: number;
  readonly test: RegExp | ((id: string) => boolean);
}

const LOCALE_KEYS = ["zh-CN", "zh-TW", "en", "ja"] as const;

export function isAdminPluginsBootModule(id: string): boolean {
  return /(?:[\\/]plugins[\\/][^\\/]+[\\/]src[\\/]admin\.ts|[\\/]@openrin[\\/]plugin-[^\\/]+[\\/]admin\.js|[\\/]i18n[\\/]admin-async\.(?:ts|js))$/.test(
    id,
  );
}

export function createAdminCodeSplittingGroups(): AdminChunkGroupRule[] {
  const localeGroups: AdminChunkGroupRule[] = LOCALE_KEYS.map((loc) => ({
    name: `admin-locale-${loc}`,
    priority: 15,
    test: new RegExp(`[\\\\/](?:dictionaries|errors)[\\\\/]${loc}(?:[\\\\/]|\\.(?:ts|js)$)`),
  }));

  return [
    {
      name: "admin-ui",
      priority: 30,
      test: /[\\/]@openrin[\\/](?:ui|admin-ui)[\\/]/,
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
    ...localeGroups,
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
