<script setup lang="ts">
import { computed, useAttrs, useId } from "vue";

defineOptions({ inheritAttrs: false });

export interface RinTextareaProps {
  modelValue: string;
  label?: string;
  placeholder?: string;
  rows?: number;
  required?: boolean;
  disabled?: boolean;
  hint?: string;
  error?: string;
  id?: string;
}

const props = withDefaults(defineProps<RinTextareaProps>(), {
  rows: 3,
  required: false,
  disabled: false,
});

const emit = defineEmits<{
  "update:modelValue": [value: string];
}>();

const attrs = useAttrs();
const autoId = useId();
const textareaId = computed(() => props.id ?? autoId);
const hintId = computed(() => `${textareaId.value}-hint`);
const errorId = computed(() => `${textareaId.value}-error`);

const wrapperAttrs = computed(() => {
  const out: Record<string, unknown> = {};
  if (attrs.class !== undefined) out.class = attrs.class;
  if (attrs.style !== undefined) out.style = attrs.style;
  return out;
});

const textareaAttrs = computed(() => {
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(attrs)) {
    if (key === "class" || key === "style" || key === "aria-describedby") continue;
    out[key] = val;
  }
  return out;
});

const describedBy = computed(() => {
  const ids: string[] = [];
  const external = attrs["aria-describedby"];
  if (typeof external === "string" && external.trim()) ids.push(external.trim());
  if (props.hint) ids.push(hintId.value);
  if (props.error) ids.push(errorId.value);
  return ids.length > 0 ? ids.join(" ") : undefined;
});

function handleInput(event: Event) {
  emit("update:modelValue", (event.target as HTMLTextAreaElement).value);
}
</script>

<template>
  <div class="rin-field" v-bind="wrapperAttrs">
    <label v-if="props.label" :for="textareaId" class="rin-field-label">
      {{ props.label }}<span v-if="props.required" class="rin-field-required" aria-hidden="true">*</span>
    </label>
    <textarea
      v-bind="textareaAttrs"
      :id="textareaId"
      :value="props.modelValue"
      :placeholder="props.placeholder"
      :rows="props.rows"
      :required="props.required"
      :disabled="props.disabled"
      :aria-invalid="props.error ? 'true' : undefined"
      :aria-describedby="describedBy"
      :aria-required="props.required ? 'true' : undefined"
      class="rin-textarea"
      @input="handleInput"
    />
    <p v-if="props.hint" :id="hintId" class="rin-field-hint">
      {{ props.hint }}
    </p>
    <p v-if="props.error" :id="errorId" class="rin-field-error" role="alert">
      {{ props.error }}
    </p>
  </div>
</template>
