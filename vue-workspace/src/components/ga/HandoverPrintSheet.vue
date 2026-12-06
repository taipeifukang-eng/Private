<script setup lang="ts">
import GaPrintOutput from "./GaPrintOutput.vue";
import { printDateTime, usePrintJob } from "../../lib/ga-print";
import { CHECK_STATUS_LABEL, HANDOVER_STATUS_LABEL, itemSpec, type HandoverDetail } from "../../lib/ga-handovers";

// 店長交接單列印版（A4 直式）：門市、交出／接收店長、設備清單與雙方點收結果、雙方簽名圖與簽名時間，結案資訊。
// 尚未簽名的欄位留空白，可印出後手簽。
defineProps<{ d: HandoverDetail }>();
const job = usePrintJob();
const printedAt = () => printDateTime(new Date().toISOString());
const state = (s: string) => (CHECK_STATUS_LABEL as Record<string, string>)[s] || s;
</script>

<template>
  <button type="button" data-testid="handover-print" @click="job.run()">列印交接單</button>
  <GaPrintOutput v-if="job.active.value" page="portrait" :footer="`店長交接單 ${d.handover_no}　列印 ${printedAt()}`">
    <div class="hp-sheet" data-testid="handover-print-sheet">
      <h1>店長交接單</h1>
      <p class="hp-sub">{{ d.handover_no }}　狀態：{{ HANDOVER_STATUS_LABEL[d.status] || d.status }}　建立：{{ printDateTime(d.created_at) }}（{{ d.created_by_name || "—" }}）</p>
      <table class="hp-info">
        <tbody>
          <tr><th>門市</th><td>{{ d.store_name }}</td><th>設備件數</th><td>{{ d.items.length }} 件</td></tr>
          <tr><th>交出店長</th><td>{{ d.out_name }}</td><th>接收店長</th><td>{{ d.in_name }}</td></tr>
          <tr v-if="d.note"><th>備註</th><td colspan="3">{{ d.note }}</td></tr>
          <tr v-if="d.status === 'CLOSED'"><th>結案</th><td colspan="3">{{ d.closed_by_name }}　{{ printDateTime(d.closed_at) }}<template v-if="d.closed_note">　{{ d.closed_note }}</template></td></tr>
          <tr v-if="d.status === 'CANCELED'"><th>取消</th><td colspan="3">{{ d.canceled_by_name }}　{{ printDateTime(d.canceled_at) }}　原因：{{ d.canceled_reason }}</td></tr>
        </tbody>
      </table>
      <table class="hp-items">
        <colgroup><col style="width: 10mm" /><col /><col style="width: 34mm" /><col style="width: 26mm" /><col style="width: 28mm" /><col style="width: 28mm" /></colgroup>
        <thead><tr><th>#</th><th>設備名稱／規格</th><th>設備卡號</th><th>財產編號</th><th>交出店長點收</th><th>接收店長點收</th></tr></thead>
        <tbody>
          <tr v-for="(i, n) in d.items" :key="i.id" data-testid="handover-print-row">
            <td class="c">{{ n + 1 }}</td>
            <td><b>{{ i.name }}</b><br /><small>{{ itemSpec(i) }}</small></td>
            <td class="mono">{{ i.asset_code || "" }}</td>
            <td class="mono">{{ i.property_no || "" }}</td>
            <td>{{ i.out_status === "PENDING" ? "□ 無誤　□ 差異" : state(i.out_status) }}<template v-if="i.out_note"><br /><small>{{ i.out_note }}</small></template></td>
            <td>{{ i.in_status === "PENDING" ? "□ 無誤　□ 差異" : state(i.in_status) }}<template v-if="i.in_note"><br /><small>{{ i.in_note }}</small></template></td>
          </tr>
          <tr v-if="!d.items.length"><td colspan="6" class="c">這間門市沒有設備紀錄</td></tr>
        </tbody>
      </table>
      <p class="hp-decl">雙方店長確認上列設備已逐項點收，數量與狀況如上所記。</p>
      <div class="hp-sign">
        <div>
          <span>交出店長簽名　{{ d.out_name }}</span>
          <i><img v-if="d.out_signature" :src="d.out_signature" alt="交出店長簽名" /></i>
          <small>簽名時間：{{ d.out_signed_at ? printDateTime(d.out_signed_at) : "　　年　　月　　日　　時　　分" }}</small>
        </div>
        <div>
          <span>接收店長簽名　{{ d.in_name }}</span>
          <i><img v-if="d.in_signature" :src="d.in_signature" alt="接收店長簽名" /></i>
          <small>簽名時間：{{ d.in_signed_at ? printDateTime(d.in_signed_at) : "　　年　　月　　日　　時　　分" }}</small>
        </div>
      </div>
    </div>
  </GaPrintOutput>
</template>

<style>
@media print {
  .hp-sheet h1 { font-size: 18pt; margin: 0 0 1mm; text-align: center; }
  .hp-sub { text-align: center; margin: 0 0 4mm; color: #444; font-size: 9pt; }
  .hp-sheet table { margin-bottom: 4mm; table-layout: fixed; }
  .hp-sheet th, .hp-sheet td { border: 1px solid #555; padding: 1.8mm 2mm; text-align: left; vertical-align: top; overflow-wrap: anywhere; word-break: break-word; }
  .hp-sheet th { background: #e5e7eb; }
  .hp-sheet tbody tr:last-child th, .hp-sheet tbody tr:last-child td { border-bottom: 1px solid #555; }
  .hp-info th { width: 22mm; white-space: nowrap; }
  .hp-items td.c { white-space: nowrap; }
  .hp-items { font-size: 9pt; }
  .hp-items td.c { text-align: center; }
  .hp-items td.mono { font-family: Consolas, "Courier New", monospace; }
  .hp-items small { color: #444; }
  .hp-decl { margin: 4mm 0; }
  .hp-sign { display: grid; grid-template-columns: 1fr 1fr; gap: 10mm; margin-top: 4mm; break-inside: avoid; }
  .hp-sign span { font-weight: 700; display: block; }
  .hp-sign i { display: block; height: 28mm; border-bottom: 1px solid #111; margin: 2mm 0; }
  .hp-sign img { max-height: 26mm; max-width: 100%; }
}
</style>
