export const LIGHTBOX_MIN_SCALE = 0.25;
export const LIGHTBOX_MAX_SCALE = 8;
export const LIGHTBOX_ZOOM_STEP = 1.25;

export interface LightboxTransform {
  scale: number;
  tx: number;
  ty: number;
  rotation: number;
}

export interface PanBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface LightboxLabels {
  close: string;
  prev: string;
  next: string;
  zoomIn: string;
  zoomOut: string;
  resetZoom: string;
  actualSize: string;
  fitScreen: string;
  rotateLeft: string;
  rotateRight: string;
  fullscreen?: string;
  exitFullscreen?: string;
  loadError: string;
  loading: string;
}

const LABELS_EN: LightboxLabels = {
  close: "Close (Esc)",
  prev: "Previous image (←)",
  next: "Next image (→)",
  zoomIn: "Zoom in (+)",
  zoomOut: "Zoom out (-)",
  resetZoom: "Reset to fit (0)",
  actualSize: "Actual size 1:1 (1)",
  fitScreen: "Fit to screen (1)",
  rotateLeft: "Rotate left 90° (Shift+R)",
  rotateRight: "Rotate right 90° (R)",
  loadError: "Failed to load image",
  loading: "Loading image…",
};

const LABELS_ZH_CN: LightboxLabels = {
  close: "关闭 (Esc)",
  prev: "上一张 (←)",
  next: "下一张 (→)",
  zoomIn: "放大 (+)",
  zoomOut: "缩小 (-)",
  resetZoom: "适应窗口 (0)",
  actualSize: "原始尺寸 1:1 (1)",
  fitScreen: "适应窗口 (1)",
  rotateLeft: "向左旋转 90° (Shift+R)",
  rotateRight: "向右旋转 90° (R)",
  loadError: "图片加载失败",
  loading: "正在加载图片…",
};

const LABELS_ZH_TW: LightboxLabels = {
  close: "關閉 (Esc)",
  prev: "上一張 (←)",
  next: "下一張 (→)",
  zoomIn: "放大 (+)",
  zoomOut: "縮小 (-)",
  resetZoom: "適應視窗 (0)",
  actualSize: "原始尺寸 1:1 (1)",
  fitScreen: "適應視窗 (1)",
  rotateLeft: "向左旋轉 90° (Shift+R)",
  rotateRight: "向右旋轉 90° (R)",
  loadError: "圖片載入失敗",
  loading: "正在載入圖片…",
};

const LABELS_JA: LightboxLabels = {
  close: "閉じる (Esc)",
  prev: "前の画像 (←)",
  next: "次の画像 (→)",
  zoomIn: "拡大 (+)",
  zoomOut: "縮小 (-)",
  resetZoom: "画面に合わせる (0)",
  actualSize: "原寸大 1:1 (1)",
  fitScreen: "画面に合わせる (1)",
  rotateLeft: "左に90°回転 (Shift+R)",
  rotateRight: "右に90°回転 (R)",
  loadError: "画像を読み込めませんでした",
  loading: "画像を読み込み中…",
};

export function resolveLightboxLabels(
  lang?: string,
  overrides?: Partial<LightboxLabels>,
): LightboxLabels {
  const normalized = (lang ?? "").trim().toLowerCase();
  let base = LABELS_EN;
  if (
    normalized.startsWith("zh-tw") ||
    normalized.startsWith("zh-hk") ||
    normalized === "zh-hant"
  ) {
    base = LABELS_ZH_TW;
  } else if (normalized.startsWith("zh")) {
    base = LABELS_ZH_CN;
  } else if (normalized.startsWith("ja")) {
    base = LABELS_JA;
  }
  return overrides ? { ...base, ...overrides } : base;
}

export function clampScale(scale: number): number {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.min(LIGHTBOX_MAX_SCALE, Math.max(LIGHTBOX_MIN_SCALE, scale));
}

export function stepZoom(currentScale: number, direction: "in" | "out"): number {
  const factor = direction === "in" ? LIGHTBOX_ZOOM_STEP : 1 / LIGHTBOX_ZOOM_STEP;
  return clampScale(currentScale * factor);
}

