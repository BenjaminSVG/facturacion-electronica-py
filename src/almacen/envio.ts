/**
 * Envío con persistencia, reintentos y reenvío idempotente.
 *
 * Distinguir qué se reintenta y qué no es el corazón de un cliente serio:
 *
 *  - `0161` y `0162` (servidor sin respuesta o paralizado) y los errores de red
 *    son transitorios: se reintenta con espera creciente;
 *  - cualquier otro rechazo es **definitivo** hasta que se corrija el documento.
 *    Reintentar un `0100` mil veces no lo va a hacer válido.
 */

import { esReintentable } from '../cliente/codigos.ts';
import { enviarDocumento, type OpcionesEnvio, type RespuestaRecepcion } from '../cliente/receptor.ts';
import { Almacen, type RegistroDocumento } from './almacen.ts';

export interface OpcionesReintento {
  /** Cantidad máxima de intentos, incluido el primero. */
  readonly intentosMaximos?: number;
  /** Espera inicial en milisegundos; se duplica en cada reintento. */
  readonly esperaInicialMs?: number;
  /** Tope de espera entre intentos. */
  readonly esperaMaximaMs?: number;
  /** Inyectable para no dormir de verdad en las pruebas. */
  readonly dormir?: (ms: number) => Promise<void>;
}

const dormirPorDefecto = (ms: number): Promise<void> =>
  new Promise((r) => {
    setTimeout(r, ms);
  });

export interface ResultadoEnvio {
  readonly respuesta: RespuestaRecepcion;
  readonly registro: RegistroDocumento;
  readonly intentos: number;
}

/**
 * Envía un documento ya firmado, lo persiste y reintenta sólo si corresponde.
 *
 * El backoff es exponencial con tope. No hay jitter porque el SIFEN es un único
 * destinatario y este cliente no es una flota: el problema de sincronización que
 * el jitter resuelve no se da acá.
 */
export async function enviarConReintentos(
  almacen: Almacen,
  cdc: string,
  opciones: OpcionesEnvio,
  reintento: OpcionesReintento = {},
): Promise<ResultadoEnvio> {
  const intentosMaximos = reintento.intentosMaximos ?? 3;
  const esperaMaxima = reintento.esperaMaximaMs ?? 30_000;
  const dormir = reintento.dormir ?? dormirPorDefecto;
  let espera = reintento.esperaInicialMs ?? 1_000;

  const registro = almacen.obtener(cdc);
  if (registro === undefined) throw new Error(`No hay ningún documento con CDC ${cdc}.`);
  if (registro.estado !== 'firmado' && registro.estado !== 'rechazado') {
    throw new Error(`El documento ${cdc} está en estado "${registro.estado}"; sólo se envía firmado o rechazado.`);
  }

  let ultimoError: Error | undefined;

  for (let intento = 1; intento <= intentosMaximos; intento++) {
    almacen.transicionar(cdc, 'enviado', { sumarIntento: true });

    let respuesta: RespuestaRecepcion;
    try {
      respuesta = await enviarDocumento(registro.xml, opciones);
    } catch (error) {
      // Fallo de red o timeout: transitorio por definición.
      ultimoError = error as Error;
      almacen.transicionar(cdc, 'rechazado', {
        codigo: 'RED',
        mensaje: (error as Error).message.slice(0, 255),
      });
      if (intento === intentosMaximos) break;
      await dormir(espera);
      espera = Math.min(espera * 2, esperaMaxima);
      continue;
    }

    const aprobado = respuesta.estado.startsWith('Aprobado');
    const actualizado = almacen.transicionar(cdc, aprobado ? 'aprobado' : 'rechazado', {
      codigo: respuesta.codigo,
      mensaje: respuesta.mensaje,
      ...(respuesta.protocoloAutorizacion === '' ? {} : { protocolo: respuesta.protocoloAutorizacion }),
    });

    if (aprobado || !esReintentable(respuesta.codigo)) {
      return { respuesta, registro: actualizado, intentos: intento };
    }

    if (intento === intentosMaximos) {
      return { respuesta, registro: actualizado, intentos: intento };
    }
    await dormir(espera);
    espera = Math.min(espera * 2, esperaMaxima);
  }

  throw new Error(
    `No se pudo enviar el documento ${cdc} tras ${intentosMaximos} intentos: ${ultimoError?.message ?? 'sin respuesta'}`,
  );
}
