/** @jsxImportSource @openrin/jsx */
import { cx, type SsrNode } from "@openrin/jsx";
import type { ThemeRenderContext } from "./types.ts";

export interface PageSlotFrameProps {
  render: ThemeRenderContext;
  class?: string;
  children?: SsrNode;
}

export function PageSlotFrame({ render, class: className, children }: PageSlotFrameProps): SsrNode {
  const hasLeft = Boolean(render.pageSidebarLeft);
  const hasRight = Boolean(render.pageSidebarRight);
  const hasBefore = Boolean(render.pageBeforeMain);
  const hasAfter = Boolean(render.pageAfterMain);

  const inner: SsrNode =
    hasBefore || hasAfter ? (
      <>
        {hasBefore ? <div class="rin-slot-before-main">{render.pageBeforeMain}</div> : null}
        {children}
        {hasAfter ? <div class="rin-slot-after-main">{render.pageAfterMain}</div> : null}
      </>
    ) : (
      (children ?? null)
    );

  if (!hasLeft && !hasRight) {
    return inner;
  }

  return (
    <div
      class={cx("rin-slot-layout", className)}
      data-has-left={hasLeft ? "true" : undefined}
      data-has-right={hasRight ? "true" : undefined}
    >
      {hasLeft ? (
        <aside class="rin-slot-sidebar rin-slot-sidebar--left">{render.pageSidebarLeft}</aside>
      ) : null}
      <div class="rin-slot-main">{inner}</div>
      {hasRight ? (
        <aside class="rin-slot-sidebar rin-slot-sidebar--right">{render.pageSidebarRight}</aside>
      ) : null}
    </div>
  );
}
