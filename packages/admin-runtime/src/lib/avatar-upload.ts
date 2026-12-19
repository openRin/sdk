import type { MediaAssetDTO } from "@openrin/contracts";
import type { RinAvatarUploadLabels } from "@openrin/ui";
import { encodeImageFileBlurHash } from "@openrin/ui/blurhash";
import { computed } from "vue";
import { invalidateCache } from "./cache.ts";
import { apiRequest } from "./http.ts";
import { useAdminI18n } from "./i18n.ts";
import { compressBlobToVariants } from "./image-compressor.ts";
import { isModuleEnabled } from "./modules.ts";

export interface UploadMetadataDeps {
  compress?: typeof compressBlobToVariants;
  encodeBlurHash?: typeof encodeImageFileBlurHash;
}

export async function appendImageUploadMetadata(
  form: FormData,
  file: File,
  deps: UploadMetadataDeps = {},
): Promise<void> {
  const compress = deps.compress ?? compressBlobToVariants;
  const encodeBlurHash = deps.encodeBlurHash ?? encodeImageFileBlurHash;
  const [compressed, blurhashMeta] = await Promise.all([
    compress(file).catch(() => null),
    encodeBlurHash(file).catch(() => null),
  ]);
  if (blurhashMeta?.hash) {
    form.append("blurhash", blurhashMeta.hash);
  }
  if (compressed) {
    if (compressed.width > 0 && compressed.height > 0) {
      form.append("width", String(compressed.width));
      form.append("height", String(compressed.height));
    }
    for (const v of compressed.variants) {
      form.append(`variant_${v.preset}`, v.file);
      form.append(`variant_${v.preset}_w`, String(v.width));
      form.append(`variant_${v.preset}_h`, String(v.height));
    }
  }
}

export function useAvatarUpload() {
  const { t } = useAdminI18n();

  async function uploadAvatar(file: File): Promise<string> {
    const form = new FormData();
    form.append("file", file);
    if (!isModuleEnabled("media")) {
      const res = await apiRequest<{ url: string }>("/api/v1/admin/assets/upload", {
        method: "POST",
        body: form,
      });
      return res.url;
    }
    await appendImageUploadMetadata(form, file);
    const { item } = await apiRequest<{ item: MediaAssetDTO }>("/api/v1/admin/media/upload", {
      method: "POST",
      body: form,
    });
    invalidateCache("/api/v1/admin/media");
    return item.url;
  }

  const avatarLabels = computed<Partial<RinAvatarUploadLabels>>(() => ({
    chooseFile: t("adminAvatar.chooseFile"),
    downloadFromUrl: t("adminAvatar.downloadFromUrl"),
    cropCurrent: t("adminAvatar.cropCurrent"),
    downloading: t("adminAvatar.downloading"),
    clear: t("adminAvatar.clear"),
    dropHint: t("adminAvatar.dropHint"),
    cropTitle: t("adminAvatar.cropTitle"),
    zoom: t("adminAvatar.zoom"),
    confirmUpload: t("adminAvatar.confirmUpload"),
    uploading: t("adminAvatar.uploading"),
    cancel: t("common.cancel"),
    invalidType: t("adminAvatar.invalidType"),
    fileTooLarge: t("adminAvatar.fileTooLarge"),
    invalidUrl: t("adminAvatar.invalidUrl"),
    corsError: t("adminAvatar.corsError"),
    uploadFailed: t("adminAvatar.uploadFailed"),
    uploaded: t("adminAvatar.uploaded"),
  }));

  return { uploadAvatar, avatarLabels };
}

export const useImageUpload = useAvatarUpload;
