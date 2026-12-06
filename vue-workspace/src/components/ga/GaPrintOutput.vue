<script setup lang="ts">
import { computed } from "vue";

// A4 列印區外殼：Teleport 到 body，螢幕上看不到；列印時只留這一塊（其餘版面一律隱藏）。
// page：portrait 直式、landscape 橫式（欄位多的表格用橫式）。footer：頁尾左側文字（頁碼固定在右下）。
const props = defineProps<{ page?: "portrait" | "landscape"; footer?: string }>();
const orientation = computed(() => props.page || "portrait");
const pageCss = computed(() => {
  const foot = (props.footer || "").replace(/[\\"\n\r]/g, " ");
  return `@page ga-${orientation.value}{size:A4 ${orientation.value};margin:${orientation.value === "landscape" ? "10mm 10mm 14mm" : "14mm 12mm 16mm"};@bottom-left{content:"${foot}";font-size:8pt;color:#555}@bottom-right{content:"第 " counter(page) " 頁 / 共 " counter(pages) " 頁";font-size:8pt;color:#555}}`;
});
</script>

<template>
  <Teleport to="body">
    <div class="ga-print-output" :class="'ga-' + orientation" data-testid="ga-print-output">
      <component :is="'style'">{{ pageCss }}</component>
      <slot />
    </div>
  </Teleport>
</template>

<style>
.ga-print-output { display: none; }
@media print {
  html:has(.ga-print-output) { background: #fff !important; }
  body:has(> .ga-print-output) { background: #fff !important; height: auto !important; overflow: visible !important; }
  body:has(> .ga-print-output) > *:not(.ga-print-output) { display: none !important; }
  .ga-print-output { display: block !important; color: #111; background: #fff; font-family: Arial, "Noto Sans TC", "Microsoft JhengHei", sans-serif; font-size: 10pt; line-height: 1.35; }
  .ga-print-output.ga-landscape { page: ga-landscape; }
  .ga-print-output.ga-portrait { page: ga-portrait; }
  .ga-print-output * { print-color-adjust: exact; -webkit-print-color-adjust: exact; }
  .ga-print-output table { width: 100%; border-collapse: collapse; }
  .ga-print-output tr { break-inside: avoid; }
  .ga-print-output thead { display: table-header-group; }
  .ga-print-output img { max-width: 100%; }
}
</style>
