<script setup lang="ts">
// 圖表分頁：合計三張（營業額、毛利、淨利）＋營收與健保分開的四張圓餅（全區＝每片一個督導區；選督導＝每片一家門市）＋數字表＋下載 PNG。
// 已鎖定：用鎖定當時的快照（之後督導換區、改名都不影響）。未鎖定：只有管理權限者看得到預覽。
import { computed, ref, watch } from "vue";
import PnlSeg from "./PnlSeg.vue";
import { buildLockSnapshot, type LockSnapshot } from "../../../../lib/workspace/supervisor-pnl/calc";
import { pnlApi, pnlErrorText, type PnlData } from "../../lib/supervisor-pnl-api";
import { periodLabel, periodMonths, visibleStores, type PeriodKind } from "../../lib/supervisor-pnl-view";
import {
  buildChart,
  chartFileName,
  chartScopes,
  chartSvg,
  CHART_GROUPS,
  CHART_RATES,
  fmtFull,
  fmtShare,
  fmtShort,
  layoutPie,
  pieOf,
  rateOf,
  PIE_H,
  PIE_W,
  shareText,
  type PieArc,
} from "../../lib/supervisor-pnl-chart";

const props = defineProps<{ data: PnlData; lockedAtText: string }>();

const ALL = "\u0000all";
const scope = ref(ALL);
const per = ref<PeriodKind>("y");
const pick = ref(0);
const error = ref("");
const loading = ref(false);
const snap = ref<LockSnapshot | null>(null);
const allowed = computed(() => props.data.locked || props.data.caps.manage);
const lockId = computed(() =>
  props.data.locked ? ([...props.data.locks].sort((a, b) => b.at.localeCompare(a.at)).find((l) => l.action === "lock")?.id ?? "") : "",
);

let seq = 0;
async function refresh() {
  const n = ++seq;
  const d = props.data;
  error.value = "";
  snap.value = null;
  loading.value = false;
  if (!allowed.value) return;
  if (!d.locked) {
    // 與鎖定時伺服器用同一個函式，預覽數字＝現在鎖定會存下的數字
    snap.value = buildLockSnapshot({
      year: d.year,
      template: d.template,
      stores: visibleStores(d.stores, d.rows).map((s) => ({ id: s.id, code: s.code, shortName: s.shortName, supervisorName: s.supervisorName })),
      rows: d.rows,
    });
    return;
  }
  loading.value = true;
  try {
    if (!lockId.value) throw new Error("找不到本年度的鎖定紀錄");
    const res = await pnlApi.lock(lockId.value);
    if (n !== seq) return;
    if (!res.snapshot?.stores) throw new Error("這筆鎖定紀錄沒有定案快照");
    snap.value = res.snapshot as LockSnapshot;
  } catch (e) {
    if (n === seq) error.value = pnlErrorText(e);
  } finally {
    if (n === seq) loading.value = false;
  }
}
// 點選儲存成功時父頁只換 data.rows（不換整個 data），兩個都要看，預覽才會跟著更新
watch([() => props.data, () => props.data.rows], refresh, { immediate: true });

const scopes = computed(() => (snap.value ? chartScopes(snap.value) : []));
watch(scopes, (list) => {
  if (list.length && scope.value !== ALL && !list.some((s) => s.key === scope.value)) scope.value = ALL;
});
const isAll = computed(() => scope.value === ALL);
const scopeName = computed(() => (isAll.value ? "全區" : `${scopes.value.find((s) => s.key === scope.value)?.name ?? ""}督導區`));
const plabel = computed(() => periodLabel(per.value, pick.value));
const pickOptions = computed(() =>
  per.value === "m" ? Array.from({ length: 12 }, (_, i) => `${i + 1} 月`) : Array.from({ length: 4 }, (_, i) => `Q${i + 1}（${i * 3 + 1}～${i * 3 + 3} 月）`),
);
function setPer(v: string) {
  per.value = v as PeriodKind;
  pick.value = 0;
}

const chart = computed(() => (snap.value ? buildChart(snap.value, isAll.value ? null : scope.value, periodMonths(per.value, pick.value)) : null));
const groups = computed(() =>
  chart.value
    ? CHART_GROUPS.map((g) => ({
        ...g,
        pies: g.metrics.map((m) => {
          const pie = pieOf(chart.value!, m.key);
          return { ...m, pie, arcs: layoutPie(pie) };
        }),
      }))
    : [],
);
const unit = computed(() => (isAll.value ? "督導區" : "門市"));

