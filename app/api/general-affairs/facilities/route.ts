import { NextResponse } from 'next/server';

export const dynamic = 'force-dynamic';

// 整併第二批：設施已併入設備卡（管理分類 07 設施），舊版設施 API 停用。
const RETIRED = {
  success: false,
  code: 'FACILITY_RETIRED',
  error: '設施已併入設備清冊（管理分類 07 設施），請改用新版工作台的設備清冊與期初建檔',
};
const gone = () => NextResponse.json(RETIRED, { status: 410 });

export const GET = gone;
export const POST = gone;
export const PATCH = gone;
export const PUT = gone;
export const DELETE = gone;
