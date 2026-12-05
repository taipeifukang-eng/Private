<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from "vue";
import Modal from "../Modal.vue";

// 相機掃 QR：用瀏覽器內建的 BarcodeDetector（手機 Chrome／Android 支援）。不支援時請改用手機內建相機掃（會開啟設備頁，再回來輸入設備卡號）或手動輸入。
const emit = defineEmits<{ close: []; scan: [value: string] }>();
const video = ref<HTMLVideoElement>();
const error = ref("");
let stream: MediaStream | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let done = false;
let unmounted = false;

onMounted(async () => {
  const Detector = (window as any).BarcodeDetector;
  if (!Detector || !navigator.mediaDevices?.getUserMedia) { error.value = "這個瀏覽器不支援相機掃描，請在下方欄位輸入設備卡號，或用手機內建相機掃描後貼上網址。"; return; }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" }, audio: false });
    if (unmounted) { stream.getTracks().forEach((t) => t.stop()); stream = null; return; }
    if (video.value) { video.value.srcObject = stream; await video.value.play(); }
    const detector = new Detector({ formats: ["qr_code"] });
    timer = setInterval(async () => {
      if (done || !video.value || video.value.readyState < 2) return;
      try {
        const found = await detector.detect(video.value);
        if (found.length && found[0].rawValue) { done = true; emit("scan", String(found[0].rawValue)); }
      } catch { /* 單張辨識失敗就等下一張 */ }
    }, 350);
  } catch {
    error.value = "無法開啟相機，請確認已允許相機權限；或改用手動輸入設備卡號。";
  }
});
onBeforeUnmount(() => {
  unmounted = true;
  clearInterval(timer);
  stream?.getTracks().forEach((t) => t.stop());
});
</script>

<template>
  <Modal title="掃描設備 QR Code" @cancel="emit('close')">
    <p v-if="error" class="notice error" role="alert">{{ error }}</p>
    <video v-else ref="video" class="cam" playsinline muted aria-label="相機畫面"></video>
    <p class="muted">把設備標籤上的 QR Code 對準畫面，掃到後會自動帶出這件設備。</p>
    <div class="dialog-actions"><button type="button" @click="emit('close')">關閉</button></div>
  </Modal>
</template>

<style scoped>
.cam { width: 100%; max-height: 60vh; background: #000; border-radius: 10px; }
</style>
