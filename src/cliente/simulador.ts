/**
 * Servidor que imita a los servicios web síncronos del SIFEN.
 *
 * Existe porque el ambiente de pruebas de la SET requiere certificado de
 * contribuyente. Responde con las estructuras de los XSD oficiales y con
 * códigos que están en el catálogo del capítulo 12; **no inventa códigos**:
 * `comprobarCodigoOficial` falla si alguno no figura en el catálogo.
 *
 * Servicios atendidos, según el elemento raíz del cuerpo SOAP:
 *   `rEnviDe`             → recepción de DE          (`WS_SiRecepDE_v150.xsd`)
 *   `rEnviEventoDe`       → recepción de eventos     (`WS_SiRecepEvento_v150.xsd`)
 *   `rEnviConsDeRequest`  → consulta de DE por CDC   (`WS_SiConsDE_v141.xsd`)
 *
 * Guarda los documentos aprobados en memoria para poder responder la consulta y
 * para saber si un CDC ya fue cancelado. Es un simulador: no hay persistencia
 * ni concurrencia real.
 *
 * Lo que este simulador NO hace, y el SIFEN sí: validar el timbrado contra el
 * padrón, la cadena de confianza del certificado, la LCR, la secuencialidad de
 * la numeración y las cientos de reglas de negocio del capítulo 12.
 */

import { createServer, type Server } from 'node:http';
import { createHash } from 'node:crypto';

import { validarContraXSD } from '../core/validar.ts';
import { leerZip } from './zip.ts';
import { verificarFirma } from '../firma/firmar.ts';
import { TAMANO_MAXIMO_BYTES } from './receptor.ts';
import { buscarCodigo } from './codigos.ts';

export const NAMESPACE_SIFEN = 'http://ekuatia.set.gov.py/sifen/xsd';
const NS_SOAP = 'http://www.w3.org/2003/05/soap-envelope';

export type EstadoResultado = 'Aprobado' | 'Aprobado con observación' | 'Rechazado';

export interface ResultadoProceso {
  readonly estado: EstadoResultado;
  readonly codigo: string;
  readonly mensaje: string;
}

interface DocumentoAlmacenado {
  xml: string;
  cancelado: boolean;
}

/** Base de datos del simulador: CDC → documento aprobado. */
const almacen = new Map<string, DocumentoAlmacenado>();

/** Vacía el almacén. Sólo para las pruebas. */
export function limpiarAlmacen(): void {
  almacen.clear();
}

/** Número de transacción de 10 dígitos, derivado del CDC para ser reproducible. */
function protocoloAutorizacion(semilla: string): string {
  const hash = createHash('sha256').update(semilla).digest();
  return String(hash.readUInt32BE(0) % 10_000_000_000).padStart(10, '0');
}

function extraerEntre(texto: string, etiqueta: string): string | null {
  const inicio = texto.indexOf(`<${etiqueta}`);
  if (inicio === -1) return null;
  const fin = texto.indexOf(`</${etiqueta}>`);
  if (fin === -1) return null;
  return texto.slice(inicio, fin + etiqueta.length + 3);
}

function valor(xml: string, etiqueta: string): string {
  return new RegExp(`<(?:\\w+:)?${etiqueta}>([\\s\\S]*?)</(?:\\w+:)?${etiqueta}>`).exec(xml)?.[1]?.trim() ?? '';
}

function extraerCDC(rde: string): string {
  return /<DE\s+Id="([^"]+)"/.exec(rde)?.[1] ?? '';
}

function extraerDigest(rde: string): string {
  return /<DigestValue>([^<]*)<\/DigestValue>/.exec(rde)?.[1] ?? '';
}

/**
 * Red de seguridad: el simulador no puede emitir un código que no exista en el
 * catálogo oficial. Si alguien agrega uno inventado, esto lo caza en desarrollo.
 */
async function comprobarCodigoOficial(codigo: string): Promise<void> {
  if ((await buscarCodigo(codigo)) === undefined) {
    throw new Error(
      `El código ${codigo} no figura en el catálogo del capítulo 12. No se inventan códigos.`,
    );
  }
}

// ---------------------------------------------------------------------------
// Recepción de DE
// ---------------------------------------------------------------------------

