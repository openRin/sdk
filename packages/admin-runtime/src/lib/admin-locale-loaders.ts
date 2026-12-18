import type { SupportedLocale } from "@openrin/contracts";
import type { Disposer } from "@openrin/plugin-kernel";
import type { AdminLocaleLoader } from "@openrin/plugin-kernel/admin";

interface LocaleLoaderEntry {
  readonly loader: AdminLocaleLoader;
  disposed: boolean;
  readonly loadedLocales: Set<string>;
  readonly inFlight: Map<string, Promise<void>>;
  readonly disposers: Disposer[];
}

export function createAdminLocaleLoaderManager(
  addMessages: (locale: string, messages: Record<string, unknown>) => Disposer,
  getCurrentLocale: () => SupportedLocale,
) {
  const entries = new Set<LocaleLoaderEntry>();

  const runLoaderForLocale = (entry: LocaleLoaderEntry, locale: string): Promise<void> => {
    if (entry.disposed || entry.loadedLocales.has(locale)) {
      return Promise.resolve();
    }
    const existing = entry.inFlight.get(locale);
    if (existing) return existing;

    const task = Promise.resolve()
      .then(() => entry.loader(locale))
      .then((dict) => {
        if (entry.disposed) return;
        if (dict && typeof dict === "object") {
          entry.disposers.push(addMessages(locale, dict));
        }
        entry.loadedLocales.add(locale);
      })
      .finally(() => {
        entry.inFlight.delete(locale);
      });

    entry.inFlight.set(locale, task);
    return task;
  };

  return {
    addLocaleLoader(loader: AdminLocaleLoader): Disposer {
      const entry: LocaleLoaderEntry = {
        loader,
        disposed: false,
        loadedLocales: new Set(),
        inFlight: new Map(),
        disposers: [],
      };
      entries.add(entry);

      void runLoaderForLocale(entry, getCurrentLocale()).catch((err) => {
        console.error("[admin-runtime] locale loader failed:", err);
      });

      return () => {
        if (entry.disposed) return;
        entry.disposed = true;
        entries.delete(entry);
        entry.inFlight.clear();
        entry.loadedLocales.clear();
        for (const dispose of entry.disposers.splice(0)) {
          dispose();
        }
      };
    },

    async ensureLoaded(locale: SupportedLocale): Promise<void> {
      const snapshot = [...entries];
      if (snapshot.length === 0) return;
      await Promise.all(
        snapshot.map((entry) =>
          runLoaderForLocale(entry, locale).catch((err) => {
            console.error(`[admin-runtime] locale loader failed for "${locale}":`, err);
          }),
        ),
      );
    },
  };
}