/* ---------------- 滑過提示：每張圖同一個督導區／門市一起突顯 ---------------- */
const hover = ref<string | null>(null);
const tip = ref<{ x: number; y: number; arc: PieArc; title: string } | null>(null);
function move(e: PointerEvent, arc: PieArc, title: string) {
  hover.value = arc.key;
  tip.value = { x: Math.min(e.clientX + 14, window.innerWidth - 210), y: Math.min(e.clientY + 14, window.innerHeight - 90), arc, title };
}
function leave() {
  hover.value = null;
  tip.value = null;
}
function open(key: string) {
  if (!isAll.value) return;
  leave();
  scope.value = key;
}

/* ---------------- 下載 PNG ---------------- */
const saving = ref(false);
async function download() {
  if (!chart.value || saving.value) return;
  saving.value = true;
  error.value = "";
  let url = "";
  try {
    const { svg, width, height } = chartSvg({
      title: `${props.data.year} 年度營業預算・${scopeName.value}・${plabel.value}`,
      subtitle: `${props.data.locked ? `已鎖定 ${props.lockedAtText}` : "尚未鎖定（預覽，非定案數字）"}　單位：元`,
      itemHeader: unit.value,
      chart: chart.value,
    });
    const img = new Image();
    img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = width * 2;
    canvas.height = height * 2;
    canvas.getContext("2d")!.drawImage(img, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, "image/png"));
    if (!blob) throw new Error("瀏覽器無法產生圖片");
    url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = chartFileName(props.data.year, scopeName.value, plabel.value);
    document.body.appendChild(a);
    a.click();
    a.remove();
  } catch (e) {
    error.value = `圖片下載失敗：${pnlErrorText(e)}`;
  } finally {
    saving.value = false;
    if (url) setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}
</script>

