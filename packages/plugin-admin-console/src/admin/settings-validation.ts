export type ValidatableSettingsControl = {
  checkValidity?: () => boolean;
  reportValidity?: () => boolean;
  focus?: () => void;
  scrollIntoView?: (options?: ScrollIntoViewOptions) => void;
  getClientRects?: () => { length: number };
  validationMessage?: string;
  closest?: (selector: string) => { dataset?: { sectionId?: string } } | null;
};

export type ValidatableSettingsForm = {
  querySelectorAll: (selector: string) => Iterable<ValidatableSettingsControl>;
};

export interface ValidateSettingsFormOptions {
  formEl: ValidatableSettingsForm | null;
  isSectionVisible: (sectionId: string) => boolean;
  revealSection: (sectionId: string) => Promise<void>;
  onHiddenInvalid: (message: string) => void;
  fallbackMessage: string;
}

/**
 * Validate settings form controls explicitly so invalid fields in hidden (`v-show`)
 * sections never trigger silent browser submission aborts ("not focusable").
 */
export async function validateSettingsFormControls(
  opts: ValidateSettingsFormOptions,
): Promise<boolean> {
  const { formEl, isSectionVisible, revealSection, onHiddenInvalid, fallbackMessage } = opts;
  if (!formEl) return true;

  let firstInvalid: ValidatableSettingsControl | null = null;
  for (const control of formEl.querySelectorAll("input, textarea, select")) {
    if (typeof control.checkValidity === "function" && !control.checkValidity()) {
      firstInvalid = control;
      break;
    }
  }
  if (!firstInvalid) return true;

  const sectionId = firstInvalid.closest?.("[data-section-id]")?.dataset?.sectionId;
  if (sectionId && !isSectionVisible(sectionId)) {
    await revealSection(sectionId);
  }

  const isVisible =
    typeof firstInvalid.getClientRects !== "function" || firstInvalid.getClientRects().length > 0;
  if (!isVisible) {
    onHiddenInvalid(firstInvalid.validationMessage?.trim() || fallbackMessage);
    return false;
  }

  firstInvalid.scrollIntoView?.({ block: "nearest" });
  firstInvalid.focus?.();
  firstInvalid.reportValidity?.();
  return false;
}
