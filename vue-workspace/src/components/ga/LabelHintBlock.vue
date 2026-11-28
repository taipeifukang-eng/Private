<script setup lang="ts">
import { computed, ref } from "vue";
import Modal from "../Modal.vue";
import { hasLabelHint, type LabelHint } from "../../../../lib/workspace/general-affairs/label-hint-rules";

// F3 型號的貼標位置說明與範例圖：店長貼標待辦卡與總務標籤列印頁（畫面上）共用。沒有說明也沒有圖就整塊不顯示；圖可點開放大。
// 列印頁用的 no-print 類別由呼叫端加（標籤貼紙版面不受影響）。
const props = defineProps<{ hint: LabelHint | null | undefined; compact?: boolean }>();
const show = computed(() => hasLabelHint(props.hint));
const zoom = ref(false);
</script>

<template>
  <section v-if="show" class="label-hint no-print" :class="{ compact }" data-testid="label-hint" aria-label="貼標位置說明">
    <strong class="title">貼標位置說明</strong>
    <p v-if="hint!.note" class="note" data-testid="label-hint-note">{{ hint!.note }}</p>
    <template v-if="hint!.image">
      <button v-if="hint!.image.url" type="button" class="thumb" data-testid="label-hint-zoom" aria-label="放大貼標位置範例圖" @click="zoom = true">
        <img :src="hint!.image.url" :alt="`貼標位置範例圖：${hint!.image.file_name}`" data-testid="label-hint-image" />
        <span class="cap">點圖放大</span>
      </button>
      <p v-else class="muted" data-testid="label-hint-image-missing">範例圖暫時無法顯示（{{ hint!.image.file_name }}）</p>
    </template>
    <Modal v-if="zoom && hint!.image?.url" title="貼標位置範例圖" @cancel="zoom = false">
      <div class="zoom">
        <img :src="hint!.image.url" alt="貼標位置範例圖（放大）" data-testid="label-hint-zoom-image" />
        <div class="dialog-actions"><button type="button" class="primary" data-testid="label-hint-zoom-close" @click="zoom = false">關閉</button></div>
      </div>
    </Modal>
  </section>
</template>

<style scoped>
.label-hint { display: grid; gap: 6px; border: 1px dashed var(--primary); border-radius: 8px; padding: 10px 12px; background: var(--soft); min-width: 0; }
.title { font-size: 13px; color: var(--primary); }
.note { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.6; font-size: 14px; }
.thumb { display: grid; gap: 2px; justify-items: start; padding: 0; border: 0; background: transparent; min-height: 44px; cursor: zoom-in; width: 100%; }
.thumb img { width: 100%; max-height: 40vh; object-fit: contain; border-radius: 6px; border: 1px solid var(--line); background: #fff; }
.cap { font-size: 12px; color: var(--muted); }
.compact .thumb img { max-height: 120px; }
.compact .note { font-size: 12px; }
.zoom { display: grid; gap: 12px; max-width: 92vw; }
.zoom img { max-width: 100%; max-height: 75vh; object-fit: contain; margin: 0 auto; }
@media print { .no-print { display: none !important; } }
</style>
