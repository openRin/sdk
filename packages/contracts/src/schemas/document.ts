import * as v from "../validate.ts";

export const RENDER_MODES = ["browser-full", "edge-fallback"] as const;
export type RenderMode = (typeof RENDER_MODES)[number];

export interface TocItem {
  id: string;
  text: string;
  depth: number;
}

export interface EntryFeatures {
  hasCode: boolean;
  hasMath: boolean;
  hasMermaid: boolean;
  hasImages: boolean;
  hasLive?: boolean;
}

export const TocItemSchema = v.object({
  id: v.string(),
  text: v.string(),
  depth: v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(6)),
});

export const EntryFeaturesSchema = v.object({
  hasCode: v.boolean(),
  hasMath: v.boolean(),
  hasMermaid: v.boolean(),
  hasImages: v.boolean(),
  hasLive: v.optional(v.boolean()),
});
