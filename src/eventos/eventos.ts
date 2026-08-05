/**
 * Eventos del emisor: cancelación e inutilización.
 *
 * Manual Técnico v150 §11.1 y `Evento_v150.xsd`. Un evento es un documento
 * aparte del DE, con su propia estructura y su propia firma:
 *
 *   gGroupGesEve
 *   └── rGesEve
 *       ├── rEve Id="<número de evento>"
 *       │   ├── dFecFirma
 *       │   ├── dVerFor (150)
 *       │   └── gGroupTiEvt  ← elección: rGeVeCan | rGeVeInu | …
 *       └── ds:Signature
 *
 * Ojo con el `Id`: en el DE es el CDC, pero en el evento es un **número
 * correlativo** de hasta 10 dígitos (`tdIdEve`). El CDC del documento afectado
 * va dentro de `rGeVeCan/Id`.
 *
 * Plazos del manual (§11.1, tabla de plazos):
 *   - cancelación: hasta 48 horas desde la aprobación del DTE;
 *   - inutilización: dentro de los 15 primeros días del mes siguiente.
 * Los plazos NO se validan acá: dependen de la fecha de aprobación en el SIFEN,
 * que este proyecto no conoce.
 */

import { SignedXml } from 'xml-crypto';
import { DOMParser } from '@xmldom/xmldom';
import * as xpath from 'xpath';

import {
  ALGORITMO_CANONICALIZACION,
  ALGORITMO_DIGEST,
  ALGORITMO_FIRMA,
  TRANSFORM_ENVELOPED,
  TRANSFORM_EXC_C14N,
  type MaterialFirma,
} from '../firma/firmar.ts';
import { verificarVigencia } from '../firma/cert.ts';
import { verificarCDC } from '../core/cdc.ts';
import { NAMESPACE_SIFEN, VERSION_FORMATO } from '../core/xml.ts';

const NS_DSIG = 'http://www.w3.org/2000/09/xmldsig#';

/** Longitud mínima y máxima de `mOtEve` (`tmotEve`). */
export const MOTIVO_MIN = 5;
export const MOTIVO_MAX = 500;

export interface EventoCancelacion {
  readonly tipo: 'cancelacion';
  /** Id del evento: número correlativo de 1 a 9999999999. */
  readonly idEvento: number;
  /** dFecFirma, formato AAAA-MM-DDThh:mm:ss. */
  readonly fechaFirma: string;
  /** CDC del DTE que se cancela. */
  readonly cdc: string;
  /** mOtEve: motivo, entre 5 y 500 caracteres. */
  readonly motivo: string;
}

export interface EventoInutilizacion {
  readonly tipo: 'inutilizacion';
  readonly idEvento: number;
  readonly fechaFirma: string;
  readonly timbrado: string;
  readonly establecimiento: string;
  readonly puntoExpedicion: string;
  /** dNumIn y dNumFin: rango de numeración que se inutiliza. */
  readonly numeroDesde: string;
  readonly numeroHasta: string;
  /** iTiDE del documento cuya numeración se inutiliza. */
  readonly tipoDocumento: number;
  readonly motivo: string;
}

export type Evento = EventoCancelacion | EventoInutilizacion;

function escapar(texto: string): string {
  return texto.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function validarComun(evento: Evento): void {
  if (!Number.isInteger(evento.idEvento) || evento.idEvento < 1 || evento.idEvento > 9_999_999_999) {
    throw new Error(`idEvento debe ser un entero entre 1 y 9999999999, recibido ${evento.idEvento}.`);
  }
  if (evento.motivo.length < MOTIVO_MIN || evento.motivo.length > MOTIVO_MAX) {
    throw new Error(
      `El motivo (mOtEve) debe tener entre ${MOTIVO_MIN} y ${MOTIVO_MAX} caracteres, tiene ${evento.motivo.length}.`,
    );
  }
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}$/.test(evento.fechaFirma)) {
    throw new Error(`fechaFirma debe ser AAAA-MM-DDThh:mm:ss, recibido "${evento.fechaFirma}".`);
  }
}

