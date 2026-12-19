/// <reference types="vite/client" />
import "./prose-katex-css.ts";

export async function enhanceMathElements(elements: readonly HTMLElement[]): Promise<void> {
  const katex = (await import("katex")).default;
  for (const el of elements) {
    if (el.isConnected === false || el.dataset.rinMathRendered === "1") continue;
    const expr = el.textContent ?? "";
    const displayMode = el.dataset.rinMath === "block" || el.classList.contains("rin-math-block");
    katex.render(expr, el, {
      displayMode,
      throwOnError: false,
      output: "htmlAndMathml",
    });
    el.dataset.rinMathRendered = "1";
  }
}