<template>
  <div class="pnl-charts">
    <div v-if="!allowed" class="empty">
      <p>{{ data.year }} 年度尚未鎖定。</p>
      <p class="muted">鎖定整年（定案）後，這裡會顯示各督導區的營業額、毛利、淨利，以及營收與健保分開的圓餅圖。</p>
    </div>
    <template v-else>
      <div v-if="error" class="notice error" role="alert">{{ error }} <button v-if="!snap" type="button" @click="refresh">重試</button></div>
      <p v-if="loading" class="muted">載入中…</p>
      <template v-if="snap && chart">
        <div v-if="!data.locked" class="notice preview"><b>尚未鎖定</b>：這是依目前點選結果畫的預覽，只有管理權限者看得到。鎖定整年後，有檢視權限的人才會看到圖表。</div>
        <div class="bar">
          <label>範圍
            <select v-model="scope">
              <option :value="ALL">全區（{{ scopes.length }} 個督導區）</option>
              <option v-for="s in scopes" :key="s.key" :value="s.key">{{ s.name }}督導區（{{ s.count }} 店）</option>
            </select>
          </label>
          <div class="fld"><span>期間</span>
            <PnlSeg :options="[['m', '月'], ['q', '季'], ['y', '年']]" :model-value="per" label="圖表期間" @update:model-value="setPer" />
          </div>
          <label v-if="per !== 'y'">{{ per === "m" ? "月份" : "季度" }}
            <select v-model.number="pick">
              <option v-for="(t, i) in pickOptions" :key="i" :value="i">{{ t }}</option>
            </select>
          </label>
          <button v-if="!isAll" type="button" @click="scope = ALL">← 回全區</button>
          <span class="sp"></span>
          <button type="button" :disabled="saving || !chart.items.length" @click="download">{{ saving ? "產生中…" : "下載圖片" }}</button>
        </div>

        <h2>{{ scopeName }}・{{ plabel }}<span class="muted">每一片是一{{ isAll ? "個督導區，點一下看該區各門市" : "家門市" }}</span></h2>
        <p v-if="!chart.items.length" class="empty muted">這個期間沒有數字。</p>
        <template v-else>
          <section v-for="g in groups" :key="g.id" class="grp">
            <h3>{{ g.title }}</h3>
            <div class="pies" :class="g.id">
              <figure v-for="p in g.pies" :key="p.key" :data-metric="p.key">
                <figcaption>
                  <b>{{ p.title }}　<span :class="{ neg: p.pie.total < 0 }">{{ fmtShort(p.pie.total) }}</span></b>
                  <span class="muted">{{ p.source }}</span>
                </figcaption>
                <svg v-if="p.arcs.length" :viewBox="`0 0 ${PIE_W} ${PIE_H}`" role="img" :aria-label="`${p.title}圓餅圖，數字見下方表格`">
                  <g
                    v-for="a in p.arcs"
                    :key="a.key"
                    :class="{ dim: hover !== null && hover !== a.key, link: isAll }"
                    @pointermove="move($event, a, p.title)"
                    @pointerleave="leave"
                    @click="open(a.key)"
                  >
                    <path :d="a.path" class="slice" :style="{ fill: `var(--pie-${a.color})` }" />
                    <template v-if="a.label">
                      <polyline :points="a.label.line" class="lead" />
                      <text :x="a.label.x" :y="a.label.y - 2" :text-anchor="a.label.anchor" class="nm">{{ a.label.name }}</text>
                      <text :x="a.label.x" :y="a.label.y + 14" :text-anchor="a.label.anchor" class="am">{{ a.label.share }}・{{ a.label.amount }}</text>
                    </template>
                  </g>
                </svg>
                <p v-else class="empty muted">{{ p.pie.losses.length ? "本期全部虧損，沒有圓餅可畫" : "本期沒有數字" }}</p>
                <div v-if="p.pie.losses.length" class="loss">
                  <p><b>虧損 {{ p.pie.losses.length }} {{ isAll ? "個督導區" : "家門市" }}</b><span class="muted">未畫入圓餅；百分比為占獲利合計</span></p>
                  <ul>
                    <li v-for="l in p.pie.losses" :key="l.item.key"><span>{{ l.item.name }}</span><span>{{ fmtFull(l.value) }}</span></li>
                  </ul>
                  <p class="muted">獲利合計 {{ fmtFull(p.pie.positive) }}，虧損合計 {{ fmtFull(p.pie.lossTotal) }}</p>
                </div>
              </figure>
            </div>
          </section>

          <div class="tbl">
            <table>
              <thead>
                <tr>
                  <th>{{ unit }}</th>
                  <template v-for="g in groups" :key="g.id">
                    <template v-for="p in g.pies" :key="p.key"><th class="n">{{ p.title }}</th><th class="n">{{ p.pie.losses.length ? "占獲利" : "占比" }}</th></template>
                    <template v-if="g.id === 'total'"><th v-for="c in CHART_RATES" :key="c.title" class="n" :title="c.hint">{{ c.title }}</th></template>
                  </template>
                </tr>
              </thead>
              <tbody>
                <tr v-for="it in chart.items" :key="it.key" :class="{ hot: hover === it.key }" @pointerenter="hover = it.key" @pointerleave="hover = null">
                  <td>
                    <i :style="{ background: `var(--pie-${it.color})` }"></i>
                    <button v-if="isAll" type="button" class="lnk" :title="`看${it.name}督導區各門市`" @click="open(it.key)">{{ it.name }}（{{ it.storeCount }} 店）</button>
                    <template v-else>{{ it.name }}</template>
                  </td>
                  <template v-for="g in groups" :key="g.id">
                    <template v-for="p in g.pies" :key="p.key">
                      <td class="n" :class="{ neg: it.values[p.key] < 0 }">{{ fmtFull(it.values[p.key]) }}</td>
                      <td class="n">{{ shareText(it.values[p.key], p.pie) }}</td>
                    </template>
                    <template v-if="g.id === 'total'"><td v-for="c in CHART_RATES" :key="c.title" class="n" :class="{ neg: rateOf(c, it.values).neg }">{{ rateOf(c, it.values).text }}</td></template>
                  </template>
                </tr>
              </tbody>
              <tfoot>
                <tr>
                  <td>合計</td>
                  <template v-for="g in groups" :key="g.id">
                    <template v-for="p in g.pies" :key="p.key"><td class="n" :class="{ neg: p.pie.total < 0 }">{{ fmtFull(p.pie.total) }}</td><td></td></template>
                    <template v-if="g.id === 'total'"><td v-for="c in CHART_RATES" :key="c.title" class="n" :class="{ neg: rateOf(c, chart.totals).neg }">{{ rateOf(c, chart.totals).text }}</td></template>
                  </template>
                </tr>
              </tfoot>
            </table>
          </div>
        </template>
      </template>
    </template>
    <div v-if="tip" class="tip" :style="{ left: `${tip.x}px`, top: `${tip.y}px` }">
      <b>{{ tip.arc.slice.item.name }}</b>
      <span>{{ tip.title }} {{ fmtFull(tip.arc.slice.value) }}</span>
      <span>占 {{ fmtShare(tip.arc.slice.share) }}</span>
    </div>
  </div>
</template>

