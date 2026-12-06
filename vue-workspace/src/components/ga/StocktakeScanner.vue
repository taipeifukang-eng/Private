<script setup lang="ts">
import { nextTick, onBeforeUnmount, onDeactivated, onMounted, ref } from "vue";
import Modal from "../Modal.vue";

// 相機掃 QR。優先用瀏覽器內建的 BarcodeDetector（Android Chrome 等，速度快、耗電低）；
// 沒有（iOS Safari、多數桌機）就改用純 JS 的 jsQR 解碼，只在需要時才動態載入。
// 兩條路徑共用同一套：開相機 → 每 250ms 取一張畫面 → 解出文字就 emit 一次 scan（同一碼 2 秒內不重複送）。
// 相機開不了（沒權限、沒鏡頭、被別的程式占用、非 HTTPS）會顯示原因，並提示改用輸入設備卡號。
const emit = defineEmits<{ close: []; scan: [value: string] }>();
const video = ref<HTMLVideoElement>();
const error = ref("");
const starting = ref(true);
const engine = ref<"native" | "jsqr" | "">("");
let stream: MediaStream | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let unmounted = false;
let running = false; // 防止同時啟動兩次（回到頁面事件常連續觸發）
const canRetry = ref(false);
let busy = false;
let lastValue = "";
let lastAt = 0;
const DEBOUNCE_MS = 2000;
const SCAN_WIDTH = 640; // jsQR 解碼前把畫面縮到這個寬度，手機上才不會卡

function stopCamera() {
  clearInterval(timer);
  timer = undefined;
  stream?.getTracks().forEach((t) => t.stop());
  stream = null;
  if (video.value) video.value.srcObject = null;
}

/** getUserMedia 失敗原因 → 白話說明 */
function cameraError(e: unknown) {
  const name = (e as DOMException)?.name || "";
  if (name === "NotAllowedError" || name === "SecurityError" || name === "PermissionDeniedError") return "相機權限被拒絕。請在瀏覽器網址列或手機「設定」允許這個網站使用相機後重新開啟；或改用下方欄位輸入設備卡號。";
  if (name === "NotFoundError" || name === "DevicesNotFoundError") return "這支裝置找不到相機。請在下方欄位輸入設備卡號。";
  if (name === "NotReadableError" || name === "TrackStartError" || name === "AbortError") return "相機無法使用（可能正被其他程式占用）。請關閉其他使用相機的程式後重試，或輸入設備卡號。";
  return "無法開啟相機，請確認已允許相機權限；或改用手動輸入設備卡號。";
}

async function openStream(): Promise<MediaStream> {
  try {
    return await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
  } catch (e) {
    // 找不到後置鏡頭等條件不符時，退而求其次用任何一顆相機
    if ((e as DOMException)?.name === "OverconstrainedError") return await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
    throw e;
  }
}

function accept(raw: string | undefined | null) {
  const value = String(raw ?? "").trim();
  if (!value) return;
  const now = Date.now();
  if (value === lastValue && now - lastAt < DEBOUNCE_MS) return;
  lastValue = value;
  lastAt = now;
  emit("scan", value);
}

async function makeNativeDetector() {
  const Detector = (window as any).BarcodeDetector;
  if (!Detector) return null;
  try {
    const formats: string[] | undefined = await Detector.getSupportedFormats?.();
    if (formats && !formats.includes("qr_code")) return null;
    return new Detector({ formats: ["qr_code"] });
  } catch {
    return null;
  }
}

async function startCamera() {
  if (running || unmounted) return;
  running = true;
  error.value = "";
  starting.value = true;
  canRetry.value = false;
  await nextTick(); // 讓 <video> 先渲染出來（重試時錯誤訊息剛被清掉）
  try {
    await openCamera();
  } finally {
    running = false;
  }
}

