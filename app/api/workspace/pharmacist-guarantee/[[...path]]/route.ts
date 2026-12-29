import { NextRequest } from "next/server";
import { checkOrigin, context, failed, WorkspaceError } from "@/lib/workspace/server";
import { PgHttpError } from "@/lib/workspace/pharmacist-guarantee/api-rules";
import * as pg from "@/lib/workspace/pharmacist-guarantee/server";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// 藥師服務年限保證金（規格 docs/vue-workspace/parity-plan/pharmacist-guarantee-spec.md 第 6 節）。
// 回傳型別在 lib/workspace/pharmacist-guarantee/wire.ts，各動作與權限檢查在同目錄 server.ts。
async function readJson(request: Request) {
  try {
    return await request.json();
  } catch {
    throw new PgHttpError(400, "資料格式不正確");
  }
}

async function run(request: NextRequest, path: string[], method: string) {
  try {
    if (method !== "GET") checkOrigin(request);
    const ctx = await context({ profile: false });
    const url = new URL(request.url);
    const [a, b, c] = path;
    const n = path.length;
    if (method === "GET") {
      if (n === 0) return await pg.getOverview(ctx, url);
      if (n === 1 && a === "employees") return await pg.getEmployees(ctx, url);
      if (n === 1 && a === "files") return await pg.getFile(ctx, url);
      if (n === 2 && a === "contracts") return await pg.getContract(ctx, b);
      if (n === 3 && a === "months" && c === "export") return await pg.getExport(ctx, b);
    } else if (method === "PATCH") {
      if (n === 2 && a === "contracts") return await pg.patchContract(ctx, b, await readJson(request));
    } else if (method === "DELETE") {
      if (n === 2 && a === "adjustments") return await pg.deleteAdjustment(ctx, b, await readJson(request));
      if (n === 2 && a === "rates") return await pg.deleteRate(ctx, b, await readJson(request));
    } else if (method === "POST") {
      // 先擋權限再讀內容：沒權限的人不會因為內容格式拿到 400
      if (n === 2 && a === "import" && b === "preview") return await pg.postImportPreview(ctx, request);
      if (n === 2 && a === "import" && b === "commit") return await pg.postImportCommit(ctx, request);
      const json = () => readJson(request);
      if (n === 1 && a === "files") return await pg.postFile(ctx, json);
      if (n === 1 && a === "quote") return await pg.postQuote(ctx, await json());
      if (n === 1 && a === "contracts") return await pg.postContract(ctx, await json());
      if (n === 1 && a === "adjustments") return await pg.postAdjustment(ctx, await json());
      if (n === 1 && a === "rates") return await pg.postRate(ctx, await json());
      if (n === 3 && a === "contracts" && c === "end-preview") return await pg.postEndPreview(ctx, b, await json());
      if (n === 3 && a === "contracts" && c === "end") return await pg.postEnd(ctx, b, await json());
      if (n === 3 && a === "contracts" && (c === "reopen" || c === "void")) return await pg.postContractAction(ctx, b, await json(), c);
      if (n === 3 && a === "months" && c === "confirm") return await pg.postConfirm(ctx, b, await json());
      if (n === 3 && a === "months" && c === "unlock") return await pg.postUnlock(ctx, b, await json());
      if (n === 3 && a === "refunds" && c === "step") return await pg.postRefundStep(ctx, b, await json());
    }
    throw new WorkspaceError(404, "找不到此操作");
  } catch (e) {
    if (e instanceof PgHttpError) return failed(new WorkspaceError(e.status, e.message));
    return failed(e);
  }
}
type C = { params: { path?: string[] } };
export const GET = (r: NextRequest, c: C) => run(r, c.params.path || [], "GET");
export const POST = (r: NextRequest, c: C) => run(r, c.params.path || [], "POST");
export const PATCH = (r: NextRequest, c: C) => run(r, c.params.path || [], "PATCH");
export const DELETE = (r: NextRequest, c: C) => run(r, c.params.path || [], "DELETE");
