<script setup lang="ts">
import { useAdminI18n } from "@openrin/admin-runtime";
import { RinButton } from "@openrin/ui";
import { ChevronLeft, ChevronRight } from "lucide-vue-next";
import { computed, nextTick, ref, useId } from "vue";
import { buildPaginationSlots, clampPage, parseJumpPage } from "../lib/pagination.ts";

const props = withDefaults(
  defineProps<{
    page: number;
    pageSize: number;
    total: number;
    loading?: boolean;
    sticky?: boolean;
    scrollOnChange?: boolean;
  }>(),
  {
    loading: false,
    sticky: true,
    scrollOnChange: true,
  },
);

const emit = defineEmits<{
  change: [page: number];
}>();

const { t } = useAdminI18n();
const rootRef = ref<HTMLElement | null>(null);
const jumpInput = ref("");
const jumpInputId = useId();

const safePageSize = computed(() => Math.max(1, props.pageSize));
const totalPages = computed(() => Math.max(1, Math.ceil(props.total / safePageSize.value)));
const currentPage = computed(() => clampPage(props.page, totalPages.value));
const showPagination = computed(() => props.total > safePageSize.value);
const showJump = computed(() => totalPages.value > 7);
const slots = computed(() => buildPaginationSlots(currentPage.value, totalPages.value));

