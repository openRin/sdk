export type IslandLoader = (el: HTMLElement, props: never) => Promise<void>;

export function bootIslands(
  bundledIslands: Record<string, IslandLoader>,
  extraTriggerSelector?: string,
): void {
  const islands: Record<string, IslandLoader> = { ...bundledIslands };

  async function mount(el: HTMLElement) {
    const name = el.dataset.rinIsland;
    if (!name || el.hasAttribute("data-rin-mounted") || !Object.hasOwn(islands, name)) return;

    const props = JSON.parse(el.dataset.props ?? "{}") as never;
    el.dataset.rinMounted = "1";
    await islands[name]!(el, props);
  }

  const observer =
    typeof IntersectionObserver === "undefined"
      ? null
      : new IntersectionObserver(
          (entries, obs) => {
            for (const entry of entries) {
              if (!entry.isIntersecting) continue;
              obs.unobserve(entry.target);
              void mount(entry.target as HTMLElement);
            }
          },
          { rootMargin: "200px" },
        );

  for (const el of document.querySelectorAll<HTMLElement>(
    "[data-rin-island]:not([data-rin-mounted])",
  )) {
    if (el.dataset.hydrate === "visible" && observer) {
      observer.observe(el);
    } else if (el.dataset.hydrate === "idle") {
      if (typeof requestIdleCallback === "function") requestIdleCallback(() => mount(el));
      else setTimeout(() => mount(el), 1);
    } else {
      void mount(el);
    }
  }

  const selector = extraTriggerSelector
    ? `[data-rin-island-trigger], ${extraTriggerSelector}`
    : "[data-rin-island-trigger]";

  document.addEventListener("click", (event) => {
    const target = event.target as HTMLElement | null;
    const trigger = target?.closest<HTMLElement>(selector);
    if (!trigger) return;
    const islandName = trigger.dataset.rinIslandTrigger;
    if (!islandName) return;
    const islandEl = document.querySelector<HTMLElement>(
      `[data-rin-island="${CSS.escape(islandName)}"]:not([data-rin-mounted])`,
    );
    if (!islandEl) return;
    observer?.unobserve(islandEl);
    void mount(islandEl).then(() => {
      trigger.click();
    });
  });
}
