<script setup lang="ts">
import { computed, nextTick, ref } from "vue";
import { getFocusableElements, restoreFocus } from "../composables/useDialogFocus.ts";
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
    role?: "dialog" | "menu";
    ariaHaspopup?: "dialog" | "menu";
    ariaLabel?: string;
    ariaLabelledby?: string;
  }>(),
  {
    open: undefined,
    align: "end",
    sideOffset: 8,
    contentClass: "",
    backdrop: false,
    dismissDisabled: false,
    role: "dialog",
    ariaHaspopup: undefined,
    ariaLabel: undefined,
    ariaLabelledby: undefined,
  },
);

const emit = defineEmits<{
  "update:open": [value: boolean];
}>();

defineSlots<{
  trigger?: (props: {
    open: boolean;
    toggle: () => void;
    triggerAttrs: {
      "aria-haspopup": "dialog" | "menu";
      "aria-expanded": "true" | "false";
    };
  }) => unknown;
  default?: () => unknown;
}>();

const internalOpen = ref(false);
const isOpen = computed(() => (props.open !== undefined ? props.open : internalOpen.value));
const resolvedHaspopup = computed(() => props.ariaHaspopup ?? props.role ?? "dialog");
const triggerAttrs = computed(() => ({
  "aria-haspopup": resolvedHaspopup.value,
  "aria-expanded": isOpen.value ? ("true" as const) : ("false" as const),
}));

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

function restoreTriggerFocus() {
  const trigger = triggerRef.value;
  if (!trigger) return;
  const focusables = getFocusableElements(trigger);
  if (focusables.length > 0) {
    restoreFocus(focusables[0]!);
    return;
  }
  const tabindexAttr = trigger.getAttribute("tabindex");
  if (
    (tabindexAttr !== null && !Number.isNaN(Number(tabindexAttr)) && Number(tabindexAttr) >= 0) ||
    (tabindexAttr === null && typeof trigger.tabIndex === "number" && trigger.tabIndex >= 0)
  ) {
    restoreFocus(trigger);
  }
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
  onDismiss: (reason) => {
    const hadFocusInside = Boolean(
      contentRef.value &&
        typeof document !== "undefined" &&
        document.activeElement &&
        contentRef.value.contains(document.activeElement),
    );
    setOpen(false);
    if (reason === "escape" || hadFocusInside) {
      void nextTick().then(restoreTriggerFocus);
    }
  },
  capturePointerDown: false,
  disabled: computed(() => props.dismissDisabled),
});

function onBackdropClick() {
  if (props.dismissDisabled) return;
  setOpen(false);
  void nextTick().then(restoreTriggerFocus);
}
</script>

<template>
  <span ref="triggerRef" class="rin-popover-trigger" @click="toggle">
    <slot name="trigger" :open="isOpen" :toggle="toggle" :trigger-attrs="triggerAttrs" />
  </span>
  <Teleport to="body">
    <div
      v-if="isOpen && props.backdrop"
      class="rin-popover-backdrop"
      aria-hidden="true"
      @click="onBackdropClick"
    />
    <div
      v-if="isOpen"
      ref="contentRef"
      :role="props.role"
      :aria-label="props.ariaLabel || undefined"
      :aria-labelledby="props.ariaLabelledby || undefined"
      :class="['rin-popover-content', props.contentClass]"
      :style="{ position: 'fixed', top: `${coords.top}px`, left: `${coords.left}px` }"
    >
      <slot />
    </div>
  </Teleport>
</template>
