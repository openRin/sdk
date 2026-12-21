<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { ChevronLeft, ChevronRight } from "lucide-vue-next";
import { computed, nextTick, ref, watch } from "vue";
import {
  buildPaginationSlots,
  clampPage,
  parseJumpPage,
  scrollPaginationToTop,
} from "../lib/pagination.ts";

const props = withDefaults(
  defineProps<{
    page: number;
    pageSize: number;
    total: number;
    loading?: boolean;
    sticky?: boolean;
    scrollOnChange?: boolean;
  }>(),
  { loading: false, sticky: true, scrollOnChange: true },
);

const emit = defineEmits<{ change: [page: number] }>();

const { t } = useAdminI18n();
const rootRef = ref<HTMLElement | null>(null);
const editInputRef = ref<HTMLInputElement | HTMLInputElement[] | null>(null);
const isEditing = ref(false);
const jumpInput = ref("");
let closingEdit = false;

const safePageSize = computed(() => Math.max(1, props.pageSize));
const totalPages = computed(() => Math.max(1, Math.ceil(props.total / safePageSize.value)));
const currentPage = computed(() => clampPage(props.page, totalPages.value));
const showPagination = computed(() => props.total > safePageSize.value);
const slots = computed(() => buildPaginationSlots(currentPage.value, totalPages.value));

function finishEdit() {
  closingEdit = true;
  isEditing.value = false;
  jumpInput.value = "";
  void nextTick().then(() => {
    closingEdit = false;
  });
}

async function startEdit() {
  if (props.loading || !showPagination.value || isEditing.value) return;
  closingEdit = false;
  jumpInput.value = String(currentPage.value);
  isEditing.value = true;
  await nextTick();
  const target = Array.isArray(editInputRef.value) ? editInputRef.value[0] : editInputRef.value;
  target?.focus();
  target?.select();
}

function cancelEdit() {
  if (closingEdit || !isEditing.value) return;
  finishEdit();
}

function go(next: number) {
  const clamped = clampPage(next, totalPages.value);
  if (clamped !== props.page && !props.loading) {
    emit("change", clamped);
    if (props.scrollOnChange) {
      void nextTick().then(() => scrollPaginationToTop(rootRef.value));
    }
  }
}

function submitJump() {
  if (props.loading || !isEditing.value) return;
  const target = parseJumpPage(jumpInput.value, totalPages.value);
  finishEdit();
  if (target !== null) go(target);
}

watch([() => props.page, () => props.loading], ([page, loading], [prevPage]) => {
  if (isEditing.value && (loading || page !== prevPage)) finishEdit();
});
</script>

<template>
  <nav
    v-if="showPagination"
    ref="rootRef"
    class="admin-pagination"
    :class="{ 'admin-pagination--sticky': props.sticky }"
    :aria-label="t('common.pagination')"
  >
    <div class="admin-pagination-pill">
      <button
        type="button"
        class="admin-pagination-btn admin-pagination-nav"
        :disabled="props.loading || currentPage <= 1"
        :aria-label="t('common.prevPage')"
        :title="t('common.prevPage')"
        @click="go(currentPage - 1)"
      ><ChevronLeft :size="15" /></button>

      <div
        class="admin-pagination-list"
        role="group"
        :aria-label="t('common.pageInfo', { page: currentPage, totalPages })"
      >
        <template v-for="slot in slots" :key="slot.key">
          <span v-if="slot.type === 'ellipsis'" class="admin-pagination-ellipsis" aria-hidden="true">
            …
          </span>
          <template v-else-if="slot.page === currentPage">
            <form
              v-if="isEditing"
              class="admin-pagination-edit-form"
              novalidate
              @submit.prevent="submitJump"
            >
              <input
                ref="editInputRef"
                v-model="jumpInput"
                type="text"
                inputmode="numeric"
                pattern="[0-9]*"
                :disabled="props.loading"
                class="admin-pagination-edit-input"
                :aria-label="t('common.jumpToPage')"
                @keydown.esc.prevent.stop="cancelEdit"
                @blur="cancelEdit"
              />
            </form>
            <button
              v-else
              type="button"
              class="admin-pagination-btn"
              data-active="true"
              aria-current="page"
              :aria-label="t('common.pageNumber', { page: slot.page })"
              :title="t('common.clickToJump')"
              :disabled="props.loading"
              @click="startEdit"
            >
              {{ slot.page }}
            </button>
            <span class="admin-pagination-total" aria-hidden="true">/ {{ totalPages }}</span>
          </template>
          <button
            v-else
            type="button"
            class="admin-pagination-btn"
            :aria-label="t('common.pageNumber', { page: slot.page })"
            :disabled="props.loading"
            @click="go(slot.page)"
          >
            {{ slot.page }}
          </button>
        </template>
      </div>

      <button
        type="button"
        class="admin-pagination-btn admin-pagination-nav"
        :disabled="props.loading || currentPage >= totalPages"
        :aria-label="t('common.nextPage')"
        :title="t('common.nextPage')"
        @click="go(currentPage + 1)"
      ><ChevronRight :size="15" /></button>
    </div>
  </nav>
