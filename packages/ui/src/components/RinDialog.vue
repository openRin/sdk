<script lang="ts">
import { reactive } from "vue";
import { computeDialogZIndex } from "../composables/useDialogStack.ts";

const openDialogStack = reactive<symbol[]>([]);
let savedBodyOverflow: string | null = null;
</script>

<script setup lang="ts">
import { X } from "lucide-vue-next";
import { computed, nextTick, onBeforeUnmount, ref, useId, watch } from "vue";
import {
  captureActiveElement,
  type FocusableTarget,
  restoreFocus,
  trapDialogFocus,
} from "../composables/useDialogFocus.ts";

const props = withDefaults(
  defineProps<{
    open: boolean;
    title: string;
    description?: string;
    size?: "sm" | "md" | "lg";
    topLayer?: boolean;
    closeLabel?: string;
  }>(),
  {
    size: "md",
    topLayer: false,
    closeLabel: "Close",
  },
);

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

const titleId = useId();
const descId = useId();
const dialogToken = Symbol("rin-dialog");
const contentRef = ref<HTMLElement | null>(null);
let previousActiveElement: FocusableTarget | null = null;

const zIndex = computed(() =>
  computeDialogZIndex(openDialogStack.indexOf(dialogToken), props.topLayer),
);

function close() {
  emit("update:open", false);
}

function handleKeydown(event: KeyboardEvent) {
  if (
    event.isComposing ||
    !props.open ||
    openDialogStack[openDialogStack.length - 1] !== dialogToken
  ) {
    return;
  }
  if (event.key === "Escape") {
    event.stopPropagation();
    close();
    return;
  }
  if (event.key === "Tab") {
    trapDialogFocus(event, contentRef.value);
  }
}

function pushToStack() {
  if (!openDialogStack.includes(dialogToken)) {
    if (openDialogStack.length === 0 && typeof document !== "undefined") {
      savedBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = "hidden";
    }
    previousActiveElement = captureActiveElement();
    openDialogStack.push(dialogToken);
  }
  window.addEventListener("keydown", handleKeydown);
  void nextTick(() => {
    if (
      props.open &&
      contentRef.value &&
      typeof document !== "undefined" &&
      !contentRef.value.contains(document.activeElement)
    ) {
      contentRef.value.focus({ preventScroll: true });
    }
  });
}

function popFromStack() {
  window.removeEventListener("keydown", handleKeydown);
  const idx = openDialogStack.indexOf(dialogToken);
  if (idx === -1) return;
  openDialogStack.splice(idx, 1);
  if (openDialogStack.length === 0 && typeof document !== "undefined" && savedBodyOverflow !== null) {
    document.body.style.overflow = savedBodyOverflow;
    savedBodyOverflow = null;
  }
  restoreFocus(previousActiveElement);
  previousActiveElement = null;
}

watch(
  () => props.open,
  (isOpen, wasOpen) => {
    if (typeof window === "undefined") return;
    if (isOpen) {
      pushToStack();
    } else if (wasOpen) {
      popFromStack();
    }
  },
  { immediate: true },
);

onBeforeUnmount(() => {
  if (typeof window !== "undefined") {
    popFromStack();
  }
});
</script>

<template>
  <Teleport to="body">
    <template v-if="props.open">
      <div
        class="rin-dialog-overlay"
        :data-top-layer="props.topLayer ? 'true' : undefined"
        :style="{ zIndex: zIndex.overlay }"
        @click="close"
      />
      <div
        ref="contentRef"
        role="dialog"
        aria-modal="true"
        tabindex="-1"
        :aria-labelledby="titleId"
        :aria-describedby="props.description ? descId : undefined"
        class="rin-dialog-content"
        :data-size="props.size"
        :data-top-layer="props.topLayer ? 'true' : undefined"
        :style="{ zIndex: zIndex.content }"
      >
        <div class="rin-dialog-header">
          <div class="rin-dialog-heading">
            <h2 :id="titleId" class="rin-dialog-title">{{ props.title }}</h2>
            <p v-if="props.description" :id="descId" class="rin-dialog-desc">
              {{ props.description }}
            </p>
          </div>
          <button type="button" class="rin-dialog-close" :aria-label="props.closeLabel" @click="close">
            <X :size="16" />
          </button>
        </div>
        <div class="rin-dialog-body">
          <slot />
        </div>
      </div>
    </template>
  </Teleport>
</template>