<style scoped>
.pnl-charts {
  --pie-0: #257de0;
  --pie-1: #f47230;
  --pie-2: #00b894;
  --pie-3: #f2a600;
  --pie-4: #ee7fac;
  --pie-5: #008a17;
  --pie-6: #6a4ce2;
  --pie-7: #ec4647;
  --pie-8: #8a8f94;
  --pie-9: #5f656b;
  padding: 4px;
}
:root[data-theme="dark"] .pnl-charts {
  --pie-0: #338ced;
  --pie-1: #e76624;
  --pie-2: #00a888;
  --pie-3: #d28e05;
  --pie-4: #e24d8b;
  --pie-5: #0aac23;
  --pie-6: #9887ef;
  --pie-7: #eb6263;
  --pie-8: #8f969b;
  --pie-9: #b9bfc4;
}
.muted {
  color: var(--muted);
  font-size: 13px;
}
.neg {
  color: var(--danger);
}
.empty {
  padding: 30px 12px;
  text-align: center;
}
.preview {
  margin-bottom: 8px;
}
.bar {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 14px;
  align-items: flex-end;
}
.bar label,
.bar .fld {
  display: flex;
  flex-direction: column;
  gap: 2px;
  font-size: 12px;
  color: var(--muted);
}
.bar select {
  min-height: 38px;
}
.sp {
  flex: 1;
}
h2 {
  font-size: 18px;
  margin: 14px 0 8px;
  display: flex;
  flex-wrap: wrap;
  gap: 2px 12px;
  align-items: baseline;
}
h2 .muted {
  font-weight: 400;
}
.pies {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(min(100%, 380px), 1fr));
  gap: 16px;
}
/* 容器查詢放在這層，不能放 .pnl-charts：會讓 position: fixed 的提示框改以它定位 */
.grp {
  container-type: inline-size;
}
.grp + .grp {
  margin-top: 18px;
  border-top: 1px solid var(--line);
  padding-top: 14px;
}
h3 {
  font-size: 15px;
  margin: 0 0 8px;
}
/* 四張只排 4 或 2 或 1 欄，不會剩一張落單 */
.pies.split {
  grid-template-columns: repeat(4, minmax(0, 1fr));
}
@container (max-width: 1560px) {
  .pies.split {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}
@container (max-width: 760px) {
  .pies.split {
    grid-template-columns: minmax(0, 1fr);
  }
}
figure {
  margin: 0;
  min-width: 0;
}
figcaption {
  display: flex;
  flex-direction: column;
  align-items: center;
}
figcaption b {
  font-size: 17px;
}
svg {
  display: block;
  width: 100%;
  max-width: 560px;
  margin: 0 auto;
}
.slice {
  stroke: var(--surface);
  stroke-width: 2;
}
.lead {
  fill: none;
  stroke: var(--muted);
  opacity: 0.5;
}
svg text {
  fill: var(--ink);
  font-size: 14px;
}
svg .nm {
  font-weight: 600;
}
svg .am {
  fill: var(--muted);
  font-size: 13px;
}
.link {
  cursor: pointer;
}
.dim {
  opacity: 0.35;
}
.loss {
  max-width: 380px;
  margin: 4px auto 0;
  border-top: 1px solid var(--line);
  padding-top: 6px;
}
.loss p {
  margin: 0;
  display: flex;
  flex-wrap: wrap;
  gap: 0 10px;
  align-items: baseline;
}
.loss b,
.loss li {
  color: var(--danger);
}
.loss ul {
  list-style: none;
  margin: 4px 0;
  padding: 0;
}
.loss li {
  display: flex;
  justify-content: space-between;
  padding: 2px 0;
  font-variant-numeric: tabular-nums;
}
.tbl {
  overflow-x: auto;
  margin-top: 16px;
}
table {
  width: 100%;
  border-collapse: collapse;
  font-size: 14px;
}
th,
td {
  padding: 6px 10px;
  border-bottom: 1px solid var(--line);
  text-align: left;
  white-space: nowrap;
}
.n {
  text-align: right;
  font-variant-numeric: tabular-nums;
}
td i {
  display: inline-block;
  width: 12px;
  height: 12px;
  border-radius: 3px;
  margin-right: 8px;
  vertical-align: -1px;
}
.lnk {
  border: 0;
  background: none;
  padding: 0;
  min-height: 0;
  color: inherit;
  text-decoration: underline;
  text-underline-offset: 3px;
}
tr.hot td {
  background: var(--soft);
}
tfoot td {
  font-weight: 700;
}
.tip {
  position: fixed;
  z-index: 60;
  pointer-events: none;
  display: grid;
  gap: 2px;
  background: var(--surface);
  color: var(--ink);
  border: 1px solid var(--line);
  border-radius: 8px;
  padding: 8px 10px;
  font-size: 13px;
  box-shadow: 0 4px 14px rgb(0 0 0 / 18%);
}
</style>
