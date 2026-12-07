import { type FastifyBaseLogger } from "fastify";

import { prisma } from "@/lib/prisma";

const MAX_CAUSE_DEPTH = 5;

function readCause(value: unknown): unknown {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }

  const { cause } = value as { cause?: unknown };

  return cause;
}

function readStringCode(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) {
    return undefined;
  }

  const { code } = value as { code?: unknown };

  return typeof code === "string" ? code : undefined;
}

/** Primeiro `code` string ao descer pela cadeia `cause`, com limite de profundidade (a cadeia pode ser circular). */
function findCauseCode(error: unknown): string | undefined {
  let current = readCause(error);

  for (let depth = 0; depth < MAX_CAUSE_DEPTH && current !== undefined; depth += 1) {
    const code = readStringCode(current);

    if (code !== undefined) {
      return code;
    }

    current = readCause(current);
  }

  return undefined;
}

/**
 * `kind` do erro do driver adapter (`meta.driverAdapterError.cause.kind`, ex.: `TlsConnectionError`). É um enum fixo, sem
 * host nem texto livre. No `$queryRaw` o Prisma devolve `P2010` para TLS, DNS e senha, e só o `kind` os distingue.
 */
function findAdapterErrorKind(error: unknown): string | undefined {
  if (typeof error !== "object" || error === null) {
    return undefined;
  }

  const { meta } = error as { meta?: { driverAdapterError?: { cause?: { kind?: unknown } } } };
  const kind = meta?.driverAdapterError?.cause?.kind;

  return typeof kind === "string" ? kind : undefined;
}

export async function checkDatabaseService(log: FastifyBaseLogger): Promise<boolean> {
  try {
    await prisma.$queryRaw`SELECT 1`;

    return true;
  } catch (error) {
    // Só códigos e o `kind`: a mensagem e a configuração do erro carregam a URL de conexão (host e senha).
    log.warn(
      { code: readStringCode(error), causeCode: findCauseCode(error), kind: findAdapterErrorKind(error) },
      "Readiness: falha ao consultar o banco.",
    );

    return false;
  }
}
