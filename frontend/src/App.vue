<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted } from "vue";
import { useRoute, useRouter } from "vue-router";
import IconSprite from "./components/ui/IconSprite.vue";
import OverlayHost from "./components/ui/OverlayHost.vue";
import Sidebar from "./components/Sidebar.vue";
import AccessCodeModal from "./components/AccessCodeModal.vue";
const route = useRoute();
const router = useRouter();
const appChrome = computed(() => route.meta.chrome === "app");
let off: (() => void) | undefined;
onMounted(() => { off = window.trainer?.onMenu((c) => { if (c === "nav-back") router.back(); else if (c === "nav-forward") router.forward(); else if (/^(open-today|nav-today|coach[:-]today)$/.test(c)) router.push("/today"); }); });
onBeforeUnmount(() => off?.());
</script>
<template>
  <IconSprite />
  <div class="fake-lights" aria-hidden="true"><i /><i /><i /></div>
  <div v-if="appChrome" class="app">
    <Sidebar />
    <main class="app-main"><RouterView v-slot="{ Component }"><component :is="Component" /></RouterView></main>
  </div>
  <RouterView v-else v-slot="{ Component }"><component :is="Component" :key="route.fullPath" /></RouterView>
  <AccessCodeModal />
  <OverlayHost />
</template>
<style>
.app { display: flex; height: 100%; overflow: clip; }
.app-main { flex: 1; min-width: 0; min-height: 0; display: flex; flex-direction: column; background: var(--c-surface); overflow: clip; }
.fake-lights { display: none; }
:root[data-fake-mac="1"] .fake-lights { display: flex; }
</style>
