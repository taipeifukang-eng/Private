import Link from 'next/link';

// 整併第一批 A1：舊版單筆新增設備已關閉，改為說明與連結（檔案保留）。
export default function NewEquipmentPage() {
  return (
    <main style={{ maxWidth: 640, margin: '48px auto', padding: '0 16px', lineHeight: 1.7 }}>
      <h1>新增設備</h1>
      <p>新增設備請改用「商品與財產 → 期初建檔」的單筆新增，才會有品號與財產編號。</p>
      <p>
        <Link href="/workspace">前往新版工作台，開啟「商品與財產 → 期初建檔」</Link>
      </p>
    </main>
  );
}
