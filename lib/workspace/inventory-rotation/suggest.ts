// 月曆右側「建議門市」排序：純函式。只列自己的、列入輪盤的責任門市；
// 直營在前（加盟 3 月大盤做完以前排後面），其次本輪完成率低、久未到店（沒盤過最優先）。
import type { RotationStore } from "./types";

export type StoreSuggestion = { store: RotationStore; reason: string };

function shortDate(day: string, today: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return y === Number(today.slice(0, 4)) ? `${m}/${d}` : `${y}/${m}/${d}`;
}
const rate = (s: RotationStore) => (s.progress?.total ? s.progress.done / s.progress.total : null);

export function suggestStores(
  stores: readonly RotationStore[],
  userId: string,
  today: string,
  /** 不要列出的門市（例如那一天已經排了的）。 */
  excludeStoreIds: readonly string[] = [],
): StoreSuggestion[] {
  const skip = new Set(excludeStoreIds);
  const month = Number(today.slice(5, 7));
  const later = (s: RotationStore) => (s.isFranchise && (month <= 3 || month === 12) ? 1 : 0);
  return stores
    .filter((s) => s.inScope && s.ownerId === userId && !skip.has(s.id))
    .sort(
      (a, b) =>
        later(a) - later(b) ||
        (rate(a) ?? 0) - (rate(b) ?? 0) ||
        (a.lastCountedOn ?? "").localeCompare(b.lastCountedOn ?? "") ||
        a.code.localeCompare(b.code),
    )
    .map((store) => {
      const last = store.lastCountedOn ? `上次 ${shortDate(store.lastCountedOn, today)}` : "還沒盤過";
      const r = rate(store);
      const visited = store.countedThisMonth > 0 ? `本月已盤 ${store.countedThisMonth} 次，` : "";
      return { store, reason: `${r === null ? "" : `完成 ${Math.floor(r * 100)}%，`}${visited}${last}` };
    });
}
