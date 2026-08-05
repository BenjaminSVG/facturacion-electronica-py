/**
 * Código QR del KuDE.
 *
 * Manual Técnico v150 §13.8. El QR va en el campo J002 `dCarQR`, dentro de
 * `gCamFuFD`, que está fuera de la firma — por eso se puede insertar después de
 * firmar sin invalidarla. Y hay que hacerlo después, porque uno de los
 * parámetros es el `DigestValue` de la propia firma.
 */

import { createHash } from 'node:crypto';

export const URL_QR_PRODUCCION = 'https://ekuatia.set.gov.py/consultas/qr?';
export const URL_QR_TEST = 'https://ekuatia.set.gov.py/consultas-test/qr?';

export interface DatosQR {
  /** nVersion: versión del formato, 150. */
  readonly version: string;
  /** Id: el CDC (campo A002). */
  readonly cdc: string;
  /** dFeEmiDE tal como está en el XML (campo D002), sin convertir. */
  readonly fechaEmision: string;
  /** Valor de dRucRec (D206) o dNumIDRec (D210), según el receptor. */
  readonly identificacionReceptor: string;
  /**
   * Nombre del parámetro que corresponde a esa identificación.
   *
   * El cuadro de §13.8.2 lo escribe como "dRucRec/dNumIDRec": el receptor
   * contribuyente informa el RUC y el no contribuyente su documento, y el
   * parámetro del QR cambia de nombre en consecuencia.
   */
  readonly campoIdentificacionReceptor?: 'dRucRec' | 'dNumIDRec';
  /** F013 dTotGralOpe. */
  readonly totalGeneral: number;
  /** F016 dTotIVA. */
  readonly totalIVA: number;
  /** Cantidad de ocurrencias del campo E701, o sea de ítems. */
  readonly cantidadItems: number;
  /** DigestValue de la firma (campo XS17), en base64 tal como está en el XML. */
  readonly digestValue: string;
  /** IdCSC entregado por el SIFEN. */
  readonly idCSC: string;
}

/** Convierte a hexadecimal, como pide §13.8.3 para dFeEmiDE y DigestValue. */
function aHex(texto: string): string {
  return Buffer.from(texto, 'utf8').toString('hex');
}

/**
 * Paso 1: concatenar los parámetros en el orden del cuadro de §13.8.2.
 *
 * Los campos sin valor se completan con "0", según la nota del cuadro.
 */
export function construirDatosQR(datos: DatosQR): string {
  const parametros: [string, string][] = [
    ['nVersion', datos.version],
    ['Id', datos.cdc],
    ['dFeEmiDE', aHex(datos.fechaEmision)],
    [datos.campoIdentificacionReceptor ?? 'dRucRec', datos.identificacionReceptor],
    ['dTotGralOpe', formatearMonto(datos.totalGeneral)],
    ['dTotIVA', formatearMonto(datos.totalIVA)],
    ['cItems', String(datos.cantidadItems)],
    ['DigestValue', aHex(datos.digestValue)],
    ['IdCSC', datos.idCSC],
  ];
  return parametros.map(([clave, valor]) => `${clave}=${valor}`).join('&');
}

/** Los campos sin valor se completan con "0" (nota al pie del cuadro de §13.8.2). */
function formatearMonto(valor: number): string {
  if (!Number.isFinite(valor) || valor === 0) return '0';
  return String(Math.round(valor * 1e8) / 1e8);
}

/**
 * Pasos 2 y 3: concatenar el CSC al final de los datos y aplicar SHA-256.
 *
 * El CSC no se incluye nunca en la URL; sólo participa del hash.
 */
export function calcularHashQR(datosQR: string, csc: string): string {
  return createHash('sha256').update(datosQR + csc, 'utf8').digest('hex');
}

/** Paso 4: URL completa que se codifica en la imagen del QR. */
export function construirUrlQR(datos: DatosQR, csc: string, urlBase = URL_QR_PRODUCCION): string {
  const datosQR = construirDatosQR(datos);
  return `${urlBase}${datosQR}&cHashQR=${calcularHashQR(datosQR, csc)}`;
}

/**
 * Paso 5: insertar `gCamFuFD` con el QR dentro del `rDE` ya firmado.
 *
 * El `&` se escapa como `&amp;`, tal como exige §13.8.4.5. Se hace por texto y
 * no con un parser DOM a propósito: reserializar el documento podría alterar la
 * canonicalización del `DE` y romper la firma.
 */
export function insertarCamposFueraFirma(
  xmlFirmado: string,
  urlQR: string,
  informacionAdicional?: string,
): string {
  const qrEscapado = urlQR.replace(/&/g, '&amp;');
  const adicional =
    informacionAdicional === undefined
      ? ''
      : `<dInfAdic>${escaparTexto(informacionAdicional)}</dInfAdic>`;
  const bloque = `<gCamFuFD><dCarQR>${qrEscapado}</dCarQR>${adicional}</gCamFuFD>`;

  const cierre = xmlFirmado.lastIndexOf('</rDE>');
  if (cierre === -1) throw new Error('El XML firmado no tiene elemento rDE.');
  return xmlFirmado.slice(0, cierre) + bloque + xmlFirmado.slice(cierre);
}

function escaparTexto(texto: string): string {
  return texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