function cuerpoEvento(evento: Evento): string {
  if (evento.tipo === 'cancelacion') {
    if (!verificarCDC(evento.cdc)) {
      throw new Error(`El CDC a cancelar no es válido: "${evento.cdc}".`);
    }
    return `<rGeVeCan><Id>${evento.cdc}</Id><mOtEve>${escapar(evento.motivo)}</mOtEve></rGeVeCan>`;
  }

  const desde = Number(evento.numeroDesde);
  const hasta = Number(evento.numeroHasta);
  if (!(desde >= 1) || !(hasta >= desde)) {
    throw new Error(
      `Rango de inutilización inválido: ${evento.numeroDesde}–${evento.numeroHasta}.`,
    );
  }
  return (
    '<rGeVeInu>' +
    `<dNumTim>${evento.timbrado}</dNumTim>` +
    `<dEst>${evento.establecimiento}</dEst>` +
    `<dPunExp>${evento.puntoExpedicion}</dPunExp>` +
    `<dNumIn>${evento.numeroDesde}</dNumIn>` +
    `<dNumFin>${evento.numeroHasta}</dNumFin>` +
    `<iTiDE>${evento.tipoDocumento}</iTiDE>` +
    `<mOtEve>${escapar(evento.motivo)}</mOtEve>` +
    '</rGeVeInu>'
  );
}

/** Arma el `gGroupGesEve` sin firmar. */
export function generarEventoXML(evento: Evento): string {
  validarComun(evento);
  return (
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<gGroupGesEve xmlns="${NAMESPACE_SIFEN}">` +
    '<rGesEve>' +
    `<rEve Id="${evento.idEvento}">` +
    `<dFecFirma>${evento.fechaFirma}</dFecFirma>` +
    `<dVerFor>${VERSION_FORMATO}</dVerFor>` +
    `<gGroupTiEvt>${cuerpoEvento(evento)}</gGroupTiEvt>` +
    '</rEve>' +
    '</rGesEve>' +
    '</gGroupGesEve>\n'
  );
}

export interface EventoFirmado {
  readonly xml: string;
  readonly digestValue: string;
  readonly idEvento: number;
}

/**
 * Firma el elemento `rEve`. Mismos algoritmos y mismas restricciones de
 * `KeyInfo` que el DE: el manual no distingue entre uno y otro.
 */
export function firmarEvento(evento: Evento, material: MaterialFirma): EventoFirmado {
  const vigencia = verificarVigencia(material.certificadoPem);
  if (!vigencia.vigente) throw new Error(`No se puede firmar el evento: ${vigencia.motivo}`);

  const sinFirmar = generarEventoXML(evento);

  const firmador = new SignedXml({
    privateKey: material.clavePrivadaPem,
    publicCert: material.certificadoPem,
    signatureAlgorithm: ALGORITMO_FIRMA,
    canonicalizationAlgorithm: ALGORITMO_CANONICALIZACION,
    getKeyInfoContent: ({ publicCert } = {}) => {
      const cuerpo = String(publicCert ?? material.certificadoPem)
        .replace(/-----(BEGIN|END) CERTIFICATE-----/g, '')
        .replace(/\s+/g, '');
      return `<X509Data><X509Certificate>${cuerpo}</X509Certificate></X509Data>`;
    },
  });

  firmador.addReference({
    xpath: "//*[local-name(.)='rEve']",
    transforms: [TRANSFORM_ENVELOPED, TRANSFORM_EXC_C14N],
    digestAlgorithm: ALGORITMO_DIGEST,
    uri: `#${evento.idEvento}`,
  });

  // La firma va como hermana de rEve, dentro de rGesEve.
  firmador.computeSignature(sinFirmar, {
    location: { reference: "//*[local-name(.)='rEve']", action: 'after' },
  });

  const xml = firmador.getSignedXml();
  const documento = new DOMParser().parseFromString(xml, 'text/xml');
  const seleccionar = xpath.useNamespaces({ ds: NS_DSIG });
  const nodos = seleccionar('//ds:Reference/ds:DigestValue/text()', documento);
  const primero = (Array.isArray(nodos) ? nodos[0] : nodos) as { nodeValue?: string } | undefined;

  return { xml, digestValue: primero?.nodeValue ?? '', idEvento: evento.idEvento };
}

/** Envuelve el evento firmado en el `rEnviEventoDe` del WS siRecepEvento. */
export function construirSobreEvento(eventoFirmado: string, idEnvio: string): string {
  const sinDeclaracion = eventoFirmado.replace(/^<\?xml[^>]*\?>\s*/, '');
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope">
  <soap:Header/>
  <soap:Body>
    <rEnviEventoDe xmlns="${NAMESPACE_SIFEN}">
      <dId>${idEnvio}</dId>
      <dEvReg>${sinDeclaracion}</dEvReg>
    </rEnviEventoDe>
  </soap:Body>
</soap:Envelope>`;
}
