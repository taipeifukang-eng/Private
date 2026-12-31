<script setup lang="ts">
// 門市儲位圖：格子依進度填色並寫數字；格內寫 DPOS 現用代碼與外盤號碼。selectable 時可點選（鍵盤 Enter／空白鍵也可以）。
import { computed, ref } from "vue";
import type { RotationStoreMap } from "../../../../lib/workspace/inventory-rotation/types";
import { cellParts, fitCellText, MAP_STRETCH, progressState, PROGRESS_TEXT, type CellInfo } from "./view";

const props = defineProps<{ pages: RotationStoreMap["pages"]; cells: Map<string, CellInfo>; selected?: readonly string[]; selectable?: boolean }>();
const emit = defineEmits<{ pick: [keys: string[]] }>();
const large = ref(false);

type Box = {
  code: string; x: number; y: number; w: number; h: number; info: CellInfo | undefined; state: string; on: boolean; label: string;
  lines: { text: string; dy: number; main: boolean }[]; size: number; turn: string | undefined;
};
/** 拉高後的格子位置與字的排法；全部的字一定寫得出來。 */
function box([code, x0, y0, x1, y1]: RotationStoreMap["pages"][number]["cells"][number]): Box {
  const x = Math.min(x0, x1), y = Math.min(y0, y1) * MAP_STRETCH, w = Math.abs(x1 - x0), h = Math.abs(y1 - y0) * MAP_STRETCH;
  const info = props.cells.get(code);
  const state = info ? progressState(info.done, info.total) : "unlinked";
  const { rows, size, vertical } = fitCellText(cellParts(code, info), w, h);
  const cx = x + w / 2, cy = y + h / 2;
  const on = !!info && info.keys.every((k) => props.selected?.includes(k));
  return {
    code, x, y, w, h, info, state, on, size,
    lines: rows.map((text, i) => ({ text, main: !!info && i === 0, dy: (i - (rows.length - 1) / 2) * size * 1.05 })),
    turn: vertical ? `rotate(-90 ${cx} ${cy})` : undefined,
    label: info
      ? `DPOS 儲位 ${info.keys.join("、")}，外盤號碼 ${code}，${info.total} 項已盤 ${info.done} 項，${PROGRESS_TEXT[progressState(info.done, info.total)]}`
      : `外盤號碼 ${code}，沒有對到 DPOS 儲位`,
  };
}
const drawn = computed(() =>
  props.pages.map((p) => ({
    title: p.title,
    mapYear: p.mapYear,
    h: p.h * MAP_STRETCH,
    labels: p.labels.map(([text, x, y]) => [text, x, y * MAP_STRETCH] as const),
    lines: p.lines.map(([x0, y0, x1, y1]) => [x0, y0 * MAP_STRETCH, x1, y1 * MAP_STRETCH] as const),
    boxes: p.cells.map(box),
  })),
);
const pick = (b: Box) => props.selectable && b.info && emit("pick", b.info.keys);
</script>

<template>
  <div class="map-wrap">
    <ul class="legend">
      <li><i class="todo"></i>未開始</li>
      <li><i class="part"></i>進行中</li>
      <li><i class="done"></i>✓已完成</li>
      <li><i class="unlinked"></i>沒對到儲位</li>
      <li v-if="selectable"><i class="on"></i>已選（粗框）</li>
      <li class="muted">格內：DPOS 現用代碼、盤＝外盤號碼（只寫一個號碼代表兩者相同）、剩幾項；虛線格只有外盤號碼</li>
      <li><button type="button" :aria-pressed="large" @click="large = !large">{{ large ? "縮回原大小" : "放大圖" }}</button></li>
    </ul>
    <figure v-for="(p, i) in drawn" :key="i">
      <figcaption class="muted">{{ p.title || `第 ${i + 1} 頁` }}{{ p.mapYear ? `（${p.mapYear} 年的圖）` : "" }}</figcaption>
      <div class="scroll" tabindex="0" :aria-label="`儲位圖 ${p.title || i + 1}，可捲動`">
        <svg :viewBox="`-4 -4 1008 ${p.h + 8}`" :class="{ large }" role="group" :aria-label="`儲位圖 ${p.title || i + 1}`">
          <path v-for="(l, n) in p.lines" :key="`w${n}`" class="wall" :d="`M${l[0]} ${l[1]}L${l[2]} ${l[3]}`" />
          <text v-for="(l, n) in p.labels" :key="`t${n}`" class="place" :x="l[1]" :y="l[2]">{{ l[0] }}</text>
          <g
            v-for="(b, n) in p.boxes"
            :key="`c${n}`"
            :class="['cell', b.state, { on: b.on, pickable: selectable && b.info }]"
            :role="selectable && b.info ? 'button' : 'img'"
            :tabindex="selectable && b.info ? 0 : undefined"
            :aria-pressed="selectable && b.info ? b.on : undefined"
            :aria-label="b.label"
            @click="pick(b)"
            @keydown.enter.prevent="pick(b)"
            @keydown.space.prevent="pick(b)"
          >
            <title>{{ b.label }}</title>
            <rect :x="b.x" :y="b.y" :width="b.w" :height="b.h" />
            <text v-for="(l, k) in b.lines" :key="k" :class="{ main: l.main }" :x="b.x + b.w / 2" :y="b.y + b.h / 2 + l.dy" :font-size="b.size" :transform="b.turn">{{ l.text }}</text>
          </g>
        </svg>
      </div>
    </figure>
  </div>
</template>

<style scoped>
.map-wrap {
  --done: color-mix(in srgb, var(--primary) 45%, var(--surface));
  --part: color-mix(in srgb, #c79a3c 42%, var(--surface));
  min-width: 0;
}
.legend {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
  list-style: none;
  padding: 0;
  font-size: 13px;
}
.legend i {
  display: inline-block;
  width: 16px;
  height: 16px;
  margin-right: 5px;
  vertical-align: -3px;
  border: 1px solid var(--muted);
  border-radius: 3px;
  background: var(--surface);
}
.legend i.done {
  background: var(--done);
}
.legend i.part {
  background: var(--part);
}
.legend i.unlinked {
  border-style: dashed;
  background: var(--soft);
}
.legend i.on {
  border: 3px solid var(--ink);
}
figure {
  margin: 0 0 12px;
}
.scroll {
  overflow: auto;
  max-height: 68vh;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--surface);
  padding: 6px;
}
svg {
  display: block;
  width: 100%;
  min-width: 900px;
  max-width: 1200px;
  margin: 0 auto;
}
svg.large {
  min-width: 1800px;
  max-width: none;
}
text {
  text-anchor: middle;
  dominant-baseline: central;
  fill: var(--ink);
  pointer-events: none;
  font-variant-numeric: tabular-nums;
}
text.main {
  font-weight: 700;
}
.wall {
  stroke: var(--line);
  fill: none;
}
.place {
  fill: var(--muted);
  font-size: 14px;
}
rect {
  fill: var(--surface);
  stroke: var(--muted);
}
.done rect {
  fill: var(--done);
}
.part rect {
  fill: var(--part);
}
.unlinked rect,
.none rect {
  fill: var(--soft);
  stroke-dasharray: 4 3;
}
.unlinked text {
  fill: var(--muted);
}
.pickable {
  cursor: pointer;
}
.on rect {
  stroke: var(--ink);
  stroke-width: 5;
}
.pickable:focus {
  outline: none;
}
.pickable:focus-visible rect {
  stroke: #c69d58;
  stroke-width: 6;
}
</style>
