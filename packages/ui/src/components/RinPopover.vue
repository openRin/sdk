<script setup lang="ts">
import { computed, ref } from "vue";
import { useDismissableLayer } from "../composables/useDismissableLayer.ts";
import { useFloatingPosition } from "../composables/useFloatingPosition.ts";

const props = withDefaults(
  defineProps<{
    open?: boolean;
    align?: "start" | "center" | "end";
    sideOffset?: number;
    contentClass?: string;
    backdrop?: boolean;
    dismissDisabled?: boolean;
  }>(),
  {
    open: undefined,
    align: "end",
    sideOffset: 8,
    contentClass: "",
    backdrop: false,
    dismissDisabled: false,
  },
);

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const internalOpen = ref(false);
const isOpen = computed(() => (props.open !== undefined ? props.open : internalOpen.value));

const triggerRef = ref<HTMLElement | null>(null);
const contentRef = ref<HTMLElement | null>(null);

function setOpen(next: boolean) {
  if (props.open === undefined) {
    internalOpen.value = next;
  }
  emit("update:open", next);
}

function toggle() {
  setOpen(!isOpen.value);
}

const { coords } = useFloatingPosition({
  open: isOpen,
  triggerRef,
  contentRef,
  align: computed(() => props.align),
  sideOffset: computed(() => props.sideOffset),
});

useDismissableLayer({
  open: isOpen,
  refs: [triggerRef, contentRef],
  onDismiss: () => setOpen(false),
  capturePointerDown: false,
  disabled: computed(() => props.dismissDisabled),
});
</script>

<template>
  <span
    ref="triggerRef"
    class="rin-popover-trigger"
    aria-haspopup="dialog"
    :aria-expanded="isOpen ? 'true' : 'false'"
    @click="toggle"
  >
    <slot name="trigger" />
  </span>
  <Teleport to="body">
    <div
      v-if="isOpen && props.backdrop"
      class="rin-popover-backdrop"
      aria-hidden="true"
      @click="!props.dismissDisabled && setOpen(false)"
    />
    <div
      v-if="isOpen"
      ref="contentRef"
      role="dialog"
      :class="['rin-popover-content', props.contentClass]"
      :style="{ position: 'fixed', top: `${coords.top}px`, left: `${coords.left}px` }"
    >
      <slot />
    </div>
  </Teleport>
</template>
