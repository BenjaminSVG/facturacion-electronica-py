/**
 * Validación del XML contra los XSD oficiales del SIFEN.
 *
 * Los XSD publicados están en `schemas/` tal como se descargaron, sin tocar.
 * Como sus `xs:include` apuntan a URL absolutas de ekuatia.set.gov.py, acá se
 * reescriben en memoria a nombres de archivo planos y se precargan todos en el
 * sistema de archivos virtual de xmllint. Así la validación es offline y los
 * originales quedan intactos para poder auditarlos.
 *
 * Importante: el esquema `siRecepDE_v150.xsd` exige `ds:Signature` y `gCamFuFD`
 * dentro de `rDE`. Un documento sin firmar y sin QR NO valida — por diseño del
 * esquema, no por un problema de este código. Por eso la validación se corre
 * sobre el documento final.
 */

import { readFile, readdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { validateXML } from 'xmllint-wasm';

const DIRECTORIO_SCHEMAS = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'schemas');

/** Esquema de entrada del servicio de recepción de DE. */
export const SCHEMA_PRINCIPAL = 'siRecepDE_v150.xsd';

/** Deja sólo el nombre del archivo en cada schemaLocation. */
function aRutasLocales(xsd: string): string {
  return xsd.replace(
    /schemaLocation\s*=\s*"[^"]*\/([^/"]+\.xsd)"/g,
    (_todo, archivo: string) => `schemaLocation="${archivo}"`,
  );
}

let cacheSchemas: { fileName: string; contents: string }[] | null = null;

async function cargarSchemas(): Promise<{ fileName: string; contents: string }[]> {
  if (cacheSchemas !== null) return cacheSchemas;

  const archivos = (await readdir(DIRECTORIO_SCHEMAS)).filter((f) => f.endsWith('.xsd'));
  cacheSchemas = await Promise.all(
    archivos.map(async (fileName) => ({
      fileName,
      contents: aRutasLocales(await readFile(join(DIRECTORIO_SCHEMAS, fileName), 'utf8')),
    })),
  );
  return cacheSchemas;
}

export interface ErrorValidacion {
  readonly mensaje: string;
  readonly linea: number | null;
}

export interface ResultadoValidacion {
  readonly valido: boolean;
  readonly errores: readonly ErrorValidacion[];
  /** Salida cruda de xmllint, útil para depurar. */
  readonly salida: string;
}

/** Valida un XML contra el esquema oficial indicado. */
export async function validarContraXSD(
  xml: string,
  schemaPrincipal = SCHEMA_PRINCIPAL,
): Promise<ResultadoValidacion> {
  const schemas = await cargarSchemas();
  const principal = schemas.find((s) => s.fileName === schemaPrincipal);
  if (principal === undefined) {
    throw new Error(`No se encontró el esquema "${schemaPrincipal}" en ${DIRECTORIO_SCHEMAS}.`);
  }

  const resultado = await validateXML({
    xml: [{ fileName: 'documento.xml', contents: xml }],
    schema: [principal],
    preload: schemas.filter((s) => s.fileName !== schemaPrincipal),
  });

  return {
    valido: resultado.valid,
    errores: resultado.errors.map((e) => ({
      mensaje: e.message,
      linea: e.loc?.lineNumber ?? null,
    })),
    salida: resultado.rawOutput,
  };
}
