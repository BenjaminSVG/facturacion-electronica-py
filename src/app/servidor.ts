/**
 * Servidor de la aplicación.
 *
 * Es el mismo que usaba la demo, más el historial persistente. Toda la lógica
 * corre acá; el navegador —o el WebView2 de la app de escritorio— sólo manda el
 * formulario y pinta el resultado, así no hace falta bundler ni framework.
 *
 * Dos modos de arranque:
 *   - `npm run demo` → puerto 3000, base en la carpeta de datos del usuario.
 *   - desde la app   → puerto efímero; imprime `LISTO <puerto> <token>` por
 *     stdout para que el proceso padre sepa a dónde apuntar el WebView2.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { readFile } from 'node:fs/promises';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { AddressInfo } from 'node:net';

import { emitirFactura } from '../emitir.ts';
import { escribirCertificadoDemo } from '../firma/cert.ts';
import { leerCertificadoDemo, verificarFirma, type MaterialFirma } from '../firma/firmar.ts';
import { generarKuDE } from '../kude/pdf.ts';
import { crearServidorSimulado } from '../cliente/simulador.ts';
import {
  ENDPOINT_PRODUCCION,
  ENDPOINT_TEST,
  enviarDocumento,
  modoDesdeEntorno,
} from '../cliente/receptor.ts';
import { URL_QR_TEST, calcularHashQR } from '../kude/qr.ts';
import { desglosarCDC } from '../core/cdc.ts';
import { MONEDA } from '../core/xml.ts';
import { validarContraXSD } from '../core/validar.ts';
import { evaluarCDC, evaluarReglas } from '../reglas/motor.ts';
import { CSC_DEMO, FACTURA_EJEMPLO, ID_CSC_DEMO } from '../ejemplo.ts';
import { Almacen, type EstadoDocumento, type RegistroDocumento } from '../almacen/almacen.ts';
import { crearZip, type ArchivoZip } from '../cliente/zip.ts';
import { nombreDePeriodo, rangoDePeriodo } from './periodos.ts';
import { Acceso } from './acceso.ts';
import { carpetaCertificados, carpetaDatos, rutaAcceso, rutaBaseDatos } from './rutas.ts';
import type { Factura, ItemFactura } from '../core/tipos.ts';

const DIRECTORIO_ESTATICO = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'demo');

const TIPOS_MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
};

/**
 * Cuánto se mantiene abierto un socket ocioso.
 *
 * Node cierra a los 5 segundos por defecto, y con una interfaz eso es poquísimo:
 * alcanza con que alguien se quede pensando qué escribir. El problema no es el
 * cierre en sí, sino la carrera — el cliente ya eligió un socket de su pool
 * cuando el servidor lo cierra, y la petición muere con ECONNRESET. Los GET se
 * reintentan solos por ser idempotentes; los POST no. O sea que lo que se
 * perdía era justo una emisión.
 *
 * Se descubrió porque la suite de pruebas fallaba siempre en la primera emisión
 * posterior a las pruebas de contraseña, que dejan varios segundos sin tráfico
 * mientras corre scrypt.
 */
export const KEEP_ALIVE_MS = 5 * 60_000;

const ESTADOS: readonly string[] = [
  'generado',
  'firmado',
  'enviado',
  'aprobado',
  'rechazado',
  'cancelado',
];

export interface OpcionesApp {
  /** `0` toma un puerto libre. */
  readonly puerto?: number;
  /** Ruta del archivo SQLite. Por defecto, el de la carpeta de datos del usuario. */
  readonly rutaBase?: string;
  /** Archivo con el hash de la contraseña. Por defecto, el de la carpeta de datos. */
  readonly rutaAcceso?: string;
}

export interface AppEnMarcha {
  readonly url: string;
  readonly puerto: number;
  readonly token: string;
  readonly rutaBase: string;
  cerrar(): Promise<void>;
}

/** El certificado de prueba se genera solo si falta, para que arranque de una. */
async function asegurarCertificado(): Promise<MaterialFirma> {
  try {
    return await leerCertificadoDemo();
  } catch {
    console.log('No hay certificado de prueba. Generando uno...');
    await escribirCertificadoDemo();
    return leerCertificadoDemo();
  }
}

