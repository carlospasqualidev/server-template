import { RDS_CA_BUNDLE } from "@/lib/database/rdsCaBundle";

/**
 * Hosts locais: só a própria máquina. O nome do serviço do compose (`postgres`) fica de fora: a suíte e a API rodam no
 * host, não na rede do compose, e ali o nome pode resolver (por search domain) para um servidor remoto.
 * A ordem aparece na mensagem de recusa da suíte (`src/tests/testDatabase.ts`).
 */
export const LOCAL_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "::1"]);

/** Parâmetros de query que o driver `pg` usa no lugar do host da URL. */
const HOST_OVERRIDE_PARAMS = ["host", "hostaddr"];

/** Parâmetros de SSL que o `pg` lê da URL e que se sobrepõem à opção `ssl` do código. */
const TLS_URL_PARAMS = [
  "ssl",
  "sslmode",
  "sslrootcert",
  "sslcert",
  "sslkey",
  "sslpassword",
  "sslnegotiation",
  "uselibpqcompat",
];

export interface DatabaseTlsOptions {
  ca: string;
  rejectUnauthorized: true;
}

function parseUrl(databaseUrl: string): URL | null {
  try {
    return new URL(databaseUrl);
  } catch {
    return null;
  }
}

/** Host da URL sem colchetes (IPv6) e em minúsculas. */
export function hostOf(url: URL): string {
  return url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
}

/** `true` só para URL válida cujo host é local e sem `?host=`/`?hostaddr=` (que o driver usaria no lugar dele). */
export function isLocalDatabaseUrl(databaseUrl: string): boolean {
  const url = parseUrl(databaseUrl);

  if (!url || HOST_OVERRIDE_PARAMS.some((param) => url.searchParams.has(param))) {
    return false;
  }

  return LOCAL_HOSTS.has(hostOf(url));
}

/** Parâmetros de SSL presentes na query, na ordem de `TLS_URL_PARAMS`. URL inválida devolve `[]`. */
export function findTlsUrlParams(databaseUrl: string): string[] {
  const url = parseUrl(databaseUrl);

  if (!url) {
    return [];
  }

  // `has`, e não `get`: pega também o parâmetro repetido (`?sslmode=a&sslmode=b`).
  return TLS_URL_PARAMS.filter((param) => url.searchParams.has(param));
}

/**
 * Opção `ssl` do driver `pg`: banco local sem TLS; remoto sempre com TLS validado pela CA da AWS (RDS).
 * O local é `false` explícito, nunca `undefined`: indefinido, o `pg` leria `PGSSLMODE` da máquina e a conexão passaria a
 * depender de algo fora do código.
 */
export function buildDatabaseSsl(databaseUrl: string): false | DatabaseTlsOptions {
  if (isLocalDatabaseUrl(databaseUrl)) {
    return false;
  }

  return { ca: RDS_CA_BUNDLE, rejectUnauthorized: true };
}
