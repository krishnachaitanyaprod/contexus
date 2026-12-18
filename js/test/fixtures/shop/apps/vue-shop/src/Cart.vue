<template>
  <ul><li v-for="i in items">{{ i }}</li></ul>
</template>

<script setup lang="ts">
import { ref } from 'vue';

const items = ref([]);

async function load() {
  const res = await fetch('/api/cart');
  items.value = await res.json();
}
load();
</script>
