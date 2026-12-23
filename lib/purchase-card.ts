// 員購會員卡號的種類（規則與補丁 174 的 employee_purchase_month_groups 相同，要一起改）：
//   親屬卡 = 員編在數字前插入 FP，例如 FKFP1178 → FK1178、FKFFP04601 → FKF04601、FKPTFP092 → FKPT092。
//   關係戶卡（房東、廠商等）= FKRS＋數字。
export type CardKind = 'self' | 'family' | 'relation';
const normalize = (code: unknown) => String(code ?? '').trim().toUpperCase();

export function cardKind(code: unknown): CardKind {
  const c = normalize(code);
  if (/^FKRS[0-9]+$/.test(c)) return 'relation';
  return /^FK[A-Z]*FP[0-9]+$/.test(c) ? 'family' : 'self';
}
/** 親屬卡 → 員編；不是親屬卡回空字串。 */
export function familyBase(code: unknown): string {
  return cardKind(code) === 'family' ? normalize(code).replace(/FP([0-9]+)$/, '$1') : '';
}
/** 員編 → 親屬卡號；不是 FK 開頭的一般員編回空字串。 */
export function familyCardOf(employeeCode: unknown): string {
  const c = normalize(employeeCode);
  return cardKind(c) === 'self' && /^FK[A-Z]*[0-9]+$/.test(c) ? c.replace(/([0-9]+)$/, 'FP$1') : '';
}