/** Convierte lo que manda el formulario en una `Factura`, cayendo al ejemplo. */
function facturaDesdeFormulario(datos: Record<string, unknown>): Factura {
  const items = Array.isArray(datos['items']) ? (datos['items'] as Record<string, unknown>[]) : [];

  const convertidos: ItemFactura[] = items.map((item, indice) => {
    const tasa = Number(item['tasaIVA'] ?? 10);
    return {
      codigoInterno: String(item['codigoInterno'] ?? `ITEM-${indice + 1}`),
      descripcion: String(item['descripcion'] ?? 'Producto'),
      unidadMedida: 77,
      unidadMedidaDescripcion: 'UNI',
      cantidad: Number(item['cantidad'] ?? 1),
      precioUnitario: Number(item['precioUnitario'] ?? 0),
      afectacionIVA: tasa === 0 ? 3 : 1,
      tasaIVA: tasa === 0 ? 0 : tasa === 5 ? 5 : 10,
    };
  });

  return {
    ...FACTURA_EJEMPLO,
    fechaEmision: String(datos['fechaEmision'] ?? FACTURA_EJEMPLO.fechaEmision),
    timbrado: {
      ...FACTURA_EJEMPLO.timbrado,
      numero: String(datos['timbrado'] ?? FACTURA_EJEMPLO.timbrado.numero),
      establecimiento: String(datos['establecimiento'] ?? FACTURA_EJEMPLO.timbrado.establecimiento),
      puntoExpedicion: String(datos['puntoExpedicion'] ?? FACTURA_EJEMPLO.timbrado.puntoExpedicion),
      numeroDocumento: String(datos['numeroDocumento'] ?? FACTURA_EJEMPLO.timbrado.numeroDocumento),
    },
    emisor: {
      ...FACTURA_EJEMPLO.emisor,
      ruc: String(datos['rucEmisor'] ?? FACTURA_EJEMPLO.emisor.ruc),
      dv: Number(datos['dvEmisor'] ?? FACTURA_EJEMPLO.emisor.dv),
      nombre: String(datos['nombreEmisor'] ?? FACTURA_EJEMPLO.emisor.nombre),
    },
    receptor: {
      ...FACTURA_EJEMPLO.receptor,
      ruc: String(datos['rucReceptor'] ?? FACTURA_EJEMPLO.receptor.ruc),
      dv: Number(datos['dvReceptor'] ?? FACTURA_EJEMPLO.receptor.dv),
      nombre: String(datos['nombreReceptor'] ?? FACTURA_EJEMPLO.receptor.nombre),
    },
    items: convertidos.length > 0 ? convertidos : FACTURA_EJEMPLO.items,
  };
}

/** Compara en tiempo constante, para no filtrar el token carácter a carácter. */
function tokenValido(recibido: string | undefined, esperado: string): boolean {
  if (recibido === undefined) return false;
  const a = Buffer.from(recibido);
  const b = Buffer.from(esperado);
  return a.length === b.length && timingSafeEqual(a, b);
}

function responderJson(respuesta: ServerResponse, codigo: number, cuerpo: unknown): void {
  respuesta.writeHead(codigo, { 'content-type': 'application/json; charset=utf-8' });
  respuesta.end(JSON.stringify(cuerpo));
}

/** Lee el cuerpo con tope de tamaño. Devuelve `null` si ya respondió con 413. */
async function leerCuerpo(
  peticion: IncomingMessage,
  respuesta: ServerResponse,
): Promise<string | null> {
  const MAXIMO = 2 * 1024 * 1024;
  const trozos: Buffer[] = [];
  let recibidos = 0;
  for await (const trozo of peticion) {
    recibidos += (trozo as Buffer).length;
    if (recibidos > MAXIMO) {
      responderJson(respuesta, 413, { error: 'El cuerpo de la petición es demasiado grande.' });
      return null;
    }
    trozos.push(trozo as Buffer);
  }
  return Buffer.concat(trozos).toString('utf8');
}

/** Escapa un campo para CSV: comillas dobles y separador de miles conviven mal. */
function campoCSV(valor: unknown): string {
  const texto = valor === null || valor === undefined ? '' : String(valor);
  return `"${texto.replace(/"/g, '""')}"`;
}

const CABECERAS_CSV = [
  'CDC',
  'Estado',
  'Fecha',
  'Establecimiento',
  'Punto',
  'Numero',
  'RUC receptor',
  'Receptor',
  'Total',
  'Moneda',
  'Codigo',
  'Protocolo',
] as const;

