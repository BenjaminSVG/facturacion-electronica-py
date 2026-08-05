/**
 * Firma digital XMLDSig del Documento Electrónico.
 *
 * Manual Técnico v150 §7.6 y §7.7:
 * - Formato enveloped, se firma el grupo A001, o sea el elemento `DE`.
 * - `Reference URI` = "#" + CDC (el atributo `Id` del elemento `DE`).
 * - Canonicalización: REC-xml-c14n-20010315.
 * - Firma: rsa-sha256. Digest: sha256.
 * - Transformaciones: enveloped-signature y exc-c14n.
 * - `KeyInfo` sólo con `X509Data/X509Certificate`. El manual prohíbe
 *   X509SubjectName, X509IssuerSerial, X509IssuerName y X509SKI, y pide evitar
 *   KeyValue, RSAKeyValue, Modulus y Exponent.
 */

import { readFile } from 'node:fs/promises';

import { SignedXml } from 'xml-crypto';
import { DOMParser } from '@xmldom/xmldom';
import * as xpath from 'xpath';

import { rutaCertificado, rutaClave, verificarVigencia } from './cert.ts';

export const ALGORITMO_CANONICALIZACION = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
export const ALGORITMO_FIRMA = 'http://www.w3.org/2001/04/xmldsig-more#rsa-sha256';
export const ALGORITMO_DIGEST = 'http://www.w3.org/2001/04/xmlenc#sha256';
export const TRANSFORM_ENVELOPED = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
export const TRANSFORM_EXC_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';

const NS_DSIG = 'http://www.w3.org/2000/09/xmldsig#';

export interface MaterialFirma {
  readonly certificadoPem: string;
  readonly clavePrivadaPem: string;
}

/** Lee el certificado de prueba generado por `npm run cert:demo`. */
export async function leerCertificadoDemo(): Promise<MaterialFirma> {
  try {
    const [certificadoPem, clavePrivadaPem] = await Promise.all([
      readFile(rutaCertificado(), 'utf8'),
      readFile(rutaClave(), 'utf8'),
    ]);
    return { certificadoPem, clavePrivadaPem };
  } catch {
    throw new Error(
      'No se encontró el certificado de prueba. Corré `npm run cert:demo` antes de firmar.',
    );
  }
}

export interface XmlFirmado {
  readonly xml: string;
  /** DigestValue de la Reference. Lo necesita el QR (campo XS17). */
  readonly digestValue: string;
  readonly signatureValue: string;
}

/**
 * Firma el elemento `DE` de un `rDE` y deja el `Signature` como hermano, dentro
 * de `rDE`, que es donde el XSD lo espera.
 */
export function firmarDocumento(xml: string, cdc: string, material: MaterialFirma): XmlFirmado {
  // §7.8 b): comprobar el plazo de validez antes de firmar. Un certificado
  // vencido produce un rechazo 0121/0122 que no vale la pena transmitir.
  const vigencia = verificarVigencia(material.certificadoPem);
  if (!vigencia.vigente) {
    throw new Error(`No se puede firmar: ${vigencia.motivo}`);
  }

  const firmador = new SignedXml({
    privateKey: material.clavePrivadaPem,
    publicCert: material.certificadoPem,
    signatureAlgorithm: ALGORITMO_FIRMA,
    canonicalizationAlgorithm: ALGORITMO_CANONICALIZACION,
    // El manual sólo admite X509Certificate dentro de KeyInfo.
    getKeyInfoContent: ({ publicCert, prefix } = {}) => {
      const p = prefix ? `${prefix}:` : '';
      const cuerpo = String(publicCert ?? material.certificadoPem)
        .replace(/-----(BEGIN|END) CERTIFICATE-----/g, '')
        .replace(/\s+/g, '');
      return `<${p}X509Data><${p}X509Certificate>${cuerpo}</${p}X509Certificate></${p}X509Data>`;
    },
  });

  firmador.addReference({
    xpath: "//*[local-name(.)='DE']",
    transforms: [TRANSFORM_ENVELOPED, TRANSFORM_EXC_C14N],
    digestAlgorithm: ALGORITMO_DIGEST,
    uri: `#${cdc}`,
  });

  firmador.computeSignature(xml, {
    location: { reference: "//*[local-name(.)='DE']", action: 'after' },
  });

  const firmado = firmador.getSignedXml();
  const documento = new DOMParser().parseFromString(firmado, 'text/xml');
  const seleccionar = xpath.useNamespaces({ ds: NS_DSIG });

  const digestValue = textoDe(seleccionar('//ds:Reference/ds:DigestValue/text()', documento));
  const signatureValue = textoDe(seleccionar('//ds:SignatureValue/text()', documento));

  return { xml: firmado, digestValue, signatureValue };
}

