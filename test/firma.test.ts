import { test } from 'node:test';
import assert from 'node:assert/strict';

import { generarFacturaXML } from '../src/core/xml.ts';
import forge from 'node-forge';

import { generarCertificadoDemo, leerPkcs12, verificarVigencia } from '../src/firma/cert.ts';
import {
  ALGORITMO_DIGEST,
  ALGORITMO_FIRMA,
  TRANSFORM_ENVELOPED,
  TRANSFORM_EXC_C14N,
  firmarDocumento,
  verificarFirma,
} from '../src/firma/firmar.ts';
import { FACTURA_EJEMPLO } from '../src/ejemplo.ts';

const MATERIAL = generarCertificadoDemo();
const GENERADO = generarFacturaXML(FACTURA_EJEMPLO);
const FIRMADO = firmarDocumento(GENERADO.xml, GENERADO.cdc, MATERIAL);

test('el XML firmado verifica con el certificado de prueba', () => {
  assert.deepEqual(verificarFirma(FIRMADO.xml), { valida: true });
});

test('la Reference apunta al CDC con almohadilla, como pide §7.6', () => {
  assert.ok(FIRMADO.xml.includes(`<Reference URI="#${GENERADO.cdc}">`));
});

test('se usan los algoritmos que exige el manual', () => {
  assert.ok(FIRMADO.xml.includes(`Algorithm="${ALGORITMO_FIRMA}"`));
  assert.ok(FIRMADO.xml.includes(`Algorithm="${ALGORITMO_DIGEST}"`));
  assert.ok(FIRMADO.xml.includes(`Algorithm="${TRANSFORM_ENVELOPED}"`));
  assert.ok(FIRMADO.xml.includes(`Algorithm="${TRANSFORM_EXC_C14N}"`));
});

test('KeyInfo lleva sólo X509Certificate', () => {
  assert.ok(FIRMADO.xml.includes('<X509Certificate>'));
  for (const prohibido of [
    'X509SubjectName',
    'X509IssuerSerial',
    'X509IssuerName',
    'X509SKI',
    'KeyValue',
    'RSAKeyValue',
    'Modulus',
    'Exponent',
  ]) {
    assert.ok(!FIRMADO.xml.includes(`<${prohibido}`), `no debe aparecer ${prohibido}`);
  }
});

test('alterar un importe dentro del DE invalida la firma', () => {
  const alterado = FIRMADO.xml.replace('<dTotGralOpe>7750000<', '<dTotGralOpe>1<');
  assert.notEqual(alterado, FIRMADO.xml);
  assert.equal(verificarFirma(alterado).valida, false);
});

test('alterar el CDC invalida la firma', () => {
  const alterado = FIRMADO.xml.replace(GENERADO.cdc, '0'.repeat(44));
  assert.equal(verificarFirma(alterado).valida, false);
});

test('un documento sin firma no verifica', () => {
  assert.equal(verificarFirma(GENERADO.xml).valida, false);
});

test('la firma de otro certificado no verifica contra este documento', () => {
  const otro = generarCertificadoDemo('99999999-9');
  // Se reemplaza sólo el certificado publicado, dejando la SignatureValue original.
  const certificadoOtro = otro.certificadoPem
    .replace(/-----(BEGIN|END) CERTIFICATE-----/g, '')
    .replace(/\s+/g, '');
  const alterado = FIRMADO.xml.replace(
    /<X509Certificate>[^<]*<\/X509Certificate>/,
    `<X509Certificate>${certificadoOtro}</X509Certificate>`,
  );
  assert.equal(verificarFirma(alterado).valida, false);
});

test('una envoltura de firma no pasa: el DE del rDE debe ser el firmado', () => {
  // Ataque clásico: se esconde el DE original (que es el que la firma cubre)
  // dentro de otro elemento, y en su lugar se cuelga del rDE un DE falsificado
  // con otro Id. La firma sigue cerrando contra el DE escondido, pero el
  // documento que se leería es el falso.
  const inicio = FIRMADO.xml.indexOf('<DE ');
  const fin = FIRMADO.xml.indexOf('</DE>') + '</DE>'.length;
  const original = FIRMADO.xml.slice(inicio, fin);

  const falsificado = original
    .replace(GENERADO.cdc, '9'.repeat(44))
    .replace('<dTotGralOpe>7750000<', '<dTotGralOpe>1<');

  const envuelto =
    FIRMADO.xml.slice(0, inicio) +
    falsificado +
    `<gEscondido>${original}</gEscondido>` +
    FIRMADO.xml.slice(fin);

  assert.equal(verificarFirma(envuelto).valida, false);
});

test('un documento con dos firmas se rechaza', () => {
  const inicio = FIRMADO.xml.indexOf('<Signature');
  const fin = FIRMADO.xml.indexOf('</Signature>') + '</Signature>'.length;
  const firma = FIRMADO.xml.slice(inicio, fin);
  const doble = FIRMADO.xml.slice(0, fin) + firma + FIRMADO.xml.slice(fin);

  const resultado = verificarFirma(doble);
  assert.equal(resultado.valida, false);
  assert.match(resultado.motivo ?? '', /2 firmas/);
});

test('no se firma con un certificado vencido (§7.8 b)', () => {
  // Certificado emitido con validez negativa: nace vencido.
  const vencido = generarCertificadoDemo('80000001-0', -1);
  assert.equal(verificarVigencia(vencido.certificadoPem).vigente, false);
  assert.throws(
    () => firmarDocumento(GENERADO.xml, GENERADO.cdc, vencido),
    /No se puede firmar.*venció/,
  );
});

test('el certificado de prueba está vigente y su ventana es coherente', () => {
  const v = verificarVigencia(MATERIAL.certificadoPem);
  assert.equal(v.vigente, true);
  assert.ok(v.hasta > v.desde);
});

test('un PKCS#12 se lee y sirve para firmar igual que el PEM', () => {
  // Es el formato en que los PSC paraguayos entregan el certificado real.
  const p12 = forge.pkcs12.toPkcs12Asn1(
    forge.pki.privateKeyFromPem(MATERIAL.clavePrivadaPem),
    [forge.pki.certificateFromPem(MATERIAL.certificadoPem)],
    'clave-de-prueba',
    { algorithm: '3des' },
  );
  const der = Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary');

  const material = leerPkcs12(der, 'clave-de-prueba');
  assert.match(material.certificadoPem, /BEGIN CERTIFICATE/);
  assert.match(material.clavePrivadaPem, /BEGIN RSA PRIVATE KEY/);

  const firmado = firmarDocumento(GENERADO.xml, GENERADO.cdc, material);
  assert.equal(verificarFirma(firmado.xml).valida, true);
});

test('una passphrase equivocada no abre el PKCS#12', () => {
  const p12 = forge.pkcs12.toPkcs12Asn1(
    forge.pki.privateKeyFromPem(MATERIAL.clavePrivadaPem),
    [forge.pki.certificateFromPem(MATERIAL.certificadoPem)],
    'clave-correcta',
    { algorithm: '3des' },
  );
  const der = Buffer.from(forge.asn1.toDer(p12).getBytes(), 'binary');
  assert.throws(() => leerPkcs12(der, 'clave-incorrecta'));
});

test('el DigestValue expuesto es el que está dentro del XML', () => {
  assert.ok(FIRMADO.xml.includes(`<DigestValue>${FIRMADO.digestValue}</DigestValue>`));
});