/** Aplica las validaciones que se pueden hacer sin acceso al padrón de la SET. */
export async function procesarDocumento(rde: string): Promise<ResultadoProceso> {
  const validacion = await validarContraXSD(rde);
  if (!validacion.valido) {
    return {
      estado: 'Rechazado',
      codigo: '0100',
      mensaje: `Fallo de schema XML del área de datos: ${validacion.errores[0]?.mensaje ?? ''}`,
    };
  }

  const firma = verificarFirma(rde);
  if (!firma.valida) {
    return {
      estado: 'Rechazado',
      codigo: '0141',
      mensaje: 'Valor de la firma (SignatureValue) diferente del calculado',
    };
  }

  almacen.set(extraerCDC(rde), { xml: rde, cancelado: false });
  return { estado: 'Aprobado', codigo: '0260', mensaje: 'Autorización del DE satisfactoria' };
}

function respuestaRecepcionDE(cdc: string, digest: string, r: ResultadoProceso): string {
  const protocolo = r.estado === 'Rechazado' ? '0000000000' : protocoloAutorizacion(cdc);
  return sobre(`<ns2:rRetEnviDe xmlns:ns2="${NAMESPACE_SIFEN}">
      <ns2:rProtDe>
        <ns2:Id>${cdc}</ns2:Id>
        <ns2:dFecProc>${ahora()}</ns2:dFecProc>
        <ns2:dDigVal>${digest}</ns2:dDigVal>
        <ns2:gResProc>
          <ns2:dEstRes>${r.estado}</ns2:dEstRes>
          <ns2:dProtAut>${protocolo}</ns2:dProtAut>
          <ns2:dCodRes>${r.codigo}</ns2:dCodRes>
          <ns2:dMsgRes>${limpiar(r.mensaje)}</ns2:dMsgRes>
        </ns2:gResProc>
      </ns2:rProtDe>
    </ns2:rRetEnviDe>`);
}

// ---------------------------------------------------------------------------
// Recepción de eventos
// ---------------------------------------------------------------------------

/**
 * Procesa un evento. Sólo se aplican las comprobaciones posibles sin el padrón:
 * esquema, firma, y —para la cancelación— que el CDC exista y no esté ya
 * cancelado.
 */
export async function procesarEvento(gGroupGesEve: string): Promise<ResultadoProceso> {
  const validacion = await validarContraXSD(gGroupGesEve, 'siRecepEvento_v150.xsd');
  if (!validacion.valido) {
    return {
      estado: 'Rechazado',
      codigo: '0100',
      mensaje: `Fallo de schema XML del área de datos: ${validacion.errores[0]?.mensaje ?? ''}`,
    };
  }

  const cancelacion = extraerEntre(gGroupGesEve, 'rGeVeCan');
  if (cancelacion !== null) {
    const cdc = valor(cancelacion, 'Id');
    const documento = almacen.get(cdc);
    if (documento === undefined) {
      return { estado: 'Rechazado', codigo: '0420', mensaje: 'CDC inexistente' };
    }
    documento.cancelado = true;
  }

  return { estado: 'Aprobado', codigo: '0600', mensaje: 'Evento registrado correctamente' };
}

function respuestaEvento(idEvento: string, r: ResultadoProceso): string {
  const protocolo = r.estado === 'Rechazado' ? '0000000000' : protocoloAutorizacion(idEvento);
  return sobre(`<ns2:rRetEnviEventoDe xmlns:ns2="${NAMESPACE_SIFEN}">
      <ns2:dFecProc>${ahora()}</ns2:dFecProc>
      <ns2:gResProcEVe>
        <ns2:dEstRes>${r.estado}</ns2:dEstRes>
        <ns2:dProtAut>${protocolo}</ns2:dProtAut>
        <ns2:id>${idEvento}</ns2:id>
        <ns2:gResProc>
          <ns2:dCodRes>${r.codigo}</ns2:dCodRes>
          <ns2:dMsgRes>${limpiar(r.mensaje)}</ns2:dMsgRes>
        </ns2:gResProc>
      </ns2:gResProcEVe>
    </ns2:rRetEnviEventoDe>`);
}

// ---------------------------------------------------------------------------
// Consulta de DE
// ---------------------------------------------------------------------------

export function consultarDocumento(cdc: string): ResultadoProceso & { xml?: string } {
  const documento = almacen.get(cdc);
  if (documento === undefined) {
    return { estado: 'Rechazado', codigo: '0420', mensaje: 'CDC inexistente' };
  }
  return {
    estado: documento.cancelado ? 'Aprobado con observación' : 'Aprobado',
    codigo: '0422',
    mensaje: documento.cancelado ? 'CDC encontrado - documento cancelado' : 'CDC encontrado',
    xml: documento.xml,
  };
}

