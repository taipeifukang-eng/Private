<script setup lang="ts">
import GaShell from "../../components/ga/GaShell.vue";
import { openGaPage, useGaGuard } from "../../lib/ga";
import { useSession, type WorkTab } from "../../stores";

// 整併第一批 A1：舊的「新增設備」單筆表單已關閉（後端也會拒絕），新增設備一律走「商品與財產 → 期初建檔」的單筆新增，
// 這樣才會有品號、設備卡號與財產編號。這一頁只留說明與前往按鈕。
const props = defineProps<{ tab: WorkTab }>();
const allowed = useGaGuard(props.tab);
const session = useSession();
const canOpen = () => session.data?.capabilities?.gaPropertyRegister === true;
function goOpening() {
  openGaPage("ga-property-opening", undefined, { mode: "single" });
}
</script>

<template>
  <header class="page-heading">
    <div>
      <p class="eyebrow">總務服務中心 / 設備管理</p>
      <h1>新增設備</h1>
    </div>
  </header>
  <GaShell :tab="tab" :crumbs="['總務服務中心', '設備管理', '新增設備']">
    <p v-if="!allowed" class="notice error" role="alert">你沒有使用這個頁面的權限。</p>
    <section v-else class="moved" data-testid="equipment-create-moved">
      <p>新增設備請改用「商品與財產 → 期初建檔」的單筆新增，才會有品號與財產編號。</p>
      <p class="muted">系統會依品類自動給品號、設備卡號，並依金額判斷要不要給財產編號；建好後到「建檔確認」檢查並確認。</p>
      <p v-if="!canOpen()" class="notice" role="status">你目前沒有期初建檔的使用權限，請聯絡總務主管開通。</p>
      <div><button type="button" class="primary" :disabled="!canOpen()" data-testid="go-property-opening" @click="goOpening">前往期初建檔（單筆新增）</button></div>
    </section>
  </GaShell>
</template>

<style scoped>
.moved { max-width: 640px; display: grid; gap: 12px; padding: 16px; border: 1px solid var(--line); border-radius: 6px; background: var(--surface); }
.moved p { margin: 0; }
</style>
