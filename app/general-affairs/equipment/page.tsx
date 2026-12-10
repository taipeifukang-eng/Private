import Link from 'next/link';

// 整併第二批：舊版設備清冊（依設備分類、型號範本管理）停用。設備卡改由品號帶出品類與卡號，請用新版工作台的設備清冊。
// 舊的 EquipmentManagementClient／EquipmentCreatePageClient 元件已無頁面使用（第三批刪除）。
export default function GeneralAffairsEquipmentPage() {
  return (
    <main style={{ maxWidth: 640, margin: '48px auto', padding: '0 16px', lineHeight: 1.7 }}>
      <h1>設備清冊已停用</h1>
      <p>已停用，請改用新版設備清冊。設備卡現在由品號帶出品類與卡號；新增請用「商品與財產 → 期初建檔」。</p>
      <p>
        <Link href="/workspace">前往新版工作台</Link>
      </p>
    </main>
  );
}
