import Link from 'next/link';

// 整併第二批：設施已併入設備卡（管理分類 07 設施），舊版設施頁停用，只留說明與連結。
export default function FacilityRetiredPage() {
  return (
    <main style={{ maxWidth: 640, margin: '48px auto', padding: '0 16px', lineHeight: 1.7 }}>
      <h1>設施頁面已停用</h1>
      <p>已停用，請改用新版設施清冊。設施（招牌、空調、貨櫃、整修）現在和設備一樣是設備卡，請到新版工作台的「設施清冊」或「設備清冊」查看，新增請用「商品與財產 → 期初建檔」。</p>
      <p>
        <Link href="/workspace">前往新版工作台</Link>
      </p>
    </main>
  );
}
