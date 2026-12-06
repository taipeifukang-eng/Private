<script setup lang="ts">
import { ref, nextTick } from "vue";
import Modal from "./Modal.vue";
const props = defineProps<{
  modelValue: string;
  label: string;
  disabled?: boolean;
}>();
const emit = defineEmits<{ "update:modelValue": [value: string] }>();
// 簽名圖輸出固定 800×260（W14 既有規格，巡店報表與交接單都依這個尺寸），畫布位圖大小不隨視窗與螢幕密度改變，
// 只靠 CSS 縮放顯示，所以旋轉手機或縮放視窗時已畫的筆跡會保留，不會被清空；
// 手機螢幕上畫布被縮小顯示，所以筆寬依「實際顯示縮放比」換算（見 PEN_CSS_WIDTH），不會細到看不見。
const BASE_W = 800,
  BASE_H = 260,
  // 筆畫總長（以畫面上的 CSS 像素計）不到這個值就不算簽名（單點、輕觸、誤觸）。
  MIN_INK_LENGTH = 30,
  // 想要的筆寬（CSS 像素），換算回位圖座標，手機上縮小顯示時筆跡才不會細到看不到。
  PEN_CSS_WIDTH = 2.6;
const opened = ref(false),
  canvas = ref<HTMLCanvasElement | null>(null),
  drawing = ref(false),
  // M4 Q12：沒畫夠長的筆跡前，「確認簽名」是灰的（與舊版一致），空白圖片不能當作已簽名。
  hasInk = ref(false),
  tooShort = ref(false);