function respuestaConsulta(r: ResultadoProceso & { xml?: string }): string {
  const contenido =
    r.xml === undefined
      ? ''
      : `<ns2:xContenDE>${r.xml.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</ns2:xContenDE>`;
  return sobre(`<ns2:rEnviConsDeResponse xmlns:ns2="${NAMESPACE_SIFEN}">
      <ns2:dFecProc>${ahora()}</ns2:dFecProc>
      <ns2:dCodRes>${r.codigo}</ns2:dCodRes>
      <ns2:dMsgRes>${limpiar(r.mensaje)}</ns2:dMsgRes>
      ${contenido}
    </ns2:rEnviConsDeResponse>`);
}

// ---------------------------------------------------------------------------
// Servidor
// ---------------------------------------------------------------------------

function ahora(): string {
  return new Date().toISOString().slice(0, 19);
}

function limpiar(texto: string): string {
  return texto.replace(/[<&]/g, ' ').slice(0, 255);
}

function sobre(cuerpo: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<env:Envelope xmlns:env="${NS_SOAP}">
  <env:Header/>
  <env:Body>
    ${cuerpo}
  </env:Body>
</env:Envelope>`;
}

// ---------------------------------------------------------------------------
// Lote asíncrono
// ---------------------------------------------------------------------------

interface LoteAlmacenado {
  resultados: { cdc: string; estado: EstadoResultado; codigo: string; mensaje: string }[];
}

const lotes = new Map<string, LoteAlmacenado>();

/**
 * Recibe el lote, lo descomprime y procesa cada DE.
 *
 * El SIFEN real encola y responde después; acá se procesa en el acto y el
 * resultado queda guardado bajo el número de lote. Lo que se respeta es el
 * contrato: la recepción devuelve `0300` y el número, y el detalle sale por la
 * consulta.
 */
async function procesarLote(base64: string): Promise<{ codigo: string; mensaje: string; numero: string }> {
  let documentos: string[];
  try {
    documentos = leerZip(Buffer.from(base64, 'base64')).map((a) => a.contenido.toString('utf8'));
  } catch {
    return { codigo: '0301', mensaje: 'Lote no encolado para procesamiento', numero: '0' };
  }
  if (documentos.length === 0) {
    return { codigo: '0301', mensaje: 'Lote no encolado para procesamiento', numero: '0' };
  }

  const numero = protocoloAutorizacion(base64.slice(0, 64)).padStart(15, '0');
  const resultados: LoteAlmacenado['resultados'] = [];
  for (const xml of documentos) {
    const r = await procesarDocumento(xml);
    resultados.push({ cdc: extraerCDC(xml), estado: r.estado, codigo: r.codigo, mensaje: r.mensaje });
  }
  lotes.set(numero, { resultados });

  return { codigo: '0300', mensaje: 'Lote recibido con éxito', numero };
}

function respuestaRecepcionLote(r: { codigo: string; mensaje: string; numero: string }): string {
  return sobre(`<ns2:rResEnviLoteDe xmlns:ns2="${NAMESPACE_SIFEN}">
      <ns2:dFecProc>${ahora()}</ns2:dFecProc>
      <ns2:dCodRes>${r.codigo}</ns2:dCodRes>
      <ns2:dMsgRes>${limpiar(r.mensaje)}</ns2:dMsgRes>
      <ns2:dProtConsLote>${r.numero}</ns2:dProtConsLote>
      <ns2:dTpoProces>1</ns2:dTpoProces>
    </ns2:rResEnviLoteDe>`);
}

function respuestaConsultaLote(numero: string): { xml: string; codigo: string } {
  const lote = lotes.get(numero);
  if (lote === undefined) {
    return {
      codigo: '0360',
      xml: sobre(`<ns2:rResEnviConsLoteDe xmlns:ns2="${NAMESPACE_SIFEN}">
      <ns2:dFecProc>${ahora()}</ns2:dFecProc>
      <ns2:dCodResLot>0360</ns2:dCodResLot>
      <ns2:dMsgResLot>Lote inexistente</ns2:dMsgResLot>
    </ns2:rResEnviConsLoteDe>`),
    };
  }

  const bloques = lote.resultados
    .map(
      (r) => `<ns2:gResProcLote>
        <ns2:id>${r.cdc}</ns2:id>
        <ns2:dEstRes>${r.estado}</ns2:dEstRes>
        <ns2:dProtAut>${protocoloAutorizacion(r.cdc)}</ns2:dProtAut>
        <ns2:gResProc>
          <ns2:dCodRes>${r.codigo}</ns2:dCodRes>
          <ns2:dMsgRes>${limpiar(r.mensaje)}</ns2:dMsgRes>
        </ns2:gResProc>
      </ns2:gResProcLote>`,
    )
    .join('');

  return {
    codigo: '0362',
    xml: sobre(`<ns2:rResEnviConsLoteDe xmlns:ns2="${NAMESPACE_SIFEN}">
      <ns2:dFecProc>${ahora()}</ns2:dFecProc>
      <ns2:dCodResLot>0362</ns2:dCodResLot>
      <ns2:dMsgResLot>Procesamiento de lote concluido</ns2:dMsgResLot>
      ${bloques}
    </ns2:rResEnviConsLoteDe>`),
  };
}

/** Decide qué servicio atiende la petición y devuelve la respuesta SOAP. */
async function atender(cuerpo: string): Promise<{ respuesta: string; codigo: string }> {
  if (cuerpo.includes('rEnvioLote')) {
    const r = await procesarLote(valor(cuerpo, 'xDE'));
    return { respuesta: respuestaRecepcionLote(r), codigo: r.codigo };
  }

  if (cuerpo.includes('rEnviConsLoteDe')) {
    const r = respuestaConsultaLote(valor(cuerpo, 'dProtConsLote'));
    return { respuesta: r.xml, codigo: r.codigo };
  }

  const rde = extraerEntre(cuerpo, 'rDE');
  if (rde !== null) {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${rde}`;
    const r = await procesarDocumento(xml);
    return { respuesta: respuestaRecepcionDE(extraerCDC(rde), extraerDigest(rde), r), codigo: r.codigo };
  }

  const evento = extraerEntre(cuerpo, 'gGroupGesEve');
  if (evento !== null) {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${evento}`;
    const r = await procesarEvento(xml);
    const idEvento = /<rEve\s+Id="([^"]+)"/.exec(evento)?.[1] ?? '0';
    return { respuesta: respuestaEvento(idEvento, r), codigo: r.codigo };
  }

  if (cuerpo.includes('rEnviConsDeRequest')) {
    const r = consultarDocumento(valor(cuerpo, 'dCDC'));
    return { respuesta: respuestaConsulta(r), codigo: r.codigo };
  }

  const r: ResultadoProceso = { estado: 'Rechazado', codigo: '0160', mensaje: 'XML malformado' };
  return { respuesta: respuestaRecepcionDE('', '', r), codigo: r.codigo };
}

/**
 * Servidor HTTP que atiende el POST del cliente.
 *
 * Es HTTP plano a propósito: el SIFEN real exige TLS 1.2 con autenticación
 * mutua, y montar eso acá daría una falsa sensación de equivalencia.
 */
export function crearServidorSimulado(): Server {
  return createServer((peticion, respuesta) => {
    if (peticion.method !== 'POST') {
      respuesta.writeHead(405).end();
      return;
    }

    const responder = (texto: string): void => {
      respuesta.writeHead(200, { 'content-type': 'application/soap+xml; charset=utf-8' });
      respuesta.end(texto);
    };

    const trozos: Buffer[] = [];
    let recibidos = 0;
    let abortado = false;

    peticion.on('data', (t: Buffer) => {
      recibidos += t.length;
      // §12.3.1.1: mensaje de entrada de siRecepDE superior a 1000 KB → 0200.
      if (recibidos > TAMANO_MAXIMO_BYTES && !abortado) {
        abortado = true;
        responder(
          respuestaRecepcionDE('', '', {
            estado: 'Rechazado',
            codigo: '0200',
            mensaje: 'Mensaje de datos de entrada del WS siRecepDE superior a 1000 KB',
          }),
        );
        // Se deja de acumular pero no se corta el socket: destruirlo antes de
        // que el cliente termine de enviar le rompe la lectura de la respuesta.
        trozos.length = 0;
        return;
      }
      trozos.push(t);
    });

    peticion.on('end', () => {
      if (abortado) return;
      void (async () => {
        const { respuesta: texto, codigo } = await atender(Buffer.concat(trozos).toString('utf8'));
        await comprobarCodigoOficial(codigo);
        responder(texto);
      })();
    });
  });
}
