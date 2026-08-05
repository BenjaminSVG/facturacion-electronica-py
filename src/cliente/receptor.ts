/**
 * Cliente del WS de recepción síncrona de Documentos Electrónicos (siRecepDE).
 *
 * Por defecto habla con el simulador local. El modo real se activa con
 * `SIFEN_MODO=real` y NUNCA fue probado contra el SIFEN: hace falta un
 * certificado de contribuyente para el TLS con autenticación mutua que exige el
 * Manual Técnico v150 §7.9.
 *
 * Endpoints oficiales (§7.10):
 *   producción https://sifen.set.gov.py/de/ws/sync/recibe.wsdl?wsdl
 *   test       https://sifen-test.set.gov.py/de/ws/sync/recibe.wsd?wsdl
 */

import { request as requestHttps, type RequestOptions } from 'node:https';
import { request as requestHttp } from 'node:http';

export const ENDPOINT_PRODUCCION = 'https://sifen.set.gov.py/de/ws/sync/recibe.wsdl';
/** El manual lo escribe sin la "l" final; ver P4 en docs/PENDIENTE-VERIFICAR.md. */
export const ENDPOINT_TEST = 'https://sifen-test.set.gov.py/de/ws/sync/recibe.wsd';

/** Recepción de eventos y consulta de DE (§7.10). */
export const ENDPOINT_EVENTOS_PRODUCCION = 'https://sifen.set.gov.py/de/ws/eventos/evento.wsdl';
export const ENDPOINT_EVENTOS_TEST = 'https://sifen-test.set.gov.py/de/ws/eventos/evento.wsdl';
export const ENDPOINT_CONSULTA_PRODUCCION = 'https://sifen.set.gov.py/de/ws/consultas/consulta.wsdl';
export const ENDPOINT_CONSULTA_TEST = 'https://sifen-test.set.gov.py/de/ws/consultas/consulta.wsdl';

const NS_SOAP = 'http://www.w3.org/2003/05/soap-envelope';
const NAMESPACE_SIFEN = 'http://ekuatia.set.gov.py/sifen/xsd';

export interface RespuestaRecepcion {
  readonly cdc: string;
  readonly estado: string;
  readonly codigo: string;
  readonly mensaje: string;
  readonly protocoloAutorizacion: string;
  readonly fechaProceso: string;
  /** SOAP crudo, para poder mostrarlo tal cual en la demo. */
  readonly xmlRespuesta: string;
}

export interface OpcionesEnvio {
  readonly url: string;
  /** dId: identificador de control de envío, hasta 15 dígitos. */
  readonly idEnvio?: string;
  /** Certificado y clave del contribuyente, sólo para el modo real. */
  readonly certificadoClientePem?: string;
  readonly clavePrivadaPem?: string;
  /** Milisegundos antes de abandonar la llamada. */
  readonly timeoutMs?: number;
  /** Tope de tamaño del mensaje. Por defecto el de siRecepDE (1000 KB). */
  readonly tamanoMaximoBytes?: number;
}

/**
 * Tamaño máximo del mensaje de entrada de siRecepDE: 1000 KB (§12.3.1.1). Pasado
 * ese límite el SIFEN devuelve el código 0200, así que no vale la pena enviarlo.
 */
export const TAMANO_MAXIMO_BYTES = 1000 * 1024;

/** Envuelve el `rDE` en el `rEnviDe` del WS, según WS_SiRecepDE_v150.xsd. */
export function construirSobreSoap(rde: string, idEnvio: string): string {
  const sinDeclaracion = rde.replace(/^<\?xml[^>]*\?>\s*/, '');
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="${NS_SOAP}">
  <soap:Header/>
  <soap:Body>
    <rEnviDe xmlns="${NAMESPACE_SIFEN}">
      <dId>${idEnvio}</dId>
      <xDE>${sinDeclaracion}</xDE>
    </rEnviDe>
  </soap:Body>
</soap:Envelope>`;
}

function extraer(xml: string, etiqueta: string): string {
  const expresion = new RegExp(`<(?:\\w+:)?${etiqueta}>([\\s\\S]*?)</(?:\\w+:)?${etiqueta}>`);
  return expresion.exec(xml)?.[1]?.trim() ?? '';
}

export function interpretarRespuesta(xml: string): RespuestaRecepcion {
  return {
    cdc: extraer(xml, 'Id'),
    estado: extraer(xml, 'dEstRes'),
    codigo: extraer(xml, 'dCodRes'),
    mensaje: extraer(xml, 'dMsgRes'),
    protocoloAutorizacion: extraer(xml, 'dProtAut'),
    fechaProceso: extraer(xml, 'dFecProc'),
    xmlRespuesta: xml,
  };
}

/** Envoltura SOAP para la consulta de DE por CDC (`WS_SiConsDE_v141.xsd`). */
export function construirSobreConsulta(cdc: string, idEnvio: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="${NS_SOAP}">
  <soap:Header/>
  <soap:Body>
    <rEnviConsDeRequest xmlns="${NAMESPACE_SIFEN}">
      <dId>${idEnvio}</dId>
      <dCDC>${cdc}</dCDC>
    </rEnviConsDeRequest>
  </soap:Body>
</soap:Envelope>`;
}