async function openCamera() {
  if (!navigator.mediaDevices?.getUserMedia) {
    error.value = window.isSecureContext === false
      ? "相機只能在加密連線（https）的網站使用，這個網址不是 https，無法開啟相機。請在下方欄位輸入設備卡號。"
      : "這個瀏覽器不支援相機掃描，請在下方欄位輸入設備卡號，或用手機內建相機掃描後貼上網址。";
    starting.value = false;
    return;
  }
  try {
    stream = await openStream();
    if (unmounted) { stopCamera(); return; }
    const v = video.value;
    if (!v) { stopCamera(); return; }
    v.srcObject = stream;
    await v.play();

    const native = await makeNativeDetector();
    if (unmounted) { stopCamera(); return; }
    let decode: (() => Promise<string | null>) | null = null;
    if (native) {
      engine.value = "native";
      decode = async () => {
        const found = await native.detect(v);
        return found.length ? String(found[0].rawValue || "") : null;
      };
    } else {
      engine.value = "jsqr";
      const jsQR = (await import("jsqr")).default;
      if (unmounted) { stopCamera(); return; }
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      decode = async () => {
        if (!ctx || !v.videoWidth) return null;
        const ratio = Math.min(1, SCAN_WIDTH / v.videoWidth);
        const w = Math.max(1, Math.round(v.videoWidth * ratio));
        const h = Math.max(1, Math.round(v.videoHeight * ratio));
        if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
        ctx.drawImage(v, 0, 0, w, h);
        const img = ctx.getImageData(0, 0, w, h);
        const hit = jsQR(img.data, w, h, { inversionAttempts: "attemptBoth" });
        return hit?.data || null;
      };
    }
    starting.value = false;
    timer = setInterval(async () => {
      if (busy || unmounted || !video.value || video.value.readyState < 2) return;
      busy = true;
      try {
        accept(await decode!());
      } catch { /* 單張辨識失敗就等下一張 */ } finally { busy = false; }
    }, 250);
  } catch (e) {
    stopCamera();
    error.value = cameraError(e);
    canRetry.value = true;
    starting.value = false;
  }
}

/** 相機是否還在跑（切到別的 App、螢幕鎖定、頁面被凍結後，串流常被系統停掉） */
function cameraAlive() {
  const t = stream?.getVideoTracks()[0];
  return !!t && t.readyState === "live" && !!video.value && !video.value.paused;
}
/** 回到頁面（visibilitychange／pageshow）：相機已停就重新啟動；再失敗會顯示原因與「點此重新開啟相機」 */
function onBack() {
  if (unmounted || document.visibilityState === "hidden" || running || error.value) return;
  if (!cameraAlive()) { stopCamera(); void startCamera(); }
}
function retry() { stopCamera(); void startCamera(); }

onMounted(() => { void startCamera(); });
// 頁籤切走（keep-alive 停用）或整個頁面進背景被關掉時，一定要放掉相機，否則鏡頭燈會一直亮
onDeactivated(() => { stopCamera(); emit("close"); });
const onPageHide = () => stopCamera();
window.addEventListener("pagehide", onPageHide);
window.addEventListener("pageshow", onBack);
document.addEventListener("visibilitychange", onBack);
onBeforeUnmount(() => {
  unmounted = true;
  window.removeEventListener("pagehide", onPageHide);
  window.removeEventListener("pageshow", onBack);
  document.removeEventListener("visibilitychange", onBack);
  stopCamera();
});
</script>

<template>
  <Modal title="掃描設備 QR Code" @cancel="emit('close')">
    <template v-if="error">
      <p class="notice error" role="alert" data-testid="scanner-error">{{ error }}</p>
      <p v-if="canRetry"><button type="button" class="primary" data-testid="scanner-retry" @click="retry">點此重新開啟相機</button></p>
    </template>
    <template v-else>
      <video ref="video" class="cam" playsinline muted aria-label="相機畫面" data-testid="scanner-video" :data-engine="engine"></video>
      <p v-if="starting" class="muted" role="status">正在開啟相機…</p>
    </template>
    <p class="muted">把設備標籤上的 QR Code 對準畫面，掃到後會自動帶出這件設備。</p>
    <div class="dialog-actions"><button type="button" data-testid="scanner-close" @click="emit('close')">關閉</button></div>
  </Modal>
</template>

<style scoped>
.cam { width: 100%; max-height: 60vh; background: #000; border-radius: 10px; }
</style>