</template>

<style scoped lang="less">
.admin-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 0.5rem 0 0;
  background: transparent;
}
.admin-pagination--sticky {
  position: sticky;
  bottom: 0.75rem;
  z-index: 15;
  pointer-events: none;
}
.admin-pagination-pill {
  pointer-events: auto;
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
  padding: 0.25rem;
  border-radius: 9999px;
  background: color-mix(in srgb, var(--rin-surface) 76%, transparent);
  -webkit-backdrop-filter: blur(14px) saturate(160%);
  backdrop-filter: blur(14px) saturate(160%);
  border: 1px solid color-mix(in srgb, var(--rin-border) 78%, transparent);
  box-shadow:
    0 4px 18px color-mix(in srgb, var(--rin-text) 8%, transparent),
    0 1px 2px color-mix(in srgb, var(--rin-text) 4%, transparent);
}
.admin-pagination-list, .admin-pagination-edit-form { display: inline-flex; align-items: center; }
.admin-pagination-list { gap: 0.25rem; }
.admin-pagination-edit-form { margin: 0; }
.admin-pagination-btn,
.admin-pagination-ellipsis,
.admin-pagination-total {
  align-items: center;
  height: 2rem;
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  line-height: 1;
}
.admin-pagination-btn,
.admin-pagination-ellipsis {
  display: inline-flex;
  justify-content: center;
}
.admin-pagination-btn,
.admin-pagination-edit-input {
  box-sizing: border-box;
  border-radius: 9999px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  transition:
    background-color var(--rin-motion-fast),
    border-color var(--rin-motion-fast),
    box-shadow var(--rin-motion-fast),
    color var(--rin-motion-fast);
  &:disabled {
    opacity: 0.45;
  }
}
.admin-pagination-btn {
  min-width: 2rem;
  padding-inline: 0.5rem;
  border: none;
  background: transparent;
  color: var(--rin-text);
  font-weight: 500;
  cursor: pointer;
  &:hover:not(:disabled):not([data-active="true"]) {
    background: color-mix(in srgb, var(--rin-text) 7%, transparent);
  }
  &:focus-visible {
    outline: 2px solid var(--rin-accent);
    outline-offset: 1px;
  }
  &:disabled {
    cursor: not-allowed;
  }
  &[data-active="true"] {
    background: var(--rin-accent);
    color: var(--rin-accent-foreground);
    font-weight: 600;
    cursor: text;
    &:hover:not(:disabled) {
      box-shadow: 0 0 0 2px color-mix(in srgb, var(--rin-accent) 22%, transparent);
    }
  }
}
.admin-pagination-nav { padding-inline: 0; }
.admin-pagination-ellipsis, .admin-pagination-total { color: var(--rin-text-muted); user-select: none; }
.admin-pagination-ellipsis { min-width: 1.5rem; }
.admin-pagination-total { display: none; padding-inline: 0.125rem 0.25rem; white-space: nowrap; }
.admin-pagination-edit-input {
  width: 2.75rem;
  height: 2rem;
  padding-inline: 0.375rem;
  border: 1.5px solid var(--rin-accent);
  background: var(--rin-surface);
  color: var(--rin-text);
  font-size: 0.75rem;
  font-weight: 600;
  text-align: center;
  outline: none;
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--rin-accent) 18%, transparent);
}
@media (max-width: 640px) {
  .admin-pagination-list > .admin-pagination-btn:not([data-active="true"]),
  .admin-pagination-ellipsis {
    display: none;
  }
  .admin-pagination-total {
    display: inline-flex;
  }
}
@media (max-width: 640px), (pointer: coarse) {
  .admin-pagination-edit-input {
    font-size: 1rem;
    height: 2.5rem;
    width: 3.25rem;
  }
}
</style>