function filaCSV(d: RegistroDocumento): string {
  return [
    d.cdc,
    d.estado,
    d.fechaEmision,
    d.establecimiento,
    d.puntoExpedicion,
    d.numeroDocumento,
    d.rucReceptor,
    d.nombreReceptor,
    d.total,
    d.moneda,
    d.codigoRespuesta,
    d.protocoloAutorizacion,
  ]
    .map(campoCSV)
    .join(',');
}

/** El BOM es lo que hace que Excel en Windows no rompa los acentos. */
function armarCSV(documentos: readonly RegistroDocumento[]): string {
  return `﻿${[CABECERAS_CSV.join(','), ...documentos.map(filaCSV)].join('\r\n')}\r\n`;
}

export async function arrancar(opciones: OpcionesApp = {}): Promise<AppEnMarcha> {
  // El certificado de la app vive con los datos del usuario, no con el programa.
  process.env['FACTURAPY_CERTS'] ??= carpetaCertificados();

  const material = await asegurarCertificado();
  const modo = modoDesdeEntorno();
  const rutaBase = opciones.rutaBase ?? rutaBaseDatos();
  const almacen = new Almacen(rutaBase);
  const acceso = new Acceso(opciones.rutaAcceso ?? rutaAcceso());

  // Quien tenga el token puede emitir facturas: 32 bytes de `randomBytes`, no un
  // identificador predecible. No se inyecta en la página ni se imprime por
  // stdout; se entrega sólo a quien acierta la contraseña.
  const token = randomBytes(32).toString('hex');

  // El simulador del WS de recepción escucha en el loopback; no se expone afuera.
  const simulador = crearServidorSimulado();
  await new Promise<void>((r) => simulador.listen(0, '127.0.0.1', r));
  const urlSimulador = `http://127.0.0.1:${(simulador.address() as AddressInfo).port}/`;

  const urlReceptor = (): string => {
    if (modo === 'simulado') return urlSimulador;
    return process.env['SIFEN_AMBIENTE'] === 'produccion' ? ENDPOINT_PRODUCCION : ENDPOINT_TEST;
  };

  /**
   * Inspecciona un `rDE` de cualquier origen: valida contra el XSD, verifica la
   * firma, desglosa el CDC y recalcula el hash del QR con el CSC que se le pase.
   */
  const inspeccionar = async (xml: string, csc: string): Promise<Record<string, unknown>> => {
    if (xml.trim() === '') throw new Error('No se recibió ningún XML.');

    const cdc = /<DE\s+Id="([^"]+)"/.exec(xml)?.[1] ?? '';
    const desglose = cdc.length === 44 ? desglosarCDC(cdc) : null;
    const [validacion, firma] = [await validarContraXSD(xml), verificarFirma(xml)];

    const urlQR = /<dCarQR>([\s\S]*?)<\/dCarQR>/
      .exec(xml)?.[1]
      ?.replace(/&amp;/g, '&')
      .trim();

    let qr: Record<string, unknown> | null = null;
    if (urlQR !== undefined) {
      const consulta = urlQR.slice(urlQR.indexOf('?') + 1);
      const corte = consulta.indexOf('&cHashQR=');
      if (corte !== -1) {
        const datos = consulta.slice(0, corte);
        const informado = consulta.slice(corte + '&cHashQR='.length);
        const recalculado = calcularHashQR(datos, csc);
        qr = {
          url: urlQR,
          parametros: Object.fromEntries(datos.split('&').map((p) => p.split('='))),
          hashInformado: informado,
          hashRecalculado: recalculado,
          coincide: informado === recalculado,
        };
      }
    }

    return {
      cdc,
      desglose,
      cdcValido: cdc === '' ? false : evaluarCDC(cdc) === null,
      validacion,
      firma: { valida: firma.valida, motivo: firma.motivo ?? null },
      qr,
    };
  };

  /** Emite, guarda y envía. El registro sigue el estado real en cada paso. */
  const emitir = async (cuerpo: Record<string, unknown>): Promise<Record<string, unknown>> => {
    const automatica = cuerpo['numeracionAutomatica'] !== false;
    const establecimiento = String(
      cuerpo['establecimiento'] ?? FACTURA_EJEMPLO.timbrado.establecimiento,
    );
    const puntoExpedicion = String(
      cuerpo['puntoExpedicion'] ?? FACTURA_EJEMPLO.timbrado.puntoExpedicion,
    );

    // La numeración se reserva en la base, no en memoria: es lo que impide que
    // dos emisiones seguidas repitan número.
    const numeroDocumento = automatica
      ? almacen.reservarNumero(establecimiento, puntoExpedicion)
      : String(cuerpo['numeroDocumento'] ?? FACTURA_EJEMPLO.timbrado.numeroDocumento);

    const factura = facturaDesdeFormulario({ ...cuerpo, numeroDocumento });

    const documento = await emitirFactura(factura, {
      material,
      csc: CSC_DEMO,
      idCSC: ID_CSC_DEMO,
      // La app apunta al ambiente de test: no tiene sentido publicar un QR de
      // producción para un documento que no existe en el SIFEN.
      urlQR: URL_QR_TEST,
    });

    almacen.registrar(documento.cdc, documento.xml, {
      // Un receptor innominado no tiene RUC: la columna queda en NULL, no en "".
      ...(factura.receptor.ruc !== undefined ? { rucReceptor: factura.receptor.ruc } : {}),
      nombreReceptor: factura.receptor.nombre,
      total: documento.totales.totalGeneral,
      // Este proyecto sólo emite en guaraníes (`MONEDA` en core/xml.ts). La
      // columna existe para cuando eso deje de ser cierto.
      moneda: MONEDA.codigo,
    });

    const pdf = await generarKuDE({
      factura,
      cdc: documento.cdc,
      totales: documento.totales,
      urlQR: documento.urlQR,
    });
    almacen.guardarKuDE(documento.cdc, pdf);

    almacen.transicionar(documento.cdc, 'firmado');

    const respuestaReceptor = await enviarDocumento(documento.xml, {
      url: urlReceptor(),
      idEnvio: String(Date.now()).slice(-15),
      ...(modo === 'real'
        ? {
            certificadoClientePem: material.certificadoPem,
            clavePrivadaPem: material.clavePrivadaPem,
          }
        : {}),
    });

    almacen.transicionar(documento.cdc, 'enviado', { sumarIntento: true });
    almacen.transicionar(
      documento.cdc,
      respuestaReceptor.estado === 'Aprobado' ? 'aprobado' : 'rechazado',
      {
        codigo: respuestaReceptor.codigo,
        mensaje: respuestaReceptor.mensaje,
        ...(respuestaReceptor.protocoloAutorizacion !== undefined
          ? { protocolo: respuestaReceptor.protocoloAutorizacion }
          : {}),
      },
    );

    return {
      modo,
      reglas: evaluarReglas(factura),
      desglose: desglosarCDC(documento.cdc),
      cdc: documento.cdc,
      totales: documento.totales,
      xml: documento.xml,
      urlQR: documento.urlQR,
      firma: { valida: documento.firmaValida, motivo: documento.firmaMotivo ?? null },
      validacion: documento.validacion,
      receptor: respuestaReceptor,
      kudeBase64: pdf.toString('base64'),
      numeroDocumento,
    };
  };

  /**
   * Traduce los parámetros de la URL a los filtros de `Almacen.listar`.
   *
   * `periodo` (año, mes o semana ISO) pisa a `desde`/`hasta`: si la pantalla
   * eligió un mes, el rango libre no tiene por qué contradecirlo.
   */
  const filtrosDesde = (parametros: URLSearchParams): Parameters<Almacen['listar']>[0] => {
    const estado = parametros.get('estado');
    const periodo = parametros.get('periodo');
    if (periodo !== null && periodo !== '') {
      const rango = rangoDePeriodo(periodo);
      return {
        ...(parametros.get('buscar') !== null ? { buscar: parametros.get('buscar') as string } : {}),
        ...(estado !== null && ESTADOS.includes(estado)
          ? { estado: estado as EstadoDocumento }
          : {}),
        desde: rango.desde,
        hasta: rango.hasta,
        ...(parametros.get('pagina') !== null ? { pagina: Number(parametros.get('pagina')) } : {}),
        ...(parametros.get('porPagina') !== null
          ? { porPagina: Number(parametros.get('porPagina')) }
          : {}),
      };
    }
    return {
      ...(parametros.get('buscar') !== null ? { buscar: parametros.get('buscar') as string } : {}),
      ...(estado !== null && ESTADOS.includes(estado) ? { estado: estado as EstadoDocumento } : {}),
      ...(parametros.get('desde') !== null ? { desde: parametros.get('desde') as string } : {}),
      ...(parametros.get('hasta') !== null ? { hasta: parametros.get('hasta') as string } : {}),
      ...(parametros.get('pagina') !== null ? { pagina: Number(parametros.get('pagina')) } : {}),
      ...(parametros.get('porPagina') !== null
        ? { porPagina: Number(parametros.get('porPagina')) }
        : {}),
    };
  };

  /**
   * Resuelve qué documentos entran en una descarga.
   *
   * Acepta `periodo=2025-03` (año, mes o semana ISO) o el rango libre
   * `desde`/`hasta` que ya usa el listado. El período gana si viene, porque es
   * más específico.
   *
   * El tope existe para que una descarga no se coma la memoria armando el ZIP:
   * todo se arma en RAM antes de enviarlo.
   */
  const seleccionar = (
    parametros: URLSearchParams,
  ): { documentos: RegistroDocumento[]; nombre: string; etiqueta: string } => {
    const TOPE = 5_000;
    const periodo = parametros.get('periodo');

    const filtros = filtrosDesde(parametros);
    const rango = periodo !== null && periodo !== '' ? rangoDePeriodo(periodo) : null;

    const { documentos, total } = almacen.listar({
      ...filtros,
      ...(rango !== null ? { desde: rango.desde, hasta: rango.hasta } : {}),
      porPagina: TOPE,
      pagina: 1,
    });

    if (total > TOPE) {
      throw new Error(
        `El período tiene ${total} facturas y el máximo por descarga es ${TOPE}. ` +
          `Descargalo por partes: mes a mes, o semana a semana.`,
      );
    }

    return {
      documentos,
      nombre: rango !== null ? nombreDePeriodo(periodo as string) : 'seleccion',
      etiqueta: rango !== null ? rango.etiqueta : 'la selección actual',
    };
  };

  const servidor = createServer((peticion, respuesta) => {
    void (async () => {
      const entrante = new URL(peticion.url ?? '/', 'http://127.0.0.1');
      const ruta = entrante.pathname;
      const parametros = entrante.searchParams;

      // Todo lo que toque datos exige el token. Se exceptúan los de acceso, que
      // son justamente por donde se consigue, y los archivos de la página.
      if (ruta.startsWith('/api/') && !ruta.startsWith('/api/acceso/')) {
        const cabecera = peticion.headers['x-token'];
        const recibido = Array.isArray(cabecera) ? cabecera[0] : cabecera;
        if (!tokenValido(recibido ?? parametros.get('t') ?? undefined, token)) {
          responderJson(respuesta, 401, { error: 'Falta el token de sesión o no es válido.' });
          return;
        }
      }

      try {
        // ---- Acceso ----

        if (peticion.method === 'GET' && ruta === '/api/acceso/estado') {
          responderJson(respuesta, 200, acceso.estado());
          return;
        }

        if (
          peticion.method === 'POST' &&
          (ruta === '/api/acceso/entrar' || ruta === '/api/acceso/definir')
        ) {
          const crudo = await leerCuerpo(peticion, respuesta);
          if (crudo === null) return;
          const { contrasena } = JSON.parse(crudo || '{}') as { contrasena?: string };

          if (ruta === '/api/acceso/definir') {
            acceso.definir(contrasena ?? '');
            responderJson(respuesta, 200, { token });
            return;
          }

          if (!acceso.verificar(contrasena ?? '')) {
            const estado = acceso.estado();
            // 401 y no 403: la credencial es lo que falla, no el permiso.
            responderJson(respuesta, 401, {
              error: 'Contraseña incorrecta.',
              intentosRestantes: estado.intentosRestantes,
            });
            return;
          }
          responderJson(respuesta, 200, { token });
          return;
        }

        if (peticion.method === 'POST' && ruta === '/api/acceso/cambiar') {
          // Este sí exige token: cambiarla requiere estar dentro **y** saber la
          // actual. Se comprueba a mano porque el prefijo /api/acceso/ está exento.
          const cabecera = peticion.headers['x-token'];
          const recibido = Array.isArray(cabecera) ? cabecera[0] : cabecera;
          if (!tokenValido(recibido ?? undefined, token)) {
            responderJson(respuesta, 401, { error: 'Falta el token de sesión o no es válido.' });
            return;
          }
          const crudo = await leerCuerpo(peticion, respuesta);
          if (crudo === null) return;
          const { actual, nueva } = JSON.parse(crudo || '{}') as {
            actual?: string;
            nueva?: string;
          };
          acceso.cambiar(actual ?? '', nueva ?? '');
          responderJson(respuesta, 200, { cambiada: true });
          return;
        }

        if (peticion.method === 'GET' && ruta === '/api/salud') {
          responderJson(respuesta, 200, { estado: 'listo', modo, rutaBase });
          return;
        }

        if (peticion.method === 'POST' && ruta === '/api/emitir') {
          const crudo = await leerCuerpo(peticion, respuesta);
          if (crudo === null) return;
          responderJson(respuesta, 200, await emitir(JSON.parse(crudo || '{}')));
          return;
        }

        if (peticion.method === 'GET' && ruta === '/api/ejemplo') {
          responderJson(respuesta, 200, FACTURA_EJEMPLO);
          return;
        }

        if (peticion.method === 'POST' && ruta === '/api/inspeccionar') {
          const crudo = await leerCuerpo(peticion, respuesta);
          if (crudo === null) return;
          const { xml, csc } = JSON.parse(crudo || '{}') as { xml?: string; csc?: string };
          responderJson(respuesta, 200, await inspeccionar(xml ?? '', csc ?? CSC_DEMO));
          return;
        }

        // ---- Historial ----

        if (peticion.method === 'GET' && ruta === '/api/facturas') {
          const pagina = almacen.listar(filtrosDesde(parametros));
          responderJson(respuesta, 200, {
            ...pagina,
            // El XML es grande y el listado no lo muestra; se pide por fila.
            documentos: pagina.documentos.map(({ xml: _xml, ...resto }) => resto),
            estadisticas: almacen.estadisticas(),
          });
          return;
        }

        if (peticion.method === 'GET' && ruta === '/api/facturas.csv') {
          const { documentos, nombre } = seleccionar(parametros);
          respuesta.writeHead(200, {
            'content-type': 'text/csv; charset=utf-8',
            'content-disposition': `attachment; filename="facturas-${nombre}.csv"`,
          });
          respuesta.end(armarCSV(documentos));
          return;
        }

        // Descarga completa de un período: el XML firmado y el KuDE de cada
        // factura, más el índice en CSV, todo en un ZIP.
        if (peticion.method === 'GET' && ruta === '/api/facturas.zip') {
          const { documentos, nombre, etiqueta } = seleccionar(parametros);
          if (documentos.length === 0) {
            responderJson(respuesta, 404, {
              error: `No hay facturas emitidas en ${etiqueta}.`,
            });
            return;
          }

          const archivos: ArchivoZip[] = [
            { nombre: 'indice.csv', contenido: Buffer.from(armarCSV(documentos), 'utf8') },
          ];

          for (const d of documentos) {
            // El nombre lleva el número de documento adelante para que el ZIP
            // quede ordenado como el talonario, no por el CDC.
            const base = `${d.establecimiento}-${d.puntoExpedicion}-${d.numeroDocumento}_${d.cdc}`;
            archivos.push({ nombre: `xml/${base}.xml`, contenido: Buffer.from(d.xml, 'utf8') });

            const pdf = almacen.obtenerKuDE(d.cdc);
            // Un documento guardado antes de que se guardaran los KuDE no tiene
            // PDF. Se omite en vez de fabricar uno distinto del que se emitió.
            if (pdf !== undefined) {
              archivos.push({ nombre: `kude/${base}.pdf`, contenido: Buffer.from(pdf) });
            }
          }

          const zip = crearZip(archivos);
          respuesta.writeHead(200, {
            'content-type': 'application/zip',
            'content-disposition': `attachment; filename="facturas-${nombre}.zip"`,
            'content-length': String(zip.length),
          });
          respuesta.end(zip);
          return;
        }

        const documento = /^\/api\/facturas\/(\d{44})\/(xml|kude)$/.exec(ruta);
        if (peticion.method === 'GET' && documento !== null) {
          const cdc = documento[1] as string;

          if (documento[2] === 'xml') {
            const registro = almacen.obtener(cdc);
            if (registro === undefined) {
              responderJson(respuesta, 404, { error: `No hay ningún documento con CDC ${cdc}.` });
              return;
            }
            respuesta.writeHead(200, {
              'content-type': 'application/xml; charset=utf-8',
              'content-disposition': `attachment; filename="${cdc}.xml"`,
            });
            respuesta.end(registro.xml);
            return;
          }

          const pdf = almacen.obtenerKuDE(cdc);
          if (pdf === undefined) {
            responderJson(respuesta, 404, { error: `No hay KuDE guardado para el CDC ${cdc}.` });
            return;
          }
          respuesta.writeHead(200, {
            'content-type': 'application/pdf',
            'content-disposition': `inline; filename="${cdc}.pdf"`,
          });
          respuesta.end(pdf);
          return;
        }

        if (peticion.method === 'POST' && ruta === '/api/respaldo') {
          const crudo = await leerCuerpo(peticion, respuesta);
          if (crudo === null) return;
          const { destino } = JSON.parse(crudo || '{}') as { destino?: string };
          const marca = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');
          const archivo = destino ?? join(carpetaDatos(), `respaldo-${marca}.db`);
          almacen.respaldar(archivo);
          responderJson(respuesta, 200, { archivo });
          return;
        }

        // ---- Archivos estáticos ----

        const archivo = ruta === '/' ? 'index.html' : ruta.replace(/^\//, '');
        if (!/^[\w.-]+\.(html|css|js)$/.test(archivo)) {
          respuesta.writeHead(404).end('No encontrado');
          return;
        }

        const contenido = await readFile(join(DIRECTORIO_ESTATICO, archivo));
        const extension = archivo.slice(archivo.lastIndexOf('.'));
        respuesta.writeHead(200, { 'content-type': TIPOS_MIME[extension] ?? 'text/plain' });
        respuesta.end(contenido);
      } catch (error) {
        const mensaje = (error as Error).message;
        // Un número repetido es un conflicto de datos, no un error del programa.
        const codigo = /UNIQUE|constraint/i.test(mensaje) ? 409 : 400;
        if (!respuesta.headersSent) responderJson(respuesta, codigo, { error: mensaje });
      }
    })();
  });

  // Un socket que se corta no debe pasar desapercibido: sin esto, el cliente ve
  // un ECONNRESET sin explicación y del lado del servidor no queda rastro.
  servidor.on('clientError', (error, socket) => {
    console.error(`Error de cliente: ${(error as Error).message}`);
    if (!socket.destroyed) socket.destroy();
  });

  /*
   * Node cierra los sockets ociosos a los 5 segundos. Con una interfaz eso es
   * poquísimo: alcanza con que alguien se quede pensando qué escribir.
   *
   * El problema no es el cierre en sí, sino la carrera: el cliente ya eligió un
   * socket de su pool cuando el servidor lo cierra, y la petición muere con
   * ECONNRESET. Los clientes reintentan los GET, que son idempotentes, pero no
   * los POST — así que lo que se pierde es justo una emisión.
   *
   * Cinco minutos hace que la carrera no se dé en la práctica sin dejar sockets
   * colgados para siempre. `headersTimeout` tiene que ser mayor, o Node cierra
   * por ese lado.
   */
  servidor.keepAliveTimeout = KEEP_ALIVE_MS;
  servidor.headersTimeout = KEEP_ALIVE_MS + 10_000;

  await new Promise<void>((r) => servidor.listen(opciones.puerto ?? 0, '127.0.0.1', r));
  const puerto = (servidor.address() as AddressInfo).port;

  return {
    url: `http://127.0.0.1:${puerto}/`,
    puerto,
    token,
    rutaBase,
    cerrar: async () => {
      almacen.cerrar();
      await Promise.all([
        new Promise<void>((r) => void servidor.close(() => r())),
        new Promise<void>((r) => void simulador.close(() => r())),
      ]);
    },
  };
}

/** Punto de entrada cuando lo lanza la app de escritorio o `npm run app`. */
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const app = await arrancar({ puerto: Number(process.env['PORT'] ?? 0) });

  // La app de escritorio espera esta línea exacta para saber a dónde apuntar.
  // El token **no** va acá: se entrega recién cuando alguien acierta la
  // contraseña. Imprimirlo sería una puerta de atrás al control de acceso.
  console.log(`LISTO ${app.puerto}`);
  console.log(`Aplicación en ${app.url}`);
  console.log(`Base de datos: ${app.rutaBase}`);

  const salir = (): void => void app.cerrar().then(() => process.exit(0));
  process.on('SIGINT', salir);
  process.on('SIGTERM', salir);
}
