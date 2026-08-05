/**
 * Envío por lote (asíncrono) y consulta del resultado.
 *
 * La *Guía de Mejores Prácticas para la Gestión del Envío de DE* (DNIT,
 * 25/10/2024) recomienda el asíncrono para volumen. El flujo es en dos tiempos:
 *
 *   1. `siRecepLoteDE` recibe el lote y devuelve un **número de lote**
 *      (`dProtConsLote`) y un tiempo medio de proceso (`dTpoProces`);
 *   2. pasado ese tiempo, `siResultLoteDE` devuelve el resultado de cada DE.
 *
 * `WS_SiRecepLoteDE_v141.xsd` declara `xDE` como `xs:base64Binary` con
 * `expectedContentTypes="application/zip"`: el lote va comprimido.
 *
 * Límites del manual: el mensaje de `siRecepLoteDE` no puede superar los
 * **10.000 KB** (§12.3.2.1, código 0270).
 */

import { crearZip } from './zip.ts';
import { postSoap, type OpcionesEnvio } from './receptor.ts';

const NS_SOAP = 'http://www.w3.org/2003/05/soap-envelope';
const NAMESPACE_SIFEN = 'http://ekuatia.set.gov.py/sifen/xsd';

/** §12.3.2.1: mensaje de siRecepLoteDE superior a 10.000 KB → código 0270. */
export const TAMANO_MAXIMO_LOTE_BYTES = 10_000 * 1024;

export const ENDPOINT_LOTE_PRODUCCION = 'https://sifen.set.gov.py/de/ws/async/recibe-lote.wsdl';
export const ENDPOINT_LOTE_TEST = 'https://sifen-test.set.gov.py/de/ws/async/recibe-lote.wsdl';
export const ENDPOINT_CONSULTA_LOTE_PRODUCCION =
  'https://sifen.set.gov.py/de/ws/consultas/consulta-lote.wsdl';
export const ENDPOINT_CONSULTA_LOTE_TEST =
  'https://sifen-test.set.gov.py/de/ws/consultas/consulta-lote.wsdl';

function extraer(xml: string, etiqueta: string): string {
  return (
    new RegExp(`<(?:\\w+:)?${etiqueta}>([\\s\\S]*?)</(?:\\w+:)?${etiqueta}>`)
      .exec(xml)?.[1]
      ?.trim() ?? ''
  );
}

/**
 * Empaqueta los `rDE` en un ZIP y lo codifica en base64, listo para `xDE`.
 *
 * Cada documento va como un archivo distinto dentro del ZIP, nombrado por su
 * posición: el manual no fija los nombres.
 */
export function empaquetarLote(documentos: readonly string[], fecha = new Date()): string {
  if (documentos.length === 0) throw new Error('El lote no puede ir vacío.');

  const zip = crearZip(
    documentos.map((xml, indice) => ({
      nombre: `de-${String(indice + 1).padStart(4, '0')}.xml`,
      contenido: Buffer.from(xml, 'utf8'),
    })),
    fecha,
  );
  return zip.toString('base64');
}

export function construirSobreLote(documentos: readonly string[], idEnvio: string, fecha?: Date): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="${NS_SOAP}">
  <soap:Header/>
  <soap:Body>
    <rEnvioLote xmlns="${NAMESPACE_SIFEN}">
      <dId>${idEnvio}</dId>
      <xDE>${empaquetarLote(documentos, fecha)}</xDE>
    </rEnvioLote>
  </soap:Body>
</soap:Envelope>`;
}

export interface RespuestaLote {
  readonly codigo: string;
  readonly mensaje: string;
  /** Número de lote con el que después se consulta el resultado. */
  readonly numeroLote: string;
  /** Tiempo medio de procesamiento, en segundos. */
  readonly tiempoEstimadoSegundos: number;
  readonly xmlRespuesta: string;
}

/** Envía un lote de documentos ya firmados. */
export async function enviarLote(
  documentos: readonly string[],
  opciones: OpcionesEnvio,
): Promise<RespuestaLote> {
  const sobre = construirSobreLote(documentos, opciones.idEnvio ?? '1');

  const tamano = Buffer.byteLength(sobre);
  if (tamano > TAMANO_MAXIMO_LOTE_BYTES) {
    throw new Error(
      `El lote pesa ${Math.round(tamano / 1024)} KB y el máximo de siRecepLoteDE es 10.000 KB (código 0270).`,
    );
  }

  // El tope de 1000 KB de `postSoap` es el de siRecepDE, no el del lote.
  const xml = await postSoap(sobre, { ...opciones, tamanoMaximoBytes: TAMANO_MAXIMO_LOTE_BYTES });
  return {
    codigo: extraer(xml, 'dCodRes'),
    mensaje: extraer(xml, 'dMsgRes'),
    numeroLote: extraer(xml, 'dProtConsLote'),
    tiempoEstimadoSegundos: Number(extraer(xml, 'dTpoProces') || '0'),
    xmlRespuesta: xml,
  };
}

export interface ResultadoDocumentoLote {
  readonly cdc: string;
  readonly estado: string;
  readonly codigo: string;
  readonly mensaje: string;
}

export interface RespuestaConsultaLote {
  readonly codigoLote: string;
  readonly mensajeLote: string;
  readonly documentos: readonly ResultadoDocumentoLote[];
  readonly xmlRespuesta: string;
}

/** Consulta el resultado de un lote ya enviado. */
export async function consultarLote(
  numeroLote: string,
  opciones: OpcionesEnvio,
): Promise<RespuestaConsultaLote> {
  const sobre = `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="${NS_SOAP}">
  <soap:Header/>
  <soap:Body>
    <rEnviConsLoteDe xmlns="${NAMESPACE_SIFEN}">
      <dId>${opciones.idEnvio ?? '1'}</dId>
      <dProtConsLote>${numeroLote}</dProtConsLote>
    </rEnviConsLoteDe>
  </soap:Body>
</soap:Envelope>`;

  const xml = await postSoap(sobre, opciones);
  const documentos = [...xml.matchAll(/<(?:\w+:)?gResProcLote>([\s\S]*?)<\/(?:\w+:)?gResProcLote>/g)].map(
    (m) => {
      const bloque = m[1] ?? '';
      return {
        cdc: extraer(bloque, 'id'),
        estado: extraer(bloque, 'dEstRes'),
        codigo: extraer(bloque, 'dCodRes'),
        mensaje: extraer(bloque, 'dMsgRes'),
      };
    },
  );

  return {
    codigoLote: extraer(xml, 'dCodResLot'),
    mensajeLote: extraer(xml, 'dMsgResLot'),
    documentos,
    xmlRespuesta: xml,
  };
}