let inkLength = 0;
function paintBlank() {
  const c = canvas.value,
    ctx = c?.getContext("2d");
  if (!c || !ctx) return null;
  ctx.fillStyle = "#fff";
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.strokeStyle = "#172019";
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  return ctx;
}
async function open() {
  opened.value = true;
  hasInk.value = false;
  tooShort.value = false;
  inkLength = 0;
  await nextTick();
  const ctx = paintBlank();
  if (!ctx || !canvas.value) return;
  if (props.modelValue) {
    const img = new Image(),
      c = canvas.value;
    img.onload = () => {
      ctx.drawImage(img, 0, 0, c.width, c.height);
      hasInk.value = true;
      inkLength = Infinity;
    };
    img.onerror = () => {
      hasInk.value = false;
    };
    img.src = props.modelValue;
  }
}
// ---- 繪圖核心（滑鼠／觸控共用）
let last: { x: number; y: number } | null = null;
function toCanvas(clientX: number, clientY: number) {
  const c = canvas.value!,
    r = c.getBoundingClientRect();
  return {
    x: ((clientX - r.left) * c.width) / r.width,
    y: ((clientY - r.top) * c.height) / r.height,
    k: c.width / r.width,
  };
}
function strokeStart(clientX: number, clientY: number) {
  const c = canvas.value;
  const ctx = c?.getContext("2d");
  if (!c || !ctx) return;
  const p = toCanvas(clientX, clientY);
  ctx.lineWidth = Math.max(2, PEN_CSS_WIDTH * p.k);
  ctx.beginPath();
  ctx.moveTo(p.x, p.y);
  // 單點也畫出一個點（零長度線段 + round cap），但不算入有效筆畫長度
  ctx.lineTo(p.x, p.y);
  ctx.stroke();
  last = { x: p.x, y: p.y };
  drawing.value = true;
}
function strokeMove(clientX: number, clientY: number) {
  const c = canvas.value;
  const ctx = c?.getContext("2d");
  if (!c || !ctx || !last || !drawing.value) return;
  const p = toCanvas(clientX, clientY);
  ctx.beginPath();
  ctx.moveTo(last.x, last.y);
  ctx.lineTo(p.x, p.y);
  ctx.stroke();
  inkLength += Math.hypot(p.x - last.x, p.y - last.y) / p.k;
  last = { x: p.x, y: p.y };
  if (inkLength >= MIN_INK_LENGTH) {
    hasInk.value = true;
    tooShort.value = false;
  }
}
function strokeEnd() {
  if (!drawing.value) return;
  drawing.value = false;
  last = null;
  tooShort.value = !hasInk.value;
}
// ---- 滑鼠／觸控筆（Pointer Events）。手指交給下面的 Touch Events：
// 部分手機瀏覽器（LINE 內建瀏覽器、舊版 Android WebView）會在手指移動幾個像素後送 pointercancel，
// 結果每一筆都被切成一小段（簽名板問題影片就是這個現象）。Touch Events 搭配 preventDefault 沒有這個問題。
const hasTouchEvents = typeof window !== "undefined" && "ontouchstart" in window;
let activePointer: number | null = null;
let activeTouch: number | null = null;
// 觸控筆（pen）在有 Touch Events 的裝置（多數 Android 平板／手機）會同時送 pointer（pen）與 touch 兩套事件，
// 兩邊都畫會讓同一筆畫重疊、墨水長度重複累加；所以兩套事件互斥：先開始這一筆的那一套負責，另一套在這一筆結束前一律忽略。
function start(e: PointerEvent) {
  if (!canvas.value || !e.isPrimary || (e.pointerType === "touch" && hasTouchEvents)) return;
  if (activeTouch !== null) return;
  if (e.pointerType === "mouse" && e.button !== 0) return;
  e.preventDefault();
  try {
    canvas.value.setPointerCapture(e.pointerId);
  } catch {
    /* 指標已失效時略過 */
  }
  activePointer = e.pointerId;
  strokeStart(e.clientX, e.clientY);
}
function move(e: PointerEvent) {
  if (!drawing.value || e.pointerId !== activePointer) return;
  e.preventDefault();
  // 高頻採樣點一併畫入，筆跡更平順
  const list = typeof e.getCoalescedEvents === "function" ? e.getCoalescedEvents() : [];
  for (const ev of list.length ? list : [e]) strokeMove(ev.clientX, ev.clientY);
}
function end(e: PointerEvent) {
  if (e.pointerId !== activePointer) return;
  activePointer = null;
  strokeEnd();
}
// ---- 手指（Touch Events）
function findTouch(e: TouchEvent, id: number | null) {
  for (const t of Array.from(e.changedTouches)) if (t.identifier === id) return t;
  return null;
}
function tStart(e: TouchEvent) {
  e.preventDefault(); // 不讓頁面跟著捲動、縮放
  if (activeTouch !== null || activePointer !== null || !canvas.value) return;
  const t = e.changedTouches[0];
  activeTouch = t.identifier;
  strokeStart(t.clientX, t.clientY);
}
function tMove(e: TouchEvent) {
  e.preventDefault();
  const t = findTouch(e, activeTouch);
  if (t) strokeMove(t.clientX, t.clientY);
}
function tEnd(e: TouchEvent) {
  e.preventDefault();
  if (!findTouch(e, activeTouch)) return;
  activeTouch = null;
  strokeEnd();
}
function clear() {
  paintBlank();
  hasInk.value = false;
  tooShort.value = false;
  inkLength = 0;
  drawing.value = false;
  activeTouch = null;
  activePointer = null;
  last = null;
}
function confirm() {
  if (!hasInk.value) return;
  if (!canvas.value) return;
  emit("update:modelValue", canvas.value.toDataURL("image/png"));
  opened.value = false;
}
</script>
<template>
  <div class="signature-input">
    <strong>{{ label }}</strong
    ><img v-if="modelValue" :src="modelValue" :alt="label" />
    <div class="module-actions">
      <button type="button" @click="open" :disabled="disabled">
        {{ modelValue ? "重新簽名" : "開啟簽名板" }}</button
      ><button
        v-if="modelValue"
        type="button"
        @click="emit('update:modelValue', '')"
        :disabled="disabled"
      >
        移除簽名
      </button>
    </div>
    <Modal
      v-if="opened"
      :title="label"
      dialog-class="signature-dialog"
      @cancel="opened = false"
      ><p>以滑鼠或手指簽名，確認後才會套用到表單。</p>
      <canvas
        ref="canvas"
        class="signature-pad"
        :width="BASE_W"
        :height="BASE_H"
        style="touch-action: none"
        :aria-label="label + '繪製區'"
        @pointerdown="start"
        @pointermove="move"
        @pointerup="end"
        @pointercancel="end"
        @lostpointercapture="end"
        @touchstart="tStart"
        @touchmove="tMove"
        @touchend="tEnd"
        @touchcancel="tEnd"
      />
      <p v-if="tooShort" class="signature-hint" role="status" data-testid="signature-too-short">筆畫太短，請完整寫出簽名。</p>
      <div class="dialog-actions">
        <button type="button" @click="opened = false">取消</button
        ><button type="button" @click="clear">清除重簽</button
        ><button
          type="button"
          class="primary"
          data-testid="signature-confirm"
          :disabled="!hasInk"
          @click="confirm"
        >
          確認簽名
        </button>
      </div></Modal
    >
  </div>
</template>