/** POST del sobre SOAP y lectura de la respuesta cruda. */
export async function postSoap(sobre: string, opciones: OpcionesEnvio): Promise<string> {
  const tamano = Buffer.byteLength(sobre);
  const tope = opciones.tamanoMaximoBytes ?? TAMANO_MAXIMO_BYTES;
  if (tamano > tope) {
    throw new Error(
      `El mensaje pesa ${Math.round(tamano / 1024)} KB y el máximo de siRecepDE es ${Math.round(tope / 1024)} KB (código 0200).`,
    );
  }

  const url = new URL(opciones.url);
  const seguro = url.protocol === 'https:';
  const timeoutMs = opciones.timeoutMs ?? 30_000;

  const configuracion: RequestOptions = {
    method: 'POST',
    hostname: url.hostname,
    port: url.port !== '' ? Number(url.port) : seguro ? 443 : 80,
    path: url.pathname + url.search,
    headers: {
      'content-type': 'application/soap+xml; charset=utf-8',
      'content-length': tamano,
    },
    timeout: timeoutMs,
    // El SIFEN autentica al cliente por certificado (TLS mutuo), no por token.
    ...(opciones.certificadoClientePem !== undefined
      ? { cert: opciones.certificadoClientePem, key: opciones.clavePrivadaPem }
      : {}),
  };

  return new Promise<string>((resolver, rechazar) => {
    const peticion = (seguro ? requestHttps : requestHttp)(configuracion, (respuesta) => {
      const trozos: Buffer[] = [];
      respuesta.on('data', (t: Buffer) => trozos.push(t));
      respuesta.on('end', () => resolver(Buffer.concat(trozos).toString('utf8')));
    });
    // `timeout` sólo emite el evento; hay que cortar la conexión a mano, si no
    // la promesa queda colgada para siempre.
    peticion.on('timeout', () => {
      peticion.destroy(new Error(`El receptor no respondió en ${timeoutMs} ms.`));
    });
    peticion.on('error', rechazar);
    peticion.end(sobre);
  });
}

/** Envía un DE al WS de recepción síncrona. */
export async function enviarDocumento(
  rde: string,
  opciones: OpcionesEnvio,
): Promise<RespuestaRecepcion> {
  const sobre = construirSobreSoap(rde, opciones.idEnvio ?? '1');
  return interpretarRespuesta(await postSoap(sobre, opciones));
}

/** Envía un evento firmado al WS de recepción de eventos. */
export async function enviarEvento(
  eventoFirmado: string,
  opciones: OpcionesEnvio,
): Promise<RespuestaRecepcion> {
  const sinDeclaracion = eventoFirmado.replace(/^<\?xml[^>]*\?>\s*/, '');
  const sobre = `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="${NS_SOAP}">
  <soap:Header/>
  <soap:Body>
    <rEnviEventoDe xmlns="${NAMESPACE_SIFEN}">
      <dId>${opciones.idEnvio ?? '1'}</dId>
      <dEvReg>${sinDeclaracion}</dEvReg>
    </rEnviEventoDe>
  </soap:Body>
</soap:Envelope>`;
  return interpretarRespuesta(await postSoap(sobre, opciones));
}

export interface RespuestaConsulta {
  readonly codigo: string;
  readonly mensaje: string;
  readonly fechaProceso: string;
  /** El `rDE` completo, si el CDC existe. */
  readonly documento?: string;
  readonly xmlRespuesta: string;
}

/** Consulta un DE por su CDC (`siConsDE`). */
export async function consultarDE(
  cdc: string,
  opciones: OpcionesEnvio,
): Promise<RespuestaConsulta> {
  const xml = await postSoap(construirSobreConsulta(cdc, opciones.idEnvio ?? '1'), opciones);
  const contenido = extraer(xml, 'xContenDE');
  return {
    codigo: extraer(xml, 'dCodRes'),
    mensaje: extraer(xml, 'dMsgRes'),
    fechaProceso: extraer(xml, 'dFecProc'),
    ...(contenido === ''
      ? {}
      : { documento: contenido.replace(/&lt;/g, '<').replace(/&amp;/g, '&') }),
    xmlRespuesta: xml,
  };
}

export type ModoCliente = 'simulado' | 'real';

/** Lee la configuración del entorno. Por defecto, simulado. */
export function modoDesdeEntorno(): ModoCliente {
  return process.env['SIFEN_MODO'] === 'real' ? 'real' : 'simulado';
}