function findScrollContainer(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const canScroll = node.scrollHeight > node.clientHeight || node.scrollTop > 0;
    if (node.classList.contains("admin-main") && canScroll) {
      return node;
    }
    const style = window.getComputedStyle(node);
    if ((style.overflowY === "auto" || style.overflowY === "scroll") && canScroll) {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

function scrollToTop() {
  if (typeof window === "undefined" || !props.scrollOnChange) return;
  const container = findScrollContainer(rootRef.value);
  if (container) {
    container.scrollTo({ top: 0, behavior: "instant" });
    return;
  }
  window.scrollTo({ top: 0, behavior: "instant" });
}

function go(next: number) {
  const clamped = clampPage(next, totalPages.value);
  if (clamped !== props.page && !props.loading) {
    emit("change", clamped);
    if (props.scrollOnChange) {
      void nextTick().then(scrollToTop);
    }
  }
}

function submitJump() {
  if (props.loading) return;
  const target = parseJumpPage(jumpInput.value, totalPages.value);
  jumpInput.value = "";
  if (target !== null) {
    go(target);
  }
}
</script>

<template>
  <nav
    v-if="showPagination"
    ref="rootRef"
    class="admin-pagination"
    :class="{ 'admin-pagination--sticky': props.sticky }"
    :aria-label="t('common.pagination')"
  >
    <div class="admin-pagination-pages">
      <button
        type="button"
        class="admin-pagination-btn admin-pagination-nav"
        :disabled="props.loading || currentPage <= 1"
        :aria-label="t('common.prevPage')"
        :title="t('common.prevPage')"
        @click="go(currentPage - 1)"
      >
        <ChevronLeft :size="15" />
      </button>

      <div class="admin-pagination-list">
        <template v-for="slot in slots" :key="slot.key">
          <span v-if="slot.type === 'ellipsis'" class="admin-pagination-ellipsis" aria-hidden="true">
            …
          </span>
          <button
            v-else
            type="button"
            class="admin-pagination-btn"
            :data-active="slot.page === currentPage ? 'true' : undefined"
            :aria-current="slot.page === currentPage ? 'page' : undefined"
            :aria-label="t('common.pageNumber', { page: slot.page })"
            :disabled="props.loading"
            @click="go(slot.page)"
          >
            {{ slot.page }}
          </button>
        </template>
      </div>

      <span
        class="admin-pagination-compact rin-text"
        data-size="xs"
        data-tone="muted"
        :aria-label="t('common.pageInfo', { page: currentPage, totalPages })"
      >
        {{ currentPage }} / {{ totalPages }}
      </span>

      <button
        type="button"
        class="admin-pagination-btn admin-pagination-nav"
        :disabled="props.loading || currentPage >= totalPages"
        :aria-label="t('common.nextPage')"
        :title="t('common.nextPage')"
        @click="go(currentPage + 1)"
      >
        <ChevronRight :size="15" />
      </button>
    </div>

    <form v-if="showJump" class="admin-pagination-jump" @submit.prevent="submitJump">
      <label class="admin-pagination-jump-label" :for="jumpInputId">
        {{ t("common.jumpToPage") }}
      </label>
      <input
        :id="jumpInputId"
        v-model="jumpInput"
        type="number"
        inputmode="numeric"
        :min="1"
        :max="totalPages"
        :disabled="props.loading"
        :placeholder="String(currentPage)"
        class="admin-pagination-jump-input"
        :aria-label="t('common.jumpToPage')"
      />
      <RinButton
        type="submit"
        size="sm"
        variant="secondary"
        :disabled="props.loading || !jumpInput.trim()"
      >
        {{ t("common.go") }}
      </RinButton>
    </form>
  </nav>
</template>

<style scoped lang="less">
.admin-pagination {
  display: flex;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
  gap: 0.5rem 0.875rem;
  padding: 0.5rem 0;
}

.admin-pagination--sticky {
  position: sticky;
  bottom: 0;
  z-index: 15;
  background: var(--rin-surface);
  border-top: 1px solid var(--rin-border);
  padding: 0.625rem 0.75rem;
}

.admin-pagination-pages,
.admin-pagination-list {
  display: inline-flex;
  align-items: center;
  gap: 0.25rem;
}

.admin-pagination-btn {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  box-sizing: border-box;
  min-width: var(--rin-control-h-sm);
  height: var(--rin-control-h-sm);
  padding-inline: 0.5rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);
  color: var(--rin-text);
  font-size: 0.75rem;
  font-weight: 500;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  cursor: pointer;
  transition:
    background-color var(--rin-motion-fast),
    border-color var(--rin-motion-fast),
    color var(--rin-motion-fast);

  &:hover:not(:disabled):not([data-active="true"]) {
    background: var(--rin-surface-muted);
    border-color: var(--rin-text-muted);
  }
  &:focus-visible {
    outline: 2px solid color-mix(in srgb, var(--rin-accent) 45%, transparent);
    outline-offset: 1px;
  }
  &:disabled {
    opacity: 0.45;
    cursor: not-allowed;
  }
  &[data-active="true"] {
    background: var(--rin-accent);
    border-color: var(--rin-accent);
    color: var(--rin-accent-foreground);
    font-weight: 600;
  }
}

.admin-pagination-nav {
  padding-inline: 0;
}

.admin-pagination-ellipsis {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-width: 1.5rem;
  height: var(--rin-control-h-sm);
  color: var(--rin-text-muted);
  font-size: 0.75rem;
  user-select: none;
}

.admin-pagination-compact {
  display: none;
  min-width: 3.5rem;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.admin-pagination-jump {
  display: inline-flex;
  align-items: center;
  gap: 0.375rem;
}
.admin-pagination-jump-label {
  font-size: 0.75rem;
  color: var(--rin-text-muted);
  white-space: nowrap;
}
.admin-pagination-jump-input {
  box-sizing: border-box;
  width: 4rem;
  height: var(--rin-control-h-sm);
  padding-inline: 0.5rem;
  border-radius: var(--rin-radius-md);
  border: 1px solid var(--rin-border);
  background: var(--rin-surface);
  color: var(--rin-text);
  font-size: 0.75rem;
  font-variant-numeric: tabular-nums;
  text-align: center;
  appearance: textfield;
  transition: border-color var(--rin-motion-fast);
  &::-webkit-outer-spin-button,
  &::-webkit-inner-spin-button {
    -webkit-appearance: none;
    margin: 0;
  }
  &:hover:not(:disabled) {
    border-color: var(--rin-text-muted);
  }
  &:focus {
    border-color: var(--rin-accent);
    outline: none;
  }
  &:disabled {
    opacity: 0.45;
  }
}

@media (max-width: 640px) {
  .admin-pagination-list {
    display: none;
  }

  .admin-pagination-compact {
    display: inline-flex;
    align-items: center;
    justify-content: center;
  }
}
</style>