export function zoomAroundPoint(
  state: LightboxTransform,
  nextScale: number,
  cursorOffsetX: number,
  cursorOffsetY: number,
): LightboxTransform {
  const clamped = clampScale(nextScale);
  if (clamped === state.scale) return state;
  const ratio = clamped / state.scale;
  return {
    scale: clamped,
    tx: cursorOffsetX - (cursorOffsetX - state.tx) * ratio,
    ty: cursorOffsetY - (cursorOffsetY - state.ty) * ratio,
    rotation: state.rotation,
  };
}

export function computeActualSizeScale(
  naturalWidth: number,
  naturalHeight: number,
  renderedWidth: number,
  renderedHeight: number,
): number {
  if (naturalWidth <= 0 || naturalHeight <= 0 || renderedWidth <= 0 || renderedHeight <= 0) {
    return 1;
  }
  const scaleX = naturalWidth / renderedWidth;
  const scaleY = naturalHeight / renderedHeight;
  return clampScale(Math.max(scaleX, scaleY));
}

export function normalizeRotation(deg: number): number {
  const mod = deg % 360;
  return mod < 0 ? mod + 360 : mod;
}

export function computePanBounds(
  imgW: number,
  imgH: number,
  stageW: number,
  stageH: number,
  scale: number,
  rotation: number,
): PanBounds {
  const safeImgW = Number.isFinite(imgW) && imgW > 0 ? imgW : 0;
  const safeImgH = Number.isFinite(imgH) && imgH > 0 ? imgH : 0;
  const safeStageW = Number.isFinite(stageW) && stageW > 0 ? stageW : 0;
  const safeStageH = Number.isFinite(stageH) && stageH > 0 ? stageH : 0;
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const quarterTurn = Math.abs(Math.round(rotation) % 180) === 90;
  const effW = (quarterTurn ? safeImgH : safeImgW) * safeScale;
  const effH = (quarterTurn ? safeImgW : safeImgH) * safeScale;
  const overflowX = Math.max(0, (effW - safeStageW) / 2);
  const overflowY = Math.max(0, (effH - safeStageH) / 2);
  return {
    minX: -overflowX,
    maxX: overflowX,
    minY: -overflowY,
    maxY: overflowY,
  };
}

export function clampPan(tx: number, ty: number, bounds: PanBounds): { tx: number; ty: number } {
  return {
    tx: Math.min(bounds.maxX, Math.max(bounds.minX, tx)),
    ty: Math.min(bounds.maxY, Math.max(bounds.minY, ty)),
  };
}

export function applyRubberBand(
  value: number,
  min: number,
  max: number,
  resistance = 0.32,
  maxOvershoot = 96,
): number {
  if (maxOvershoot <= 0 || resistance <= 0) {
    return Math.min(max, Math.max(min, value));
  }
  if (value < min) {
    const overscroll = min - value;
    return min - maxOvershoot * (1 - Math.exp((-overscroll * resistance) / maxOvershoot));
  }
  if (value > max) {
    const overscroll = value - max;
    return max + maxOvershoot * (1 - Math.exp((-overscroll * resistance) / maxOvershoot));
  }
  return value;
}

export function isSvgImageUrl(src: string): boolean {
  const trimmed = src.trim();
  if (!trimmed) return false;
  if (/^data:image\/svg\+xml\b/i.test(trimmed)) return true;
  const withoutHash = trimmed.split("#", 1)[0] ?? trimmed;
  const pathname = withoutHash.split("?", 1)[0] ?? withoutHash;
  return /\.svg$/i.test(pathname);
}

export function computeSvgDisplaySize(
  stageWidth: number,
  stageHeight: number,
  aspectRatio: number,
): { width: number; height: number } {
  const ar = Number.isFinite(aspectRatio) && aspectRatio > 0 ? aspectRatio : 1;
  const maxW = Math.max(160, stageWidth * 0.78);
  const maxH = Math.max(160, stageHeight * 0.78);
  let width = maxW;
  let height = width / ar;
  if (height > maxH) {
    height = maxH;
    width = height * ar;
  }
  return {
    width: Math.round(width),
    height: Math.round(height),
  };
}
