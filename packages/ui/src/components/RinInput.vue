<script setup lang="ts">
import { Eye, EyeOff, Search, X } from "lucide-vue-next";
import { computed, ref, useAttrs, useId, useSlots } from "vue";

defineOptions({ inheritAttrs: false });

export interface RinInputProps {
  modelValue: string;
  label?: string;
  type?: "text" | "password" | "email" | "url" | "search" | "number" | "datetime-local";
  size?: "sm" | "md" | "lg";
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  hint?: string;
  error?: string;
  id?: string;
  autocomplete?: string;
  clearable?: boolean;
  passwordToggle?: boolean;
  monospace?: boolean;
  clearLabel?: string;
  showPasswordLabel?: string;
  hidePasswordLabel?: string;
}

const props = withDefaults(defineProps<RinInputProps>(), {
  type: "text",
  size: "md",
  required: false,
  disabled: false,
  clearable: undefined,
  passwordToggle: undefined,
  monospace: false,
  clearLabel: "Clear",
  showPasswordLabel: "Show password",
  hidePasswordLabel: "Hide password",
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const attrs = useAttrs();
const slots = useSlots();
const autoId = useId();
const inputId = computed(() => props.id ?? autoId);
const hintId = computed(() => `${inputId.value}-hint`);
const errorId = computed(() => `${inputId.value}-error`);
const inputRef = ref<HTMLInputElement | null>(null);
const passwordVisible = ref(false);

const wrapperAttrs = computed(() => {
  const out: Record<string, unknown> = {};
  if (attrs.class !== undefined) out.class = attrs.class;
  if (attrs.style !== undefined) out.style = attrs.style;
  return out;
});

const inputAttrs = computed(() => {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(attrs)) {
    if (key === "class" || key === "style" || key === "aria-describedby") continue;
    out[key] = val;
  }
  return out;
});

const isPasswordToggleEnabled = computed(
  () => props.type === "password" && (props.passwordToggle ?? true),
);
const isClearableEnabled = computed(() => props.clearable ?? props.type === "search");
const hasClearBtn = computed(
  () => isClearableEnabled.value && Boolean(props.modelValue) && !props.disabled,
);
const hasPrefix = computed(() => Boolean(slots.prefix) || props.type === "search");
const hasSuffix = computed(
  () => Boolean(slots.suffix) || hasClearBtn.value || isPasswordToggleEnabled.value,
);
const effectiveType = computed(() =>
  props.type === "password" && passwordVisible.value ? "text" : props.type,
);

const describedBy = computed(() => {
  const ids: string[] = [];
  const external = attrs["aria-describedby"];
  if (typeof external === "string" && external.trim()) ids.push(external.trim());
  if (props.hint) ids.push(hintId.value);
  if (props.error) ids.push(errorId.value);
  return ids.length > 0 ? ids.join(" ") : undefined;
});

const spellcheckAttr = computed(() => {
  if (attrs.spellcheck !== undefined) return attrs.spellcheck as boolean | "true" | "false";
  return props.monospace ? false : undefined;
});

function handleInput(event: Event) {
  const target = event.target as HTMLInputElement;
  emit("update:modelValue", target.value);
}

function handleClear() {
  emit("update:modelValue", "");
  inputRef.value?.focus();
}

function togglePasswordVisibility() {
  passwordVisible.value = !passwordVisible.value;
}

defineExpose({
  focus: () => inputRef.value?.focus(),
  el: inputRef,
});
</script>

<template>
  <div class="rin-field" v-bind="wrapperAttrs">
    <label v-if="props.label" :for="inputId" class="rin-field-label">
      {{ props.label }}<span v-if="props.required" class="rin-field-required" aria-hidden="true">*</span>
    </label>
    <div class="rin-input-control">
      <span v-if="hasPrefix" class="rin-input-prefix" aria-hidden="true">
        <slot name="prefix">
          <Search :size="14" />
        </slot>
      </span>
      <input
        v-bind="inputAttrs"
        :id="inputId"
        ref="inputRef"
        :type="effectiveType"
        :value="props.modelValue"
        :placeholder="props.placeholder"
        :required="props.required"
        :disabled="props.disabled"
        :autocomplete="props.autocomplete"
        :spellcheck="spellcheckAttr"
        :aria-invalid="props.error ? 'true' : undefined"
        :aria-describedby="describedBy"
        :aria-required="props.required ? 'true' : undefined"
        :data-size="props.size"
        :data-monospace="props.monospace ? 'true' : undefined"
        :data-has-prefix="hasPrefix ? 'true' : undefined"
        :data-has-suffix="hasSuffix ? 'true' : undefined"
        :data-enhanced="hasClearBtn || isPasswordToggleEnabled ? 'true' : undefined"
        class="rin-input"
        @input="handleInput"
      />
      <span v-if="hasSuffix" class="rin-input-suffix">
        <slot name="suffix">
          <button
            v-if="hasClearBtn"
            type="button"
            class="rin-input-action-btn"
            :aria-label="props.clearLabel"
            @mousedown.prevent
            @click="handleClear"
          >
            <X :size="14" />
          </button>
          <button
            v-else-if="isPasswordToggleEnabled"
            type="button"
            class="rin-input-action-btn"
            :disabled="props.disabled"
            :aria-label="passwordVisible ? props.hidePasswordLabel : props.showPasswordLabel"
            :aria-pressed="passwordVisible ? 'true' : 'false'"
            @mousedown.prevent
            @click="togglePasswordVisibility"
          >
            <EyeOff v-if="passwordVisible" :size="15" />
            <Eye v-else :size="15" />
          </button>
        </slot>
      </span>
    </div>
    <p v-if="props.hint" :id="hintId" class="rin-field-hint">
      {{ props.hint }}
    </p>
    <p v-if="props.error" :id="errorId" class="rin-field-error" role="alert">
      {{ props.error }}
    </p>
  </div>
</template>
