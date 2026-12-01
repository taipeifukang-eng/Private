<script setup lang="ts">
import { computed } from "vue";
import { SPLIT_SHARED_NOTE, buyerLabel, money, splitPreviewText, type BuyerGroup } from "../../../../lib/workspace/general-affairs/utility-buyer-rules";

// 依買受人拆單的預覽：建立水電請款單前，依已勾選帳單的買受人分組，顯示「將產生 N 張請款單：A x 張 NT$…」。
// 只有一組時行為與以前的單張建立相同（只顯示買受人）。分組與順序由 groupBillsByBuyer 決定（與伺服端一次建立多張的順序一致）。
const props = defineProps<{ groups: BuyerGroup[] }>();
const text = computed(() => splitPreviewText(props.groups));
const single = computed(() => (props.groups.length === 1 ? props.groups[0] : null));
const label = (g: BuyerGroup) => buyerLabel({ name: g.name, tax_id: g.tax_id }) || "（未指定買受人）";
</script>

<template>
  <section v-if="groups.length" class="usp" data-testid="pu-split-preview" :data-count="groups.length">
    <p v-if="single" data-testid="pu-split-single">買受人：<strong>{{ label(single) }}</strong></p>
    <template v-else>
      <p class="usp-head" data-testid="pu-split-text"><strong>{{ text }}</strong></p>
      <ul class="usp-list" data-testid="pu-split-groups">
        <li v-for="g in groups" :key="g.buyer_company_id || 'none'" data-testid="pu-split-group" :data-buyer="g.buyer_company_id || ''">
          <span class="usp-name">{{ label(g) }}</span><span class="usp-n">{{ g.bill_count }} 張</span><span class="usp-amt">{{ money(g.amount) }}</span>
        </li>
      </ul>
    </template>
    <p class="muted usp-note" data-testid="pu-split-note">{{ SPLIT_SHARED_NOTE }}</p>
  </section>
</template>

<style scoped>
.usp { border: 1px solid #b9d3c4; border-radius: 8px; background: #f1f8f4; padding: 10px 14px; display: grid; gap: 6px; min-width: 0; }
.usp p { margin: 0; overflow-wrap: anywhere; }
.usp-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 4px; }
.usp-list li { display: grid; grid-template-columns: minmax(0, 1fr) auto auto; gap: 4px 14px; align-items: baseline; padding: 4px 0; border-top: 1px dashed #c9dccf; }
.usp-name { overflow-wrap: anywhere; }
.usp-n, .usp-amt { white-space: nowrap; text-align: right; }
.usp-note { font-size: 13px; }
@media (max-width: 700px) {
  .usp-list li { grid-template-columns: minmax(0, 1fr) auto; }
  .usp-name { grid-column: 1 / -1; font-weight: 600; }
}
</style>
