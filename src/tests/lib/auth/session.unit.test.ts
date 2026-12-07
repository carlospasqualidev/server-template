import jwt from "jsonwebtoken";
import { describe, expect, it } from "vitest";

import { SESSION_JWT_ALGORITHM, signSessionToken, verifySessionToken } from "@/lib/auth/session";
import { UnauthorizedError } from "@/lib/errors/appError";
import { sessionTokenSignedWith, unsignedSessionToken } from "@/tests/helpers/session";

const USER_ID = "user-id-do-teste";

function expectUnauthorized(verify: () => unknown): void {
  expect(verify).toThrow(UnauthorizedError);
  expect(verify).toThrow("Sessão inválida ou expirada.");
}

describe("sessão em HS256 (signSessionToken e verifySessionToken)", () => {
  it("emite o token com alg HS256 no cabeçalho", () => {
    const decoded = jwt.decode(signSessionToken(USER_ID), { complete: true });

    expect(SESSION_JWT_ALGORITHM).toBe("HS256");
    expect(decoded?.header.alg).toBe("HS256");
  });

  it("aceita o token emitido e devolve o userId", () => {
    expect(verifySessionToken(signSessionToken(USER_ID))).toEqual({ userId: USER_ID });
  });

  it.each(["HS384", "HS512"] as const)("recusa token %s assinado com o mesmo segredo e subject", (algorithm) => {
    expectUnauthorized(() => verifySessionToken(sessionTokenSignedWith(USER_ID, algorithm)));
  });

  it("recusa token alg none", () => {
    expectUnauthorized(() => verifySessionToken(unsignedSessionToken(USER_ID)));
  });
});
