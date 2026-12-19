<script setup lang="ts">
import { adminRootComponents } from "@openrin/admin-runtime";
import { RinConfirmHost, RinToaster } from "@openrin/ui";
</script>

<template>
  <RouterView />
  <RinToaster />
  <RinConfirmHost />
  <component v-for="item in adminRootComponents" :key="item.id" :is="item.component" />
</template>
