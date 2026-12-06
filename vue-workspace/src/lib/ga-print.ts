import { nextTick, onBeforeUnmount, onDeactivated, onMounted, ref } from "vue";

// 總務 A4 列印共用：按下列印 → 掛上列印區（GaPrintOutput，只在列印時才存在）→ 等圖片載入 → window.print() → 列印完（afterprint）收掉。
// 只在列印當下才掛載，避免多個頁籤各留一份列印區，列印時疊在一起。
/** 列印前等圖片解碼的上限（毫秒）。 */
export const PRINT_IMAGE_TIMEOUT_MS = 4000;
export function usePrintJob() {
  const active = ref(false);
  const stop = () => { active.value = false; };
  onMounted(() => window.addEventListener("afterprint", stop));
  onBeforeUnmount(() => { window.removeEventListener("afterprint", stop); stop(); });
  onDeactivated(stop);
  async function run() {
    active.value = true;
    await nextTick();
    const imgs = Array.from(document.querySelectorAll<HTMLImageElement>(".ga-print-output img"));
    // 圖片解碼最多等 4 秒（圖片壞掉或網路卡住時 decode 可能永遠不回來），逾時仍照常列印
    const timeout = new Promise<void>((r) => setTimeout(r, PRINT_IMAGE_TIMEOUT_MS));
    await Promise.race([Promise.all(imgs.map((i) => (i.complete ? Promise.resolve() : i.decode().catch(() => undefined)))), timeout]);
    await new Promise<void>((r) => requestAnimationFrame(() => r()));
    window.print();
  }
  return { active, run, stop };
}

/** 列印用日期時間（含年份，台北時區）。 */
export const printDateTime = (v?: string | null) =>
  v ? new Date(v).toLocaleString("zh-TW", { timeZone: "Asia/Taipei", hour12: false, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "";
