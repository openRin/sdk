<script setup lang="ts">
export type RinBadgeTone = "default" | "accent" | "muted" | "success" | "warning" | "danger";
export type RinBadgeVariant = "badge" | "dot" | "counter";

export interface RinBadgeProps {
  tone?: RinBadgeTone;
  variant?: RinBadgeVariant;
  dot?: boolean;
}

const props = withDefaults(defineProps<RinBadgeProps>(), {
  tone: "default",
  variant: "badge",
  dot: undefined,
});
</script>

<template>
  <span
    class="rin-badge"
    :data-tone="props.tone"
    :data-variant="props.variant !== 'badge' ? props.variant : undefined"
    :data-dot="props.dot !== undefined ? String(props.dot) : undefined"
  >
    <slot />
  </span>
</template>
