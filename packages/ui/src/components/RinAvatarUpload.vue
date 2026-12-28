<script setup lang="ts">
import { Crop, Download, Image as ImageIcon, Upload, X, ZoomIn } from "lucide-vue-next";
import { computed, useId } from "vue";
import { useAvatarCropper } from "../composables/useAvatarCropper.ts";
import type { ImageCropVariantSpec } from "../utils/canvas-crop.ts";
import RinButton from "./RinButton.vue";
import RinColumn from "./RinColumn.vue";
import RinDialog from "./RinDialog.vue";
import RinImage from "./RinImage.vue";
import RinInput from "./RinInput.vue";
import RinRow from "./RinRow.vue";

export interface RinAvatarUploadLabels {
  chooseFile: string;
  downloadFromUrl: string;
  cropCurrent: string;
  downloading: string;
  clear: string;
  dropHint: string;
  cropTitle: string;
  zoom: string;
  confirmUpload: string;
  uploading: string;
  cancel: string;
  invalidType: string;
  fileTooLarge: string;
  invalidUrl: string;
  corsError: string;
  uploadFailed: string;
  uploaded: string;
}

const DEFAULT_LABELS: RinAvatarUploadLabels = {
  chooseFile: "选择图片",
  downloadFromUrl: "从 URL 导入",
  cropCurrent: "裁剪",
  downloading: "下载中...",
  clear: "清除",
  dropHint: "点击或拖拽图片到此上传并裁剪",
  cropTitle: "裁剪图片",
  zoom: "缩放",
  confirmUpload: "裁剪并上传",
  uploading: "上传中...",
  cancel: "取消",
  invalidType: "请选择有效的图片文件",
  fileTooLarge: "图片体积超出限制",
  invalidUrl: "请输入有效的 http(s) 图片地址",
  corsError: "浏览器无法直接下载该图片（可能受跨域 CORS 限制），请保存后本地上传",
  uploadFailed: "上传失败",
  uploaded: "图片已上传",
};

const props = withDefaults(
  defineProps<{
    modelValue: string;
    uploadFn: (file: File) => Promise<string>;
    label?: string;
    placeholder?: string;
    shape?: "circle" | "rounded";
    aspectRatio?: number;
    outputWidth?: number;
    outputRadiusRatio?: number;
    outputFormat?: "webp" | "png";
    variants?: Record<string, string>;
    variantSpecs?: ReadonlyArray<ImageCropVariantSpec>;
    maxSizeBytes?: number;
    disabled?: boolean;
    labels?: Partial<RinAvatarUploadLabels>;
  }>(),
  {
    shape: "circle",
    aspectRatio: 1,
    outputWidth: 512,
    outputRadiusRatio: 0,
    outputFormat: "webp",
    maxSizeBytes: 10 * 1024 * 1024,
    disabled: false,
  },
);

const emit = defineEmits<{
  "update:modelValue": [value: string];
  "update:variants": [variants: Record<string, string>];
}>();

function handleUrlInput(value: string) {
  emit("update:modelValue", value);
  if (props.variantSpecs && props.variantSpecs.length > 0) {
    emit("update:variants", {});
  }
}

function handleClear() {
  emit("update:modelValue", "");
  emit("update:variants", {});
}
const urlInputId = useId();
const mergedLabels = computed<RinAvatarUploadLabels>(() => ({
  ...DEFAULT_LABELS,
  ...props.labels,
}));
const isExternalUrl = computed(() => /^https?:\/\/.+/i.test(props.modelValue.trim()));
const isRelativeUrl = computed(() => {
  const raw = props.modelValue.trim();
  return raw.startsWith("/") && !raw.startsWith("//");
});

const {
  fileInputRef,
  cropCanvasRef,
  dragging,
  downloading,
  uploading,
  previewFailed,
  cropOpen,
  zoom,
  stageWidth,
  stageHeight,
  dropBoxStyle,
  busy,
  triggerFilePicker,
  handleFileSelect,
  handleDrop,
  importFromUrl,
  handlePointerDown,
  handlePointerMove,
  handlePointerEnd,
  handleZoomInput,
  handleWheel,
  confirmCrop,
} = useAvatarCropper({
  modelValue: () => props.modelValue,
  uploadFn: props.uploadFn,
  onUploaded: (url) => emit("update:modelValue", url),
  onVariantsUploaded: (variants) => emit("update:variants", variants),
  shape: () => props.shape,
  aspectRatio: () => props.aspectRatio,
  outputWidth: () => props.outputWidth,
  outputRadiusRatio: () => props.outputRadiusRatio,
  outputFormat: () => props.outputFormat,
  variantSpecs: () => props.variantSpecs,
  maxSizeBytes: () => props.maxSizeBytes,
  disabled: () => props.disabled,
  labels: mergedLabels,
});
</script>

