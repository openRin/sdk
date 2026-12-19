import { type MaybeRefOrGetter, onBeforeUnmount, ref, toValue, watch } from "vue";

export interface TopbarPublicLinkOverride {
  readonly href: string;
  readonly label: string;
  readonly title?: string;
  readonly icon?: "globe" | "external-link";
}

export const topbarPublicLink = ref<TopbarPublicLinkOverride | null>(null);

let activeOwner: symbol | null = null;

export function setTopbarPublicLink(next: TopbarPublicLinkOverride | null): void {
  activeOwner = null;
  topbarPublicLink.value = next;
}

export function useTopbarPublicLink(
  source: MaybeRefOrGetter<TopbarPublicLinkOverride | null>,
): void {
  const owner = Symbol("topbar-public-link");

  watch(
    () => toValue(source),
    (next) => {
      if (next) {
        activeOwner = owner;
        topbarPublicLink.value = next;
      } else if (activeOwner === owner) {
        activeOwner = null;
        topbarPublicLink.value = null;
      }
    },
    { immediate: true },
  );

  onBeforeUnmount(() => {
    if (activeOwner === owner) {
      activeOwner = null;
      topbarPublicLink.value = null;
    }
  });
}
