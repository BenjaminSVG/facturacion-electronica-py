/**
 * Certificado de prueba autofirmado.
 *
 * ⚠️ ESTO NO SIRVE PARA PRODUCCIÓN. En producción va el certificado del
 * contribuyente emitido por un PSC habilitado en Paraguay
 * (https://www.acraiz.gov.py/html/Certif_1PrestaServ.html). El SIFEN valida la
 * cadena de confianza contra esos prestadores y rechazaría un autofirmado.
 *
 * Existe únicamente para que el proyecto sea ejecutable de punta a punta sin
 * credenciales reales: la firma que produce es criptográficamente válida y
 * verificable, sólo que la emite una autoridad que no existe.
 *
 * Parámetros según Manual Técnico v150 §7.7: RSA 2048, X.509 v3, SHA-256.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import forge from 'node-forge';

/**
 * Carpeta del certificado de prueba.
 *
 * `FACTURAPY_CERTS` la sobreescribe. La app instalada la apunta a la carpeta de
 * datos del usuario: el directorio del programa se borra al desinstalar, y en
 * una instalación para todos los usuarios ni siquiera es escribible.
 *
 * Se resuelve **en cada llamada**, no al importar el módulo. Como constante, el
 * valor quedaba fijado en el primer `import`, así que ponerle la variable de
 * entorno después —lo que hace cualquier prueba en su `before()`— no tenía
 * ningún efecto y el código seguía leyendo la carpeta del repositorio sin que se
 * notara.
 */
export function directorioCerts(): string {
  const propia = process.env['FACTURAPY_CERTS'];
  if (propia !== undefined && propia !== '') return propia;
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'certs');
}

export function rutaCertificado(): string {
  return join(directorioCerts(), 'certificado-demo.pem');
}

export function rutaClave(): string {
  return join(directorioCerts(), 'clave-demo.pem');
}

export interface CertificadoDemo {
  readonly certificadoPem: string;
  readonly clavePrivadaPem: string;
}

/**
 * Genera par de claves RSA 2048 y un certificado X.509 v3 autofirmado.
 *
 * El RUC va en el CN porque el manual exige que el certificado corresponda al
 * RUC del emisor; acá es sólo mímica del formato real.
 */
export function generarCertificadoDemo(
  rucEmisor = '80000001-0',
  diasValidez = 365,
): CertificadoDemo {
  const claves = forge.pki.rsa.generateKeyPair({ bits: 2048, e: 0x10001 });
  const cert = forge.pki.createCertificate();

  cert.publicKey = claves.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(
    cert.validity.notBefore.getTime() + diasValidez * 24 * 60 * 60 * 1000,
  );

  // "DEMO" y "NO VALIDO" en el sujeto para que nadie confunda esto con un
  // certificado real si aparece suelto en un log o en un XML de ejemplo.
  const sujeto = [
    { name: 'commonName', value: `EMPRESA DE EJEMPLO S.A. - DEMO - ${rucEmisor}` },
    { name: 'organizationName', value: 'CERTIFICADO DE PRUEBA - NO VALIDO PARA SIFEN' },
    { name: 'countryName', value: 'PY' },
  ];
  cert.setSubject(sujeto);
  cert.setIssuer(sujeto); // autofirmado: emisor = sujeto
  cert.setExtensions([
    { name: 'basicConstraints', cA: false },
    { name: 'keyUsage', digitalSignature: true, nonRepudiation: true },
  ]);

  cert.sign(claves.privateKey, forge.md.sha256.create());

  return {
    certificadoPem: forge.pki.certificateToPem(cert),
    clavePrivadaPem: forge.pki.privateKeyToPem(claves.privateKey),
  };
}

/**
 * Lee un certificado en formato PKCS#12 (`.p12` / `.pfx`), que es como lo
 * entregan los prestadores de servicios de certificación paraguayos.
 *
 * La passphrase se pasa como argumento y **nunca** debe quedar en disco ni en el
 * repositorio: en producción sale de una variable de entorno o de un gestor de
 * secretos.
 */
export function leerPkcs12(contenido: Buffer, passphrase: string): CertificadoDemo {
  const asn1 = forge.asn1.fromDer(forge.util.createBuffer(contenido.toString('binary')));
  const p12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, passphrase);

  const oidCert = forge.pki.oids['certBag'] as string;
  const oidClave = forge.pki.oids['pkcs8ShroudedKeyBag'] as string;

  const bolsaCert = p12.getBags({ bagType: oidCert })[oidCert];
  const bolsaClave = p12.getBags({ bagType: oidClave })[oidClave];

  const cert = bolsaCert?.[0]?.cert;
  const clave = bolsaClave?.[0]?.key;
  if (cert === undefined || clave == null) {
    throw new Error('El archivo PKCS#12 no contiene un certificado y una clave privada.');
  }

  return {
    certificadoPem: forge.pki.certificateToPem(cert),
    clavePrivadaPem: forge.pki.privateKeyToPem(clave),
  };
}

export interface VigenciaCertificado {
  readonly vigente: boolean;
  readonly desde: Date;
  readonly hasta: Date;
  readonly motivo?: string;
}

/**
 * Comprueba el plazo de validez del certificado, que es el paso b) del
 * procedimiento de §7.8 del Manual Técnico.
 *
 * Firmar con un certificado vencido produce un rechazo `0121`/`0122` del SIFEN
 * que se puede evitar antes de gastar la transmisión. No valida la cadena de
 * confianza ni la LCR: eso lo hace el SIFEN contra los PSC habilitados.
 */
export function verificarVigencia(certificadoPem: string, momento = new Date()): VigenciaCertificado {
  const cert = forge.pki.certificateFromPem(certificadoPem);
  const desde = cert.validity.notBefore;
  const hasta = cert.validity.notAfter;

  if (momento < desde) {
    return { vigente: false, desde, hasta, motivo: `El certificado recién es válido desde ${desde.toISOString()}.` };
  }
  if (momento > hasta) {
    return { vigente: false, desde, hasta, motivo: `El certificado venció el ${hasta.toISOString()}.` };
  }
  return { vigente: true, desde, hasta };
}

/** Genera el certificado y lo escribe en `certs/`. Punto de entrada de `npm run cert:demo`. */
export async function escribirCertificadoDemo(): Promise<void> {
  const { certificadoPem, clavePrivadaPem } = generarCertificadoDemo();
  await mkdir(directorioCerts(), { recursive: true });
  await writeFile(rutaCertificado(), certificadoPem, 'utf8');
  await writeFile(rutaClave(), clavePrivadaPem, 'utf8');
  console.log(`Certificado de prueba generado:\n  ${rutaCertificado()}\n  ${rutaClave()}`);
  console.log('Recordatorio: es autofirmado. El SIFEN lo rechazaría. Sólo sirve para la demo.');
}

// Ejecutado directamente (npm run cert:demo), no importado.
if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await escribirCertificadoDemo();
}