<template>
  <div class="rin-field">
    <label v-if="label" :for="urlInputId" class="rin-field-label">{{ label }}</label>
    <div class="rin-avatar-upload">
      <button
        type="button"
        class="rin-avatar-upload-drop"
        :data-shape="shape"
        :data-wide="aspectRatio > 1.2 ? 'true' : undefined"
        :data-dragging="dragging ? 'true' : undefined"
        :style="dropBoxStyle"
        :disabled="disabled || busy"
        :title="mergedLabels.dropHint"
        @click="triggerFilePicker"
        @dragover.prevent="dragging = true"
        @dragleave.prevent="dragging = false"
        @drop.prevent="handleDrop"
      >
        <RinImage v-if="modelValue && !previewFailed" :src="modelValue" size="sm" alt="" @error="previewFailed = true" />
        <ImageIcon v-else :size="22" class="rin-avatar-upload-placeholder" />
        <span class="rin-avatar-upload-overlay" aria-hidden="true"><Upload :size="16" /></span>
      </button>

      <input
        ref="fileInputRef"
        type="file"
        accept="image/*"
        class="sr-only"
        tabindex="-1"
        aria-hidden="true"
        :disabled="disabled || busy"
        @change="handleFileSelect"
      />

      <RinColumn :gap="2" style="flex: 1 1 14rem; min-width: 0;">
        <RinInput :id="urlInputId" inputmode="url" :model-value="modelValue" :placeholder="placeholder || 'https://...'" :aria-label="label ? undefined : mergedLabels.downloadFromUrl" :disabled="disabled || busy" @update:model-value="handleUrlInput" />
        <RinRow :gap="2" wrap>
          <RinButton type="button" variant="secondary" size="sm" :disabled="disabled || busy" @click="triggerFilePicker">
            <Upload :size="14" />
            <span>{{ mergedLabels.chooseFile }}</span>
          </RinButton>
          <RinButton v-if="isRelativeUrl || isExternalUrl" type="button" variant="secondary" size="sm" :disabled="disabled || busy" @click="importFromUrl()">
            <Crop v-if="isRelativeUrl" :size="14" />
            <Download v-else :size="14" />
            <span>{{ downloading ? mergedLabels.downloading : isRelativeUrl ? mergedLabels.cropCurrent : mergedLabels.downloadFromUrl }}</span>
          </RinButton>
          <slot name="actions" :open-url="importFromUrl" :busy="busy" />
          <RinButton v-if="modelValue" type="button" variant="ghost" size="sm" :disabled="disabled || busy" @click="handleClear">
            <X :size="14" />
            <span>{{ mergedLabels.clear }}</span>
          </RinButton>
        </RinRow>
      </RinColumn>
    </div>

    <RinDialog v-model:open="cropOpen" :title="mergedLabels.cropTitle" size="sm" top-layer>
      <RinColumn :gap="4" align="center">
        <div class="rin-avatar-crop-stage" :style="{ width: `${stageWidth}px`, height: `${stageHeight}px` }">
          <canvas
            ref="cropCanvasRef"
            class="rin-avatar-crop-canvas"
            :style="{ width: `${stageWidth}px`, height: `${stageHeight}px` }"
            @pointerdown="handlePointerDown"
            @pointermove="handlePointerMove"
            @pointerup="handlePointerEnd"
            @pointercancel="handlePointerEnd"
            @wheel.prevent="handleWheel"
          />
        </div>
        <RinRow :gap="3" align="center" style="width: 100%;">
          <ZoomIn :size="15" class="rin-text" data-tone="muted" />
          <input type="range" min="1" max="3" step="0.01" :value="zoom" :aria-label="mergedLabels.zoom" class="rin-avatar-crop-zoom" @input="handleZoomInput" />
          <span class="rin-text" data-size="xs" data-tone="muted" style="width: 2.5rem; text-align: right;">{{ zoom.toFixed(1) }}×</span>
        </RinRow>
        <RinRow :gap="2" justify="end" style="width: 100%;">
          <RinButton type="button" variant="secondary" size="sm" :disabled="uploading" @click="cropOpen = false">{{ mergedLabels.cancel }}</RinButton>
          <RinButton type="button" size="sm" :disabled="uploading" @click="confirmCrop">{{ uploading ? mergedLabels.uploading : mergedLabels.confirmUpload }}</RinButton>
        </RinRow>
      </RinColumn>
    </RinDialog>
  </div>
</template>
