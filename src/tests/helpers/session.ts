import jwt from "jsonwebtoken";

import { SESSION_COOKIE_NAME } from "@/config/constants";
import { env } from "@/config/env";
import { signSessionToken } from "@/lib/auth/session";

/** Cookies de uma sessão válida para o usuário, sem passar pelo login. Use em `inject({ cookies })`. */
export function sessionCookiesFor(userId: string): Record<string, string> {
  return { [SESSION_COOKIE_NAME]: signSessionToken(userId) };
}

/** Token com o `subject` e o segredo da sessão, mas assinado com outro algoritmo HMAC: a sessão só aceita HS256. */
export function sessionTokenSignedWith(userId: string, algorithm: "HS384" | "HS512"): string {
  return jwt.sign({}, env.JWT_SECRET, { algorithm, subject: userId, expiresIn: env.sessionTtlSeconds });
}

/** Token `alg: none` montado à mão (header, payload com `sub` e `exp`, assinatura vazia), sem depender do `jwt.sign`. */
export function unsignedSessionToken(userId: string): string {
  const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString("base64url");
  const header = encode({ alg: "none", typ: "JWT" });
  const payload = encode({ sub: userId, exp: Math.floor(Date.now() / 1000) + env.sessionTtlSeconds });

  return `${header}.${payload}.`;
}

/** Cabeçalho `Authorization: Bearer` de uma sessão válida (o app nativo), sem passar pelo login. Use em `inject({ headers })`. */
export function bearerHeadersFor(userId: string): Record<string, string> {
  return { authorization: `Bearer ${signSessionToken(userId)}` };
}
