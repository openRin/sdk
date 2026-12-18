<script setup lang="ts">
import {
  coreApi,
  ensureCurrentUser,
  getAdminSlotItems,
  setSessionUser,
  toastApiError,
  useAdminI18n,
} from "@openrin/admin-runtime";
import { PluginSlot } from "@openrin/admin-ui";
import type { AuthMethodPublicDTO, UserDTO } from "@openrin/contracts";
import { RinButton, RinCard, RinColumn, RinInput, RinLocaleMenu } from "@openrin/ui";
import { computed, onMounted, ref } from "vue";
import { useRoute, useRouter } from "vue-router";
import { fetchAuthMethods } from "./api.ts";
import {
  appendRedirectParam,
  resolveAuthMethodIcon,
  resolveAuthMethodLabel,
} from "./auth-helpers.ts";

const route = useRoute();
const router = useRouter();
const { t, locale, localeMenuItems, setLocale } = useAdminI18n();

const username = ref("");
const password = ref("");
const submitting = ref(false);
const passwordEnabled = ref(true);
const authMethods = ref<AuthMethodPublicDTO[]>([]);

const redirectMethods = computed(() =>
  authMethods.value
    .filter((method): method is AuthMethodPublicDTO & { startUrl: string } =>
      Boolean(method.startUrl),
    )
    .sort((a, b) => a.order - b.order),
);

const hasSlotMethods = computed(() => getAdminSlotItems("login:methods").length > 0);
const hasExtraMethods = computed(() => redirectMethods.value.length > 0 || hasSlotMethods.value);

const loginRedirectTarget = computed(() => {
  const queryRedirect = route.query.redirect;
  if (
    typeof queryRedirect === "string" &&
    queryRedirect.startsWith("/") &&
    !queryRedirect.startsWith("//")
  ) {
    return queryRedirect;
  }
  return router.resolve("/").href || "/admin/";
});

onMounted(() => {
  void fetchAuthMethods()
    .then((res) => {
      passwordEnabled.value = res.passwordEnabled;
      authMethods.value = res.methods ?? [];
    })
    .catch(() => {
      authMethods.value = [];
    });
});

async function onAuthenticated(user?: UserDTO) {
  const verified = await ensureCurrentUser(true);
  if (!verified && user) {
    setSessionUser(user);
  }
  await router.replace("/");
}

async function handleSubmit() {
  submitting.value = true;
  try {
    const res = await coreApi.login({
      username: username.value,
      password: password.value,
    });
    await onAuthenticated(res.user);
  } catch (err) {
    toastApiError(err, t("common.error"));
  } finally {
    submitting.value = false;
  }
}
</script>

<template>
  <div class="admin-auth-screen">
    <div class="auth-locale-corner">
      <RinLocaleMenu :items="localeMenuItems" :aria-label="t('common.language')" @select="setLocale" />
    </div>

    <RinCard variant="elevated" padding="lg" class="admin-auth-card">
      <RinColumn :gap="5">
        <h1 class="rin-text" data-size="xl" data-weight="semibold">{{ t("auth.loginTitle") }}</h1>

        <form v-if="passwordEnabled" @submit.prevent="handleSubmit">
          <RinColumn :gap="4">
            <RinInput
              id="login-user"
              v-model="username"
              :label="t('auth.username')"
              autocomplete="username"
              required
            />
            <RinInput
              id="login-pass"
              v-model="password"
              type="password"
              :label="t('auth.password')"
              autocomplete="current-password"
              required
            />

            <RinButton type="submit" class="auth-submit-btn" :disabled="submitting">
              {{ submitting ? t("auth.signingIn") : t("auth.signIn") }}
            </RinButton>
          </RinColumn>
        </form>

        <div v-if="passwordEnabled && hasExtraMethods" class="auth-divider">
          <span>{{ t("auth.orContinueWith") }}</span>
        </div>

        <RinColumn v-if="hasExtraMethods" :gap="2">
          <RinButton
            v-for="method in redirectMethods"
            :key="method.id"
            as="a"
            variant="secondary"
            class="auth-method-btn"
            :href="appendRedirectParam(method.startUrl, loginRedirectTarget)"
          >
            <component :is="resolveAuthMethodIcon(method)" :size="16" />
            <span>
              {{ t("auth.continueWithProvider", { provider: resolveAuthMethodLabel(method, locale) }) }}
            </span>
          </RinButton>

          <PluginSlot name="login:methods" :slot-props="{ submitting, onAuthenticated }" />
        </RinColumn>
      </RinColumn>
    </RinCard>
  </div>
</template>

<style scoped lang="less">
.auth-locale-corner {
  position: fixed;
  top: 1rem;
  right: 1rem;
  z-index: 40;
}

.auth-submit-btn,
.auth-method-btn {
  width: 100%;
  justify-content: center;
}

.auth-divider {
  display: flex;
  align-items: center;
  gap: 0.75rem;
  color: var(--rin-text-muted);
  font-size: 0.75rem;

  &::before,
  &::after {
    content: "";
    flex: 1 1 0%;
    height: 1px;
    background: var(--rin-border);
  }
}
</style>
