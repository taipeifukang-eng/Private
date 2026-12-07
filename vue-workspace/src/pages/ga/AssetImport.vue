<script setup lang="ts">
import GaShell from "../../components/ga/GaShell.vue";
import { openGaPage, useGaGuard } from "../../lib/ga";
import { useSession, type WorkTab } from "../../stores";

// 整併第二批：舊的 Excel 匯入（Q29）整頁停用，資料庫也已全部拒收。設備與設施（管理分類 07）一律走「商品與財產 → 期初建檔」，
// 才會有品號、品類卡號（品類 4 碼＋取得日期＋流水）與財產編號。這一頁只留說明與前往按鈕，不會有任何請求。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
const session = useSession();
const canOpen = () => session.data?.capabilities?.gaPropertyRegister === true;
function goOpening() {
  openGaPage("ga-property-opening");
}
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 設備管理</p>
      <h1>Excel 匯入已停用</h1>
    </div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '設備管理', 'Excel 匯入']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <section v-else class="moved" data-testid="asset-import-retired">
      <p>設備與設施的 Excel 匯入已停用，請改用「商品與財產 → 期初建檔」：可以下載填寫範本、整批匯入，也可以單筆新增。</p>
      <p class="muted">設施（招牌、空調、貨櫃、整修）和設備一樣是設備卡，品類選 SIGN、AIRC、CNTR、RENO 之一即可。</p>
      <p v-if="!canOpen()" class="notice" role="status">你目前沒有期初建檔的使用權限，請聯絡總務主管開通。</p>
      <div><button type="button" class="primary" :disabled="!canOpen()" data-testid="go-property-opening" @click="goOpening">前往期初建檔</button></div>
    </section>
  </GaShell>
</template>

<style scoped>
.moved { max-width: 640px; display: grid; gap: 12px; padding: 16px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); }
.moved p { margin: 0; }
</style>
