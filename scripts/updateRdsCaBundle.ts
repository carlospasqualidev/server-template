import { mkdir, rename, rm, writeFile } from "node:fs/promises";

const BUNDLE_URL = "https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem";
const CERTIFICATE_HEADER = "-----BEGIN CERTIFICATE-----";
// O pacote real tem mais de 100; abaixo disso a resposta veio truncada ou não é o pacote.
const MIN_CERTIFICATES = 10;
const DOWNLOAD_TIMEOUT_MS = 30_000;
const BYTE_ORDER_MARK = 0xfeff;

async function downloadBundle(): Promise<string> {
  const response = await fetch(BUNDLE_URL, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) });
  if (response.status !== 200) {
    throw new Error(`${BUNDLE_URL} respondeu ${response.status}; esperado 200.`);
  }
  return response.text();
}

// BOM, CRLF e a falta de quebra final mudariam o módulo entre máquinas e gerariam diff sem CA nova.
function normalizeBundle(rawBundle: string): string {
  const withoutByteOrderMark = rawBundle.charCodeAt(0) === BYTE_ORDER_MARK ? rawBundle.slice(1) : rawBundle;
  return `${withoutByteOrderMark.replace(/\r\n?/g, "\n").trimEnd()}\n`;
}

function countCertificates(bundle: string): number {
  if (!bundle.startsWith(CERTIFICATE_HEADER)) {
    throw new Error(`O conteúdo baixado não começa com ${CERTIFICATE_HEADER}.`);
  }
  const certificateCount = bundle.split(CERTIFICATE_HEADER).length - 1;
  if (certificateCount < MIN_CERTIFICATES) {
    throw new Error(`O pacote tem ${certificateCount} certificados; o mínimo aceito é ${MIN_CERTIFICATES}.`);
  }
  // O PEM vai dentro de um template literal: escapar em silêncio mudaria o certificado gravado.
  if (/[`\\]|\$\{/.test(bundle)) {
    throw new Error("O pacote contém caracteres que quebrariam o template literal (`, \\ ou ${).");
  }
  return certificateCount;
}

function buildModule(bundle: string, fetchedAt: string): string {
  return [
    `// Fonte: ${BUNDLE_URL}`,
    "// Gerado por `pnpm run db:ca:update` a partir do pacote global de CAs do RDS (URL acima). Não edite à mão.",
    "",
    `export const RDS_CA_BUNDLE_FETCHED_AT: string = "${fetchedAt}";`,
    "",
    `export const RDS_CA_BUNDLE: string = \`${bundle}\`;`,
    "",
  ].join("\n");
}

try {
  const bundle = normalizeBundle(await downloadBundle());
  const certificateCount = countCertificates(bundle);
  const fetchedAt = new Date().toISOString().slice(0, 10);

  await mkdir("src/lib/database", { recursive: true });
  // Grava ao lado e troca por rename: uma falha no meio da escrita não deixa o módulo commitado truncado.
  await writeFile("src/lib/database/rdsCaBundle.ts.tmp", buildModule(bundle, fetchedAt));
  await rename("src/lib/database/rdsCaBundle.ts.tmp", "src/lib/database/rdsCaBundle.ts");

  console.info(
    `CA do RDS gravada em src/lib/database/rdsCaBundle.ts (${certificateCount} certificados, ${fetchedAt}).`,
  );
} catch (error) {
  await rm("src/lib/database/rdsCaBundle.ts.tmp", { force: true });
  const reason = error instanceof Error ? error.message : String(error);
  console.error(`Falha ao atualizar a CA do RDS; o módulo não foi alterado. ${reason}`);
  process.exitCode = 1;
}
