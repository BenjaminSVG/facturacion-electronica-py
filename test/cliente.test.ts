import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

import { emitirFactura } from '../src/emitir.ts';
import { generarCertificadoDemo } from '../src/firma/cert.ts';
import { crearServidorSimulado } from '../src/cliente/simulador.ts';
import { construirSobreSoap, enviarDocumento } from '../src/cliente/receptor.ts';
import { CSC_DEMO, FACTURA_EJEMPLO, ID_CSC_DEMO } from '../src/ejemplo.ts';

const MATERIAL = generarCertificadoDemo();
const servidor = crearServidorSimulado();
let url = '';
let documento: Awaited<ReturnType<typeof emitirFactura>>;

before(async () => {
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/`;
  documento = await emitirFactura(FACTURA_EJEMPLO, {
    material: MATERIAL,
    csc: CSC_DEMO,
    idCSC: ID_CSC_DEMO,
  });
});

after(() => {
  servidor.close();
});

test('el sobre SOAP lleva dId y el rDE dentro de xDE', () => {
  const sobre = construirSobreSoap('<?xml version="1.0"?><rDE><x/></rDE>', '123');
  assert.ok(sobre.includes('<dId>123</dId>'));
  assert.ok(sobre.includes('<xDE><rDE><x/></rDE></xDE>'));
  // La declaración XML interna se quita: no puede haber un <?xml?> anidado.
  assert.equal(sobre.split('<?xml').length - 1, 1);
});

test('un documento válido se aprueba con el código 0260', async () => {
  const respuesta = await enviarDocumento(documento.xml, { url, idEnvio: '1' });

  assert.equal(respuesta.estado, 'Aprobado');
  assert.equal(respuesta.codigo, '0260');
  assert.equal(respuesta.mensaje, 'Autorización del DE satisfactoria');
  assert.equal(respuesta.cdc, documento.cdc);
  assert.match(respuesta.protocoloAutorizacion, /^\d{10}$/);
});

test('un documento con la firma alterada se rechaza con el código 0141', async () => {
  const alterado = documento.xml.replace('<dTotGralOpe>7750000<', '<dTotGralOpe>1<');
  assert.notEqual(alterado, documento.xml);

  const respuesta = await enviarDocumento(alterado, { url });
  assert.equal(respuesta.estado, 'Rechazado');
  assert.equal(respuesta.codigo, '0141');
});

test('un documento que no cumple el XSD se rechaza con el código 0100', async () => {
  const roto = documento.xml.replace('<iTiDE>1</iTiDE>', '<iTiDE>3</iTiDE>');
  const respuesta = await enviarDocumento(roto, { url });

  assert.equal(respuesta.estado, 'Rechazado');
  assert.equal(respuesta.codigo, '0100');
});

test('un cuerpo sin rDE se rechaza con el código 0160', async () => {
  const respuesta = await enviarDocumento('<otraCosa/>', { url });
  assert.equal(respuesta.estado, 'Rechazado');
  assert.equal(respuesta.codigo, '0160');
  assert.equal(respuesta.mensaje, 'XML malformado');
});

test('un mensaje de más de 1000 KB no se envía (código 0200)', async () => {
  // El límite es del WS (§12.3.1.1). El cliente lo corta antes de gastar la
  // conexión, con el mismo código que devolvería el SIFEN.
  const gigante = documento.xml.replace(
    '</gCamFuFD>',
    `<dInfAdic>${'x'.repeat(1024 * 1024)}</dInfAdic></gCamFuFD>`,
  );
  await assert.rejects(() => enviarDocumento(gigante, { url }), /1000 KB.*0200/);
});

test('el simulador corta por su cuenta un cuerpo de más de 1000 KB', async () => {
  // Sin pasar por `enviarDocumento`, que ya corta antes: acá se comprueba que
  // el propio receptor aplica el límite, como hace el SIFEN.
  const respuesta = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/soap+xml' },
    body: 'x'.repeat(1024 * 1024 + 1),
  });
  const cuerpo = await respuesta.text();
  assert.match(cuerpo, /<ns2:dCodRes>0200<\/ns2:dCodRes>/);
});

test('el cliente abandona si el receptor no responde', async () => {
  const { createServer } = await import('node:http');
  const mudo = createServer(() => {
    /* nunca responde, a propósito */
  });
  await new Promise<void>((r) => mudo.listen(0, '127.0.0.1', r));
  const puerto = (mudo.address() as AddressInfo).port;

  try {
    const inicio = Date.now();
    await assert.rejects(
      () => enviarDocumento(documento.xml, { url: `http://127.0.0.1:${puerto}/`, timeoutMs: 300 }),
      /no respondió en 300 ms/,
    );
    // El tiempo importa: sin el timeout configurado igual termina fallando,
    // pero recién a los ~5 s, cuando el otro extremo cierra la conexión.
    const transcurrido = Date.now() - inicio;
    assert.ok(transcurrido < 2000, `tardó ${transcurrido} ms; no respetó el timeout`);
  } finally {
    mudo.close();
  }
});

test('el protocolo de autorización es reproducible para el mismo CDC', async () => {
  const a = await enviarDocumento(documento.xml, { url });
  const b = await enviarDocumento(documento.xml, { url });
  assert.equal(a.protocoloAutorizacion, b.protocoloAutorizacion);
});
