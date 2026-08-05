/**
 * CDC — Código de Control del Documento Electrónico.
 *
 * 44 caracteres que identifican unívocamente un DE dentro del SIFEN. Va en el
 * atributo `Id` del elemento `DE` (campo A002) y es lo que la firma referencia.
 *
 * Fuente: Manual Técnico SIFEN v150, secciones 10.1 a 10.3.
 *
 * ⚠️ La tabla normativa de composición está publicada como imagen dentro del
 * PDF. El desglose de abajo se dedujo del ejemplo oficial de la sección 10.1 y
 * es la única partición compatible con él. Ver docs/PENDIENTE-VERIFICAR.md (P1).
 */

import { randomInt } from 'node:crypto';

/** Longitudes de cada tramo del CDC, en orden. Suman 44. */
const TRAMOS = [
  ['tipoDocumento', 2],
  ['rucEmisor', 8],
  ['dvRucEmisor', 1],
  ['establecimiento', 3],
  ['puntoExpedicion', 3],
  ['numeroDocumento', 7],
  ['tipoContribuyente', 1],
  ['fechaEmision', 8],
  ['tipoEmision', 1],
  ['codigoSeguridad', 9],
  ['dv', 1],
] as const satisfies ReadonlyArray<readonly [string, number]>;

export const LONGITUD_CDC = 44;

export type TipoContribuyente = 1 | 2;
export type TipoEmision = 1 | 2;

export interface DatosCDC {
  /** iTiDE. 1 = factura electrónica. */
  readonly tipoDocumento: number;
  /** RUC del emisor sin el dígito verificador. Se rellena con ceros a la izquierda. */
  readonly rucEmisor: string;
  /** Dígito verificador del RUC del emisor. */
  readonly dvRucEmisor: number;
  readonly establecimiento: string;
  readonly puntoExpedicion: string;
  readonly numeroDocumento: string;
  /** 1 = persona física, 2 = persona jurídica (tiTipCont del XSD). */
  readonly tipoContribuyente: TipoContribuyente;
  /** Fecha de emisión en formato AAAA-MM-DD. */
  readonly fechaEmision: string;
  /** 1 = normal, 2 = contingencia (tiTipEmi del XSD). */
  readonly tipoEmision: TipoEmision;
  /** dCodSeg: 9 dígitos aleatorios. Ver `generarCodigoSeguridad`. */
  readonly codigoSeguridad: string;
}

/** Desglose de un CDC ya armado. Mismos campos, más el DV final. */
export type CDCDesglosado = { [K in keyof DatosCDC]: string } & { readonly dv: string };

/**
 * Dígito verificador módulo 11 sobre los 43 primeros caracteres del CDC.
 *
 * Pesos 2..11 cíclicos, de derecha a izquierda.
 *
 * ⚠️ El manual sólo dice "módulo 11" y remite a un PDF cuyo enlace está caído.
 * Este algoritmo reproduce el DV del único ejemplo oficial disponible, pero la
 * rama `resto <= 1` no está cubierta por ningún ejemplo. Ver P2 en
 * docs/PENDIENTE-VERIFICAR.md.
 */
export function calcularDigitoVerificador(base: string): number {
  if (!/^[0-9]+$/.test(base)) {
    // El manual menciona convertir letras del RUC a su valor ASCII, pero no
    // define sobre qué tramo ni en qué momento. No lo adivinamos.
    throw new Error(
      `Base del dígito verificador con caracteres no numéricos: "${base}". ` +
        'El tratamiento de RUC con letras está sin verificar (P2 en docs/PENDIENTE-VERIFICAR.md).',
    );
  }

  let peso = 2;
  let suma = 0;
  for (let i = base.length - 1; i >= 0; i--) {
    suma += Number(base[i]) * peso;
    peso = peso === 11 ? 2 : peso + 1;
  }

  const resto = suma % 11;
  return resto <= 1 ? 0 : 11 - resto;
}

/** Rellena con ceros a la izquierda y falla si el valor no entra en la longitud. */
function tramo(nombre: string, valor: string | number, largo: number): string {
  const texto = String(valor);
  if (!/^[0-9]*$/.test(texto)) {
    throw new Error(`Campo "${nombre}" del CDC debe ser numérico, recibido "${texto}".`);
  }
  if (texto.length > largo) {
    throw new Error(`Campo "${nombre}" del CDC excede ${largo} dígitos: "${texto}".`);
  }
  return texto.padStart(largo, '0');
}

/** Arma el CDC completo, con su dígito verificador al final. */
export function generarCDC(datos: DatosCDC): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(datos.fechaEmision)) {
    throw new Error(`fechaEmision debe tener formato AAAA-MM-DD, recibido "${datos.fechaEmision}".`);
  }

  const base =
    tramo('tipoDocumento', datos.tipoDocumento, 2) +
    tramo('rucEmisor', datos.rucEmisor, 8) +
    tramo('dvRucEmisor', datos.dvRucEmisor, 1) +
    tramo('establecimiento', datos.establecimiento, 3) +
    tramo('puntoExpedicion', datos.puntoExpedicion, 3) +
    tramo('numeroDocumento', datos.numeroDocumento, 7) +
    tramo('tipoContribuyente', datos.tipoContribuyente, 1) +
    tramo('fechaEmision', datos.fechaEmision.replace(/-/g, ''), 8) +
    tramo('tipoEmision', datos.tipoEmision, 1) +
    tramo('codigoSeguridad', datos.codigoSeguridad, 9);

  return base + String(calcularDigitoVerificador(base));
}

/** Parte un CDC en sus tramos. No valida el dígito verificador. */
export function desglosarCDC(cdc: string): CDCDesglosado {
  if (cdc.length !== LONGITUD_CDC) {
    throw new Error(`El CDC debe tener ${LONGITUD_CDC} caracteres, recibido ${cdc.length}.`);
  }

  const partes: Record<string, string> = {};
  let pos = 0;
  for (const [nombre, largo] of TRAMOS) {
    partes[nombre] = cdc.slice(pos, pos + largo);
    pos += largo;
  }
  return partes as unknown as CDCDesglosado;
}

/** Verifica longitud, que sean todos dígitos y que el DV cierre. */
export function verificarCDC(cdc: string): boolean {
  if (cdc.length !== LONGITUD_CDC || !/^[0-9]+$/.test(cdc)) return false;
  return String(calcularDigitoVerificador(cdc.slice(0, -1))) === cdc.slice(-1);
}

/**
 * Genera un dCodSeg válido según la sección 10.3 del manual: 9 dígitos,
 * aleatorio, entre 000000001 y 999999999 y distinto del número de documento.
 *
 * Usa el generador criptográfico porque el manual exige "complejidad suficiente
 * para evitar la reproducción del valor".
 */
export function generarCodigoSeguridad(numeroDocumento?: string): string {
  for (;;) {
    const codigo = String(randomInt(1, 1_000_000_000)).padStart(9, '0');
    if (numeroDocumento === undefined || codigo !== numeroDocumento.padStart(9, '0')) {
      return codigo;
    }
  }
}
