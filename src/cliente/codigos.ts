/**
 * Catálogo de códigos de respuesta y validación del SIFEN.
 *
 * Los 367 códigos salen del capítulo 12 del Manual Técnico v150 y de las Notas
 * Técnicas 1 a 27. Están en un JSON versionado, no incrustados en el código,
 * porque la DNIT los cambia por nota técnica sin tocar la versión del manual.
 *
 * Ninguno se inventa: si un código no está en el catálogo, no se usa.
 */

import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Efecto declarado en la columna "E" de las tablas del manual. */
export type EfectoCodigo = 'R' | 'N' | 'A' | '';

export interface CodigoRespuesta {
  /** Identificador de la validación, p. ej. "AE01" o "E735a". */
  readonly id: string;
  /** Código numérico de cuatro dígitos que devuelve el servicio. */
  readonly codigo: string;
  readonly mensaje: string;
  readonly observacion: string;
  /** R = rechazo, A = aprobado, N = notificación. */
  readonly efecto: EfectoCodigo;
  /** De dónde salió la fila: "MT150", "NT013", etc. */
  readonly origen: string;
}

const RUTA = join(dirname(fileURLToPath(import.meta.url)), 'codigos-respuesta.json');

let cache: Map<string, CodigoRespuesta> | null = null;

export async function cargarCodigos(): Promise<Map<string, CodigoRespuesta>> {
  if (cache !== null) return cache;
  const crudo = JSON.parse(await readFile(RUTA, 'utf8')) as { codigos: CodigoRespuesta[] };
  cache = new Map(crudo.codigos.map((c) => [c.codigo, c]));
  return cache;
}

/** Devuelve el código si existe en el catálogo oficial, o `undefined`. */
export async function buscarCodigo(codigo: string): Promise<CodigoRespuesta | undefined> {
  return (await cargarCodigos()).get(codigo);
}

/**
 * Códigos que conviene reintentar: el servicio está caído o saturado, no hay
 * nada malo en el documento. Cualquier otro rechazo es definitivo hasta que se
 * corrija el DE.
 *
 * `0161` AE02 servidor momentáneamente sin respuesta.
 * `0162` AE03 servidor paralizado, sin tiempo de regreso.
 */
export const CODIGOS_REINTENTABLES = new Set(['0161', '0162']);

export function esReintentable(codigo: string): boolean {
  return CODIGOS_REINTENTABLES.has(codigo);
}
