import type { SupportedLocale } from "@openrin/contracts";
import type { Disposer } from "@openrin/plugin-kernel";

export function createAdminMessageStore(onChange: () => void) {
  const messagesMap = new Map<string, Map<string, Record<string, string>>>();
  let msgIdSeq = 0;

  const addMessages = (locale: string, messages: Record<string, unknown>): Disposer => {
    const bucketId = `msg_${++msgIdSeq}`;
    const stringMessages: Record<string, string> = {};
    const flatten = (obj: Record<string, unknown>, prefix: string) => {
      for (const [k, v] of Object.entries(obj)) {
        const fullKey = prefix ? `${prefix}.${k}` : k;
        if (typeof v === "string") {
          stringMessages[fullKey] = v;
        } else if (v && typeof v === "object" && !Array.isArray(v)) {
          flatten(v as Record<string, unknown>, fullKey);
        }
      }
    };
    flatten(messages, "");
    let byLocale = messagesMap.get(locale);
    if (!byLocale) {
      byLocale = new Map();
      messagesMap.set(locale, byLocale);
    }
    byLocale.set(bucketId, stringMessages);
    onChange();

    return () => {
      const cur = messagesMap.get(locale);
      if (!cur?.delete(bucketId)) return;
      if (cur.size === 0) messagesMap.delete(locale);
      onChange();
    };
  };

  const lookupMessage = (locale: SupportedLocale, key: string): string | undefined => {
    const byLocale = messagesMap.get(locale);
    if (byLocale) {
      for (const dict of byLocale.values()) {
        if (key in dict) return dict[key];
      }
    }
    if (locale !== "en") {
      const enDicts = messagesMap.get("en");
      if (enDicts) {
        for (const dict of enDicts.values()) {
          if (key in dict) return dict[key];
        }
      }
    }
    return undefined;
  };

  return { addMessages, lookupMessage };
}
