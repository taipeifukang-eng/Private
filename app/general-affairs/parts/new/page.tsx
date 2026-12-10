import Link from 'next/link';

// 整併第二批：舊版新增料件頁（依料件分類建立）停用。品號由品類自動取號，請用新版工作台的「商品與財產 → 商品主檔」。
export default function PartCreateRetiredPage() {
  return (
    <main style={{ maxWidth: 640, margin: '48px auto', padding: '0 16px', lineHeight: 1.7 }}>
      <h1>新增料件頁面已停用</h1>
      <p>已停用，請改用新版商品主檔。品號現在由品類自動產生，新增請到新版工作台的「商品與財產 → 商品主檔」。</p>
      <p>
        <Link href="/workspace">前往新版工作台</Link>
      </p>
    </main>
  );
}
