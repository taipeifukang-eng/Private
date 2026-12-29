// 只在伺服器使用：亂數權杖、雜湊與 PKCE。資料庫只存雜湊值。
import { createHash, randomBytes } from "node:crypto";

export const randomToken = () => randomBytes(32).toString("base64url");
export const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");
export const pkceChallenge = (verifier: string) => createHash("sha256").update(verifier).digest("base64url");
/** randomToken 產生的格式（亦用來過濾外部傳入的權杖）。 */
export const isToken = (value: unknown): value is string =>
  typeof value === "string" && /^[A-Za-z0-9_-]{16,200}$/.test(value);
