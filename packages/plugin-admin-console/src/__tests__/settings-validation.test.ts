import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  type ValidatableSettingsControl,
  validateSettingsFormControls,
} from "../admin/settings-validation.ts";

function makeControl(opts: {
  valid: boolean;
  sectionId?: string;
  visible?: boolean;
  validationMessage?: string;
}): ValidatableSettingsControl & {
  focused: boolean;
  reported: boolean;
  scrolled: boolean;
} {
  const visible = opts.visible ?? true;
  const ctrl = {
    focused: false,
    reported: false,
    scrolled: false,
    validationMessage: opts.validationMessage ?? "",
    checkValidity: () => opts.valid,
    reportValidity: () => {
      ctrl.reported = true;
      return opts.valid;
    },
    focus: () => {
      ctrl.focused = true;
    },
    scrollIntoView: () => {
      ctrl.scrolled = true;
    },
    getClientRects: () => ({ length: visible ? 1 : 0 }),
    closest: (selector: string) =>
      selector === "[data-section-id]" && opts.sectionId
        ? { dataset: { sectionId: opts.sectionId } }
        : null,
  };
  return ctrl;
}

describe("SettingsPage validation", () => {
  test("SettingsPage.vue disables native browser validation on <form> and delegates to validateSettingsFormControls", () => {
    const src = readFileSync(resolve(import.meta.dir, "../admin/SettingsPage.vue"), "utf8");
    expect(src).toContain('ref="formRef"');
    expect(src).toContain("novalidate");
    expect(src).toContain(':data-section-id="section.id"');
    expect(src).toContain("validateSettingsFormControls");
  });

  test("SettingsPage.vue catches load errors on mount and locks saving before async validation", () => {
    const src = readFileSync(resolve(import.meta.dir, "../admin/SettingsPage.vue"), "utf8");
    const onMountedBlock = src.match(/onMounted\(async \(\) => \{[\s\S]*?\n\}\);/)?.[0] ?? "";
    expect(onMountedBlock).toContain("catch (err)");
    expect(onMountedBlock).toContain('toastApiError(err, t("common.error"))');
    expect(onMountedBlock).toContain("finally");

    const saveBlock = src.match(/async function handleSave\(\) \{[\s\S]*?\n\}/)?.[0] ?? "";
    const guardIdx = saveBlock.indexOf("if (saving.value) return;");
    const lockIdx = saveBlock.indexOf("saving.value = true;");
    const validateIdx = saveBlock.indexOf("await validateSettingsFormControls(");
    expect(guardIdx).toBeGreaterThan(-1);
    expect(lockIdx).toBeGreaterThan(guardIdx);
    expect(validateIdx).toBeGreaterThan(lockIdx);
    expect(saveBlock).toMatch(/finally\s*\{\s*saving\.value = false;\s*\}/);
  });

  test("returns true when all controls are valid", async () => {
    const okCtrl = makeControl({ valid: true, sectionId: "general-settings" });
    let revealed = false;
    let hiddenMsg = "";
    const valid = await validateSettingsFormControls({
      formEl: { querySelectorAll: () => [okCtrl] },
      isSectionVisible: () => true,
      revealSection: async () => {
        revealed = true;
      },
      onHiddenInvalid: (msg) => {
        hiddenMsg = msg;
      },
      fallbackMessage: "Save failed",
    });

    expect(valid).toBe(true);
    expect(revealed).toBe(false);
    expect(hiddenMsg).toBe("");
  });

  test("switches to inactive section and reports validity when invalid control is in a hidden v-show section", async () => {
    const visibleMap: Record<string, boolean> = {
      "general-settings": false,
      "entries-reading": true,
    };
    let hidden = true;
    const badCtrl = makeControl({ valid: false, sectionId: "general-settings" });
    badCtrl.getClientRects = () => ({ length: hidden ? 0 : 1 });

    const revealedIds: string[] = [];
    const errors: string[] = [];
    const valid = await validateSettingsFormControls({
      formEl: { querySelectorAll: () => [badCtrl] },
      isSectionVisible: (id) => Boolean(visibleMap[id]),
      revealSection: async (id) => {
        revealedIds.push(id);
        visibleMap[id] = true;
        hidden = false;
      },
      onHiddenInvalid: (msg) => errors.push(msg),
      fallbackMessage: "Save failed",
    });

    expect(valid).toBe(false);
    expect(revealedIds).toEqual(["general-settings"]);
    expect(badCtrl.scrolled).toBe(true);
    expect(badCtrl.focused).toBe(true);
    expect(badCtrl.reported).toBe(true);
    expect(errors).toEqual([]);
  });

  test("surfaces error message via callback when invalid control remains non-focusable inside a collapsed panel", async () => {
    const collapsedInvalid = makeControl({
      valid: false,
      sectionId: "comments",
      visible: false,
      validationMessage: "Please enter a URL.",
    });
    const errors: string[] = [];
    const valid = await validateSettingsFormControls({
      formEl: { querySelectorAll: () => [collapsedInvalid] },
      isSectionVisible: () => true,
      revealSection: async () => {},
      onHiddenInvalid: (msg) => errors.push(msg),
      fallbackMessage: "Save failed",
    });

    expect(valid).toBe(false);
    expect(collapsedInvalid.reported).toBe(false);
    expect(errors).toEqual(["Please enter a URL."]);
  });
});