function textoDe(nodos: unknown): string {
  const lista = Array.isArray(nodos) ? nodos : [nodos];
  const primero = lista[0] as { nodeValue?: string | null } | undefined;
  const valor = primero?.nodeValue;
  if (valor == null || valor === '') {
    throw new Error('El XML firmado no contiene el valor esperado (DigestValue o SignatureValue).');
  }
  return valor;
}

export interface ResultadoVerificacion {
  readonly valida: boolean;
  readonly motivo?: string;
}

/**
 * Verifica la firma con el certificado incrustado en el propio XML.
 *
 * Cubre integridad y autoría (pasos a y d de §7.8). NO valida cadena de
 * confianza ni LCR: eso lo hace el SIFEN contra los PSC habilitados, y con un
 * certificado autofirmado no tendría sentido.
 *
 * Además de que la firma cierre, se comprueba que lo firmado sea *el* elemento
 * `DE` del documento. Sin esa comprobación, una firma válida sobre un `DE`
 * inyectado en otra parte del árbol daría por bueno un documento con otro
 * contenido — es el ataque clásico de envoltura de firma XML.
 */
export function verificarFirma(xmlFirmado: string): ResultadoVerificacion {
  const documento = new DOMParser().parseFromString(xmlFirmado, 'text/xml');
  const seleccionar = xpath.useNamespaces({ ds: NS_DSIG });

  const nodosFirma = seleccionar('//ds:Signature', documento);
  const firmas = (Array.isArray(nodosFirma) ? nodosFirma : [nodosFirma]).filter(Boolean) as Node[];
  if (firmas.length === 0) {
    return { valida: false, motivo: 'El documento no tiene elemento Signature.' };
  }
  if (firmas.length > 1) {
    return { valida: false, motivo: `El documento tiene ${firmas.length} firmas; se espera una.` };
  }
  const nodoFirma = firmas[0] as Node;

  const certificados = seleccionar('//ds:X509Certificate/text()', documento);
  const certificadoBase64 = (
    Array.isArray(certificados) ? certificados[0] : certificados
  ) as { nodeValue?: string | null } | undefined;
  if (certificadoBase64?.nodeValue == null) {
    return { valida: false, motivo: 'KeyInfo no contiene X509Certificate.' };
  }

  const pem = envolverPem(certificadoBase64.nodeValue.replace(/\s+/g, ''));

  const verificador = new SignedXml({
    publicCert: pem,
    signatureAlgorithm: ALGORITMO_FIRMA,
    canonicalizationAlgorithm: ALGORITMO_CANONICALIZACION,
  });
  verificador.loadSignature(nodoFirma);

  try {
    if (!verificador.checkSignature(xmlFirmado)) {
      return { valida: false, motivo: 'La firma no verifica contra el certificado del documento.' };
    }
  } catch (error) {
    return { valida: false, motivo: (error as Error).message };
  }

  // El DE que cuelga del rDE tiene que ser exactamente el que cubre la firma.
  const nodosDE = seleccionar("/*[local-name(.)='rDE']/*[local-name(.)='DE']", documento);
  const elementoDE = (Array.isArray(nodosDE) ? nodosDE[0] : nodosDE) as Element | undefined;
  if (elementoDE === undefined) {
    return { valida: false, motivo: 'El documento no tiene un elemento DE dentro de rDE.' };
  }

  try {
    verificador.validateElementAgainstReferences(elementoDE, documento as unknown as Document);
  } catch {
    return { valida: false, motivo: 'La firma no cubre el elemento DE de este documento.' };
  }

  return { valida: true };
}

function envolverPem(base64: string): string {
  const lineas = base64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN CERTIFICATE-----\n${lineas.join('\n')}\n-----END CERTIFICATE-----\n`;
}
