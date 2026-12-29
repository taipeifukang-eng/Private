// 寫入動作共用：忙碌狀態、錯誤訊息、版本衝突時通知上層重讀。
import { ref } from "vue";
import { isStale, pgErrorText } from "../../lib/pharmacist-guarantee-api";

export function useSubmit(onStale: () => void) {
  const busy = ref(false);
  const error = ref("");
  async function run(action: () => Promise<void>): Promise<boolean> {
    if (busy.value) return false;
    busy.value = true;
    error.value = "";
    try {
      await action();
      return true;
    } catch (e) {
      error.value = pgErrorText(e);
      if (isStale(e)) onStale();
      return false;
    } finally {
      busy.value = false;
    }
  }
  return { busy, error, run };
}
