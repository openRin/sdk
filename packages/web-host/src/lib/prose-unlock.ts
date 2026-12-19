export interface ProseUnlockDocument {
  addEventListener: (type: "rin:prose-unlocked", listener: () => void) => void;
}

const boundUnlockDocs = new WeakSet<object>();

export function bindProseUnlockListener(doc: ProseUnlockDocument, onUnlock: () => void): boolean {
  if (typeof doc.addEventListener !== "function") return false;
  if (boundUnlockDocs.has(doc)) return false;
  boundUnlockDocs.add(doc);
  doc.addEventListener("rin:prose-unlocked", () => {
    onUnlock();
  });
  return true;
}
