/**
 * Prueba de humo de extremo a extremo, pensada para CI.
 *
 * Recorre el mismo camino que la demo —certificado, XML, firma, QR, KuDE y
 * envío al receptor simulado— y falla con código distinto de cero si alguno de
 * los pasos no cierra. Es lo que distingue "los tests unitarios pasan" de "el
 * producto funciona".
 */

import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

import { emitirFactura } from '../src/emitir.ts';
import { generarCertificadoDemo } from '../src/firma/cert.ts';
import { generarKuDE } from '../src/kude/pdf.ts';
import { crearServidorSimulado } from '../src/cliente/simulador.ts';
import { enviarDocumento } from '../src/cliente/receptor.ts';
import { CSC_DEMO, FACTURA_EJEMPLO, ID_CSC_DEMO } from '../src/ejemplo.ts';

const paso = (texto: string): void => console.log(`  ✓ ${texto}`);

const servidor = crearServidorSimulado();
await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/`;

try {
  const material = generarCertificadoDemo();
  paso('certificado de prueba generado');

  const documento = await emitirFactura(FACTURA_EJEMPLO, {
    material,
    csc: CSC_DEMO,
    idCSC: ID_CSC_DEMO,
  });

  assert.match(documento.cdc, /^[0-9]{44}$/);
  paso(`CDC ${documento.cdc}`);

  assert.equal(documento.firmaValida, true, documento.firmaMotivo);
  paso('firma verificada');

  assert.deepEqual(documento.validacion.errores, []);
  assert.equal(documento.validacion.valido, true);
  paso('XML válido contra siRecepDE_v150.xsd');

  const pdf = await generarKuDE({
    factura: FACTURA_EJEMPLO,
    cdc: documento.cdc,
    totales: documento.totales,
    urlQR: documento.urlQR,
  });
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  paso(`KuDE generado (${pdf.length} bytes)`);

  const respuesta = await enviarDocumento(documento.xml, { url });
  assert.equal(respuesta.estado, 'Aprobado');
  assert.equal(respuesta.codigo, '0260');
  paso(`receptor: ${respuesta.codigo} ${respuesta.mensaje}`);

  console.log('\nPrueba de humo completa.');
} finally {
  servidor.close();
}
