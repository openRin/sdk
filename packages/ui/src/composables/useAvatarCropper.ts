import { type ComputedRef, computed, nextTick, onBeforeUnmount, ref, watch } from "vue";
import { toast } from "../toast.ts";
import {
  clampCropOffsets,
  decodeImageFile,
  drawCropStageCanvas,
  exportCroppedImageBlob,
  fetchImageFileFromUrl,
  type ImageCropVariantSpec,
  normalizeRadiusRatio,
  resolveCropVariantSpecs,
} from "../utils/canvas-crop.ts";

export interface AvatarCropperLabels {
  invalidType: string;
  fileTooLarge: string;
  invalidUrl: string;
  corsError: string;
  uploadFailed: string;
  uploaded: string;
}

export function useAvatarCropper(opts: {
  modelValue: () => string;
  uploadFn: (file: File) => Promise<string>;
  onUploaded: (url: string) => void;
  onVariantsUploaded?: (variants: Record<string, string>) => void;
  shape: () => "circle" | "rounded";
  aspectRatio: () => number;
  outputWidth: () => number;
  outputRadiusRatio: () => number;
  outputFormat: () => "webp" | "png";
  variantSpecs?: () => ReadonlyArray<ImageCropVariantSpec> | undefined;
  maxSizeBytes: () => number;
  disabled: () => boolean;
  labels: ComputedRef<AvatarCropperLabels>;
}) {
  const fileInputRef = ref<HTMLInputElement | null>(null);
  const cropCanvasRef = ref<HTMLCanvasElement | null>(null);
  const dragging = ref(false);
  const downloading = ref(false);
  const uploading = ref(false);
  const previewFailed = ref(false);
  const cropOpen = ref(false);
  const zoom = ref(1);
  const offsetX = ref(0);
  const offsetY = ref(0);

  let sourceUrl = "";
  let sourceImg: HTMLImageElement | null = null;
  let pointerActive = false;
  let pointerStartX = 0;
  let pointerStartY = 0;
  let dragOriginX = 0;
  let dragOriginY = 0;
  let decodeSeq = 0;

  const stageWidth = computed(() => (opts.aspectRatio() > 1.1 ? 320 : 280));
  const stageHeight = computed(() =>
    Math.max(120, Math.round(stageWidth.value / opts.aspectRatio())),
  );
  const finalOutWidth = computed(() => opts.outputWidth());
  const finalOutHeight = computed(() =>
    Math.max(64, Math.round(finalOutWidth.value / opts.aspectRatio())),
  );
  const effectiveRadiusRatio = computed(() => normalizeRadiusRatio(opts.outputRadiusRatio()));
  const dropBoxStyle = computed(() =>
    effectiveRadiusRatio.value > 0
      ? { borderRadius: `${Math.round(effectiveRadiusRatio.value * 100)}%` }
      : undefined,
  );
  const busy = computed(() => downloading.value || uploading.value);

  watch(opts.modelValue, () => {
    previewFailed.value = false;
  });
  watch(cropOpen, (isOpen) => {
    if (!isOpen) cleanupSource();
  });
  watch(
    cropCanvasRef,
    (canvas) => {
      if (canvas && sourceImg) drawStage();
    },
    { flush: "post" },
  );
  onBeforeUnmount(() => cleanupSource());

  function cleanupSource() {
    decodeSeq += 1;
    if (sourceUrl) {
      URL.revokeObjectURL(sourceUrl);
      sourceUrl = "";
    }
    sourceImg = null;
  }

  function drawStage() {
    const canvas = cropCanvasRef.value;
    if (!canvas || !sourceImg) return;
    drawCropStageCanvas(canvas, sourceImg, {
      stageWidth: stageWidth.value,
      stageHeight: stageHeight.value,
      zoom: zoom.value,
      offsetX: offsetX.value,
      offsetY: offsetY.value,
      shape: opts.shape(),
      aspectRatio: opts.aspectRatio(),
      outputRadiusRatio: effectiveRadiusRatio.value,
    });
  }

  function triggerFilePicker() {
    if (!opts.disabled() && !busy.value) fileInputRef.value?.click();
  }

  async function openCropperWithFile(file: File) {
    const labels = opts.labels.value;
    if (file.size > opts.maxSizeBytes()) {
      toast.error(labels.fileTooLarge);
      return;
    }
    if (file.type && !file.type.startsWith("image/")) {
      toast.error(labels.invalidType);
      return;
    }
    if (file.type === "image/svg+xml" && opts.outputFormat() !== "png") {
      uploading.value = true;
      try {
        opts.onUploaded(await opts.uploadFn(file));
        opts.onVariantsUploaded?.({});
        toast.success(labels.uploaded);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : labels.uploadFailed);
      } finally {
        uploading.value = false;
      }
      return;
    }

    cleanupSource();
    const seq = ++decodeSeq;
    let decoded: { img: HTMLImageElement; objectUrl: string };
    try {
      decoded = await decodeImageFile(file);
    } catch {
      if (seq === decodeSeq) toast.error(labels.invalidType);
      return;
    }
    if (seq !== decodeSeq) {
      URL.revokeObjectURL(decoded.objectUrl);
      return;
    }

    sourceUrl = decoded.objectUrl;
    sourceImg = decoded.img;
    zoom.value = 1;
    offsetX.value = 0;
    offsetY.value = 0;
    cropOpen.value = true;
    await nextTick();
    requestAnimationFrame(drawStage);
  }

  function handleFileSelect(ev: Event) {
    const input = ev.target as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file) void openCropperWithFile(file);
  }

  function handleDrop(ev: DragEvent) {
    dragging.value = false;
    if (opts.disabled() || busy.value) return;
    const file = ev.dataTransfer?.files?.[0];
    if (file) void openCropperWithFile(file);
  }

  async function importFromUrl(rawOverride?: string) {
    downloading.value = true;
    const labels = opts.labels.value;
    try {
      const file = await fetchImageFileFromUrl(
        rawOverride ?? opts.modelValue(),
        opts.maxSizeBytes(),
      );
      await openCropperWithFile(file);
    } catch (err) {
      const code = err instanceof Error ? err.message : "";
      if (code === "INVALID_URL") toast.error(labels.invalidUrl);
      else if (code === "FILE_TOO_LARGE") toast.error(labels.fileTooLarge);
      else toast.error(labels.corsError);
    } finally {
      downloading.value = false;
    }
  }

  function handlePointerDown(ev: PointerEvent) {
    const canvas = cropCanvasRef.value;
    if (!canvas) return;
    pointerActive = true;
    pointerStartX = ev.clientX;
    pointerStartY = ev.clientY;
    dragOriginX = offsetX.value;
    dragOriginY = offsetY.value;
    canvas.setPointerCapture(ev.pointerId);
  }

  function applyClampedOffsets(nextX: number, nextY: number) {
    if (!sourceImg) return;
    const clamped = clampCropOffsets(
      sourceImg.naturalWidth,
      sourceImg.naturalHeight,
      stageWidth.value,
      stageHeight.value,
      zoom.value,
      nextX,
      nextY,
    );
    offsetX.value = clamped.x;
    offsetY.value = clamped.y;
    drawStage();
  }

  function handlePointerMove(ev: PointerEvent) {
    if (pointerActive)
      applyClampedOffsets(
        dragOriginX + (ev.clientX - pointerStartX),
        dragOriginY + (ev.clientY - pointerStartY),
      );
  }

  function handlePointerEnd() {
    pointerActive = false;
  }

  function updateZoom(nextZoom: number) {
    if (!sourceImg) return;
    zoom.value = Math.min(3, Math.max(1, nextZoom));
    applyClampedOffsets(offsetX.value, offsetY.value);
  }

  function handleZoomInput(ev: Event) {
    const val = Number.parseFloat((ev.target as HTMLInputElement).value);
    updateZoom(Number.isFinite(val) ? val : 1);
  }

  function handleWheel(ev: WheelEvent) {
    updateZoom(Number((zoom.value + (ev.deltaY < 0 ? 0.1 : -0.1)).toFixed(2)));
  }

  async function confirmCrop() {
    if (!sourceImg || uploading.value) return;
    uploading.value = true;
    const labels = opts.labels.value;
    try {
      const img = sourceImg;
      const primaryFormat = opts.outputFormat();
      const resolvedVariants = resolveCropVariantSpecs(opts.variantSpecs?.(), {
        outputWidth: finalOutWidth.value,
        outputHeight: finalOutHeight.value,
        outputFormat: primaryFormat,
      });
      const primaryQuality = resolvedVariants.find((v) => v.reusesPrimary)?.quality;
      const stamp = Date.now();

      const uploadCropped = async (
        width: number,
        height: number,
        format: "webp" | "png",
        quality: number | undefined,
        nameSuffix: string,
      ): Promise<string> => {
        const blob = await exportCroppedImageBlob(img, {
          stageWidth: stageWidth.value,
          stageHeight: stageHeight.value,
          outputWidth: width,
          outputHeight: height,
          zoom: zoom.value,
          offsetX: offsetX.value,
          offsetY: offsetY.value,
          outputRadiusRatio: effectiveRadiusRatio.value,
          outputFormat: format,
          quality,
        });
        const ext = blob.type === "image/webp" ? "webp" : "png";
        const file = new File([blob], `image-${stamp}${nameSuffix}.${ext}`, { type: blob.type });
        return opts.uploadFn(file);
      };

      const nonReusedVariants = resolvedVariants.filter((v) => !v.reusesPrimary);
      const [primaryUrl, ...variantResults] = await Promise.all([
        uploadCropped(finalOutWidth.value, finalOutHeight.value, primaryFormat, primaryQuality, ""),
        ...nonReusedVariants.map(async (spec) => ({
          key: spec.key,
          url: await uploadCropped(
            spec.width,
            spec.height,
            spec.format,
            spec.quality,
            `-${spec.key}`,
          ),
        })),
      ]);

      opts.onUploaded(primaryUrl);
      if (resolvedVariants.length > 0) {
        const variantMap: Record<string, string> = {};
        const uploadedByKey = new Map(variantResults.map((item) => [item.key, item.url]));
        for (const spec of resolvedVariants) {
          variantMap[spec.key] = spec.reusesPrimary
            ? primaryUrl
            : (uploadedByKey.get(spec.key) ?? primaryUrl);
        }
        opts.onVariantsUploaded?.(variantMap);
      } else {
        opts.onVariantsUploaded?.({});
      }
      cropOpen.value = false;
      toast.success(labels.uploaded);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : labels.uploadFailed);
    } finally {
      uploading.value = false;
    }
  }

  return {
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
  };
}
