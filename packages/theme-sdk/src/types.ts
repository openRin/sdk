import type {
  ModuleStateMap,
  SiteAvatarVariants,
  SiteFaviconVariants,
  SupportedLocale,
  ThemeMetadata,
  ThemeSettingValues,
} from "@openrin/contracts/lite";
import type { TranslateFn } from "@openrin/i18n/async";
import type { SsrNode } from "@openrin/jsx";

export type { SsrNode };

export interface ThemeNavItem {
  label: string;
  href: string;
  active?: boolean;
  external?: boolean;
  readonly folded?: boolean;
  readonly children?: readonly ThemeNavItem[];
  readonly iconSvg?: string;
  readonly iconUrl?: string;
  readonly activeIconSvg?: string;
  readonly activeIconUrl?: string;
  readonly iconOnly?: boolean;
  readonly tooltip?: string;
}

export interface ThemeLocaleLink {
  locale: SupportedLocale;
  label: string;
  href: string;
  active: boolean;
}

export interface ThemeSiteViewModel {
  siteName: string;
  siteDescription: string;
  siteAvatar: string;
  siteAvatarVariants?: SiteAvatarVariants;
  siteFavicon?: string;
  siteFaviconVariants?: SiteFaviconVariants;
  footerHtml?: string;
  blurhashEnabled?: boolean;
  turnstileSiteKey?: string;
  initialized: boolean;
  embeddedAdminEnabled: boolean;
  appVersion?: string;
  locale: SupportedLocale;
  defaultLocale: SupportedLocale;
  enabledLocales: SupportedLocale[];
  timezone?: string;
  localeLinks: ThemeLocaleLink[];
  navItems: ThemeNavItem[];
  modules: ModuleStateMap;
  themeSettings: ThemeSettingValues;
  publicSettings?: Readonly<Record<string, unknown>>;
  t: TranslateFn;
}

export interface NotFoundPageViewModel {
  site: ThemeSiteViewModel;
  path: string;
}

export interface ThemeRenderContext {
  origin: string;
  pathname: string;
  headAssets?: SsrNode;
  bodyEndAssets?: SsrNode;
  headExtra?: SsrNode;
  pageBanner?: SsrNode;
  pageBeforeMain?: SsrNode;
  pageSidebarLeft?: SsrNode;
  pageSidebarRight?: SsrNode;
  pageAfterMain?: SsrNode;
  footerExtra?: SsrNode;
  bodyEndExtra?: SsrNode;
}

export interface ThemeBaseSlots {
  headerActions?: SsrNode;
  extra?: Record<string, SsrNode>;
}

export interface ThemeContentSlots extends ThemeBaseSlots {
  readonly beforeContent?: SsrNode;
  readonly afterProse?: SsrNode;
  readonly afterContent?: SsrNode;
}

export interface ThemePageProps<TModel, TSlots = ThemeBaseSlots> {
  model: TModel;
  slots: TSlots;
  render: ThemeRenderContext;
}

export type ThemePageComponent<TModel, TSlots = ThemeBaseSlots> = (
  props: ThemePageProps<TModel, TSlots>,
) => SsrNode;

export interface RinThemeAssets {
  stylesheets?: readonly string[];
}

export interface ThemeLayoutProps {
  site: ThemeSiteViewModel;
  render: ThemeRenderContext;
  headerActions?: SsrNode;
  title?: string;
  description?: string;
  ogImage?: string;
  ogType?: "website" | "article";
  hasMath?: boolean;
  wideLayout?: boolean;
  children?: SsrNode;
}

export interface RinTheme extends ThemeMetadata {
  assets?: RinThemeAssets;
  Layout: (props: ThemeLayoutProps) => SsrNode;
  pages: {
    NotFound: ThemePageComponent<NotFoundPageViewModel>;
    // biome-ignore lint/suspicious/noExplicitAny: generic page registry allows arbitrary theme page models
    [pageKey: string]: ThemePageComponent<any, any> | undefined;
  };
}
