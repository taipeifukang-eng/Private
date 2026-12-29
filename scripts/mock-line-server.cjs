"use strict";
/**
 * 本機測試用的模擬 LINE Login（只聽 127.0.0.1，不連任何外部服務）。
 * 啟動：node scripts/mock-line-server.cjs（埠 MOCK_LINE_PORT，預設 3013）
 * 網站端設定：LINE_LOGIN_MOCK_BASE=http://127.0.0.1:3013
 * Channel ID／Secret 取 LINE_LOGIN_CHANNEL_ID／SECRET（要和網站端一致）。
 */
const http = require("node:http");
const { createHash, randomBytes } = require("node:crypto");

const AUTHORIZE_FIELDS = ["response_type", "client_id", "redirect_uri", "state", "scope", "nonce", "code_challenge", "code_challenge_method", "prompt"];
const token = () => randomBytes(24).toString("base64url");
const escapeHtml = (v) => String(v).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function createMockLineServer({ clientId, clientSecret }) {
  const codes = new Map(); // 授權碼：單次使用
  const accessTokens = new Map();
  const idTokens = new Map();

  const send = (res, status, body, type = "application/json; charset=utf-8") => {
    res.writeHead(status, { "Content-Type": type, "Cache-Control": "no-store" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  const fail = (res, error, description, status = 400) => send(res, status, { error, error_description: description });
  const readForm = (req) =>
    new Promise((resolve) => {
      let text = "";
      req.on("data", (chunk) => {
        text += chunk;
        if (text.length > 65536) req.destroy();
      });
      req.on("end", () => resolve(new URLSearchParams(text)));
    });
  const authorizeProblem = (p) => {
    if (p.get("response_type") !== "code") return "response_type 必須是 code";
    if (p.get("client_id") !== clientId) return "client_id 不正確";
    if (!/^https?:\/\//.test(p.get("redirect_uri") || "")) return "redirect_uri 不正確";
    if (!p.get("state")) return "缺少 state";
    const scope = (p.get("scope") || "").split(" ");
    if (!scope.includes("openid") || !scope.includes("profile")) return "scope 必須含 profile openid";
    if (p.get("code_challenge") && p.get("code_challenge_method") !== "S256") return "只支援 S256";
    return "";
  };
  const page = (p) => `<!doctype html><html lang="zh-Hant"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>模擬 LINE 授權</title><body><h1>模擬 LINE 授權（測試用）</h1>
<form method="post" action="/oauth2/v2.1/authorize">
${AUTHORIZE_FIELDS.filter((k) => p.get(k) !== null).map((k) => `<input type="hidden" name="${k}" value="${escapeHtml(p.get(k))}">`).join("\n")}
<p><label>LINE ID <input name="line_user_id" value="U-mock-user" required></label></p>
<p><label>顯示名稱 <input name="display_name" value="測試使用者"></label></p>
<p><label>頭像網址 <input name="picture_url"></label></p>
<button name="action" value="allow">同意</button> <button name="action" value="cancel" formnovalidate>取消</button>
</form></body></html>`;

  async function handle(req, res) {
    const url = new URL(req.url, "http://127.0.0.1");
    const route = `${req.method} ${url.pathname}`;
    if (route === "GET /oauth2/v2.1/authorize") {
      const problem = authorizeProblem(url.searchParams);
      return problem ? send(res, 400, problem, "text/plain; charset=utf-8") : send(res, 200, page(url.searchParams), "text/html; charset=utf-8");
    }
    if (route === "POST /oauth2/v2.1/authorize") {
      const form = await readForm(req);
      const problem = authorizeProblem(form);
      if (problem) return send(res, 400, problem, "text/plain; charset=utf-8");
      const back = new URL(form.get("redirect_uri"));
      back.searchParams.set("state", form.get("state"));
      if (form.get("action") === "cancel") {
        back.searchParams.set("error", "access_denied");
        back.searchParams.set("error_description", "The resource owner denied the request.");
      } else {
        const code = token();
        codes.set(code, {
          redirectUri: form.get("redirect_uri"),
          challenge: form.get("code_challenge"),
          nonce: form.get("nonce"),
          profile: {
            userId: form.get("line_user_id"),
            displayName: form.get("display_name") || "",
            ...(form.get("picture_url") ? { pictureUrl: form.get("picture_url") } : {}),
          },
        });
        back.searchParams.set("code", code);
      }
      res.writeHead(302, { Location: back.toString(), "Cache-Control": "no-store" });
      return res.end();
    }
    if (route === "POST /oauth2/v2.1/token") {
      const form = await readForm(req);
      if (form.get("client_id") !== clientId || form.get("client_secret") !== clientSecret)
        return fail(res, "invalid_client", "client_id 或 client_secret 不正確");
      if (form.get("grant_type") !== "authorization_code") return fail(res, "unsupported_grant_type", "grant_type 不正確");
      const grant = codes.get(form.get("code"));
      codes.delete(form.get("code"));
      if (!grant) return fail(res, "invalid_grant", "授權碼無效或已使用過");
      if (grant.redirectUri !== form.get("redirect_uri")) return fail(res, "invalid_grant", "redirect_uri 不一致");
      if (grant.challenge && createHash("sha256").update(form.get("code_verifier") || "").digest("base64url") !== grant.challenge)
        return fail(res, "invalid_grant", "PKCE 驗證失敗");
      const accessToken = token();
      const idToken = token();
      accessTokens.set(accessToken, grant.profile);
      idTokens.set(idToken, { sub: grant.profile.userId, nonce: grant.nonce });
      return send(res, 200, { access_token: accessToken, id_token: idToken, token_type: "Bearer", expires_in: 2592000, scope: "profile openid" });
    }
    if (route === "POST /oauth2/v2.1/verify") {
      const form = await readForm(req);
      const claims = idTokens.get(form.get("id_token"));
      if (!claims) return fail(res, "invalid_request", "Invalid IdToken.");
      if (form.get("client_id") !== clientId) return fail(res, "invalid_request", "Invalid IdToken Audience.");
      if (form.get("nonce") !== null && form.get("nonce") !== claims.nonce) return fail(res, "invalid_request", "Invalid IdToken Nonce.");
      return send(res, 200, { iss: "https://access.line.me", sub: claims.sub, aud: clientId, nonce: claims.nonce });
    }
    if (route === "GET /v2/profile") {
      const profile = accessTokens.get((req.headers.authorization || "").replace(/^Bearer /, ""));
      return profile ? send(res, 200, profile) : send(res, 401, { message: "invalid token" });
    }
    return send(res, 404, { message: "not found" });
  }

  return http.createServer((req, res) => {
    handle(req, res).catch(() => send(res, 500, { message: "mock error" }));
  });
}

module.exports = { createMockLineServer };

if (require.main === module) {
  const port = Number(process.env.MOCK_LINE_PORT || 3013);
  createMockLineServer({
    clientId: process.env.LINE_LOGIN_CHANNEL_ID || "mock-channel",
    clientSecret: process.env.LINE_LOGIN_CHANNEL_SECRET || "mock-secret",
  }).listen(port, "127.0.0.1", () => console.log(`模擬 LINE：http://127.0.0.1:${port}`));
}
