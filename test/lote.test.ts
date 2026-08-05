import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { execFileSync } from 'node:child_process';
import { unlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { crearZip, crc32, leerZip } from '../src/cliente/zip.ts';
import { consultarLote, empaquetarLote, enviarLote } from '../src/cliente/lote.ts';
import { crearServidorSimulado, limpiarAlmacen } from '../src/cliente/simulador.ts';
import { emitirFactura } from '../src/emitir.ts';
import { generarCertificadoDemo } from '../src/firma/cert.ts';
import { CSC_DEMO, FACTURA_EJEMPLO, ID_CSC_DEMO } from '../src/ejemplo.ts';

const MATERIAL = generarCertificadoDemo();
const servidor = crearServidorSimulado();
let url = '';
let documentos: string[] = [];

before(async () => {
  limpiarAlmacen();
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/`;

  documentos = [];
  for (const numero of ['0000001', '0000002', '0000003']) {
    const d = await emitirFactura(
      { ...FACTURA_EJEMPLO, timbrado: { ...FACTURA_EJEMPLO.timbrado, numeroDocumento: numero } },
      { material: MATERIAL, csc: CSC_DEMO, idCSC: ID_CSC_DEMO },
    );
    documentos.push(d.xml);
  }
});

after(() => servidor.close());

test('el CRC-32 coincide con el de referencia', () => {
  // Vector clásico: CRC-32("123456789") = 0xCBF43926.
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926);
});

test('lo que se escribe en el ZIP se vuelve a leer igual', () => {
  const archivos = [
    { nombre: 'uno.xml', contenido: Buffer.from('<a>ñandutí</a>', 'utf8') },
    { nombre: 'dos.xml', contenido: Buffer.from('x'.repeat(5000), 'utf8') },
  ];
  const leidos = leerZip(crearZip(archivos, new Date(2025, 2, 14, 10, 30, 0)));

  assert.equal(leidos.length, 2);
  assert.equal(leidos[0]?.nombre, 'uno.xml');
  assert.equal(leidos[0]?.contenido.toString('utf8'), '<a>ñandutí</a>');
  assert.equal(leidos[1]?.contenido.length, 5000);
});

test('el ZIP es reproducible con la misma fecha', () => {
  const archivos = [{ nombre: 'a.xml', contenido: Buffer.from('hola') }];
  const fecha = new Date(2025, 0, 1, 12, 0, 0);
  assert.deepEqual(crearZip(archivos, fecha), crearZip(archivos, fecha));
});

test('un ZIP con el contenido alterado falla por CRC', () => {
  const zip = crearZip([{ nombre: 'a.xml', contenido: Buffer.from('contenido original') }]);
  // Se pisa un byte de la zona de datos comprimidos.
  const roto = Buffer.from(zip);
  roto[40] = (roto[40] ?? 0) ^ 0xff;
  assert.throws(() => leerZip(roto));
});

test('el ZIP generado lo abre un lector independiente', () => {
  // El módulo `zipfile` de Python no lo escribimos nosotros: si el contenedor
  // estuviera mal armado, esto fallaría aunque nuestro propio lector lo
  // aceptara. `testzip()` además recorre los CRC de todas las entradas.
  const zip = crearZip([{ nombre: 'prueba.xml', contenido: Buffer.from('<x/>') }]);
  const ruta = join(tmpdir(), `lote-prueba-${process.pid}.zip`);
  const guion = [
    'import sys, zipfile',
    'z = zipfile.ZipFile(sys.argv[1])',
    'assert z.testzip() is None, "CRC incorrecto"',
    'print("|".join(z.namelist()), z.read("prueba.xml").decode(), sep="\\n")',
  ].join('\n');

  writeFileSync(ruta, zip);
  try {
    for (const interprete of ['python3', 'python']) {
      try {
        const salida = execFileSync(interprete, ['-c', guion, ruta], { encoding: 'utf8' });
        assert.match(salida, /prueba\.xml/);
        assert.match(salida, /<x\/>/);
        return;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
    }
    // Sin Python en el entorno la comprobación no aplica; el resto de las
    // pruebas del ZIP siguen cubriendo el formato.
  } finally {
    try {
      unlinkSync(ruta);
    } catch {
      /* ya no está */
    }
  }
});

test('empaquetarLote produce base64 de un ZIP con un archivo por documento', () => {
  const base64 = empaquetarLote(documentos);
  const archivos = leerZip(Buffer.from(base64, 'base64'));

  assert.equal(archivos.length, 3);
  assert.deepEqual(
    archivos.map((a) => a.nombre),
    ['de-0001.xml', 'de-0002.xml', 'de-0003.xml'],
  );
  assert.ok(archivos[0]?.contenido.toString('utf8').includes('<rDE'));
});

test('un lote vacío se rechaza antes de enviarse', () => {
  assert.throws(() => empaquetarLote([]), /no puede ir vacío/);
});

test('el lote se recibe con 0300 y devuelve número de lote', async () => {
  const respuesta = await enviarLote(documentos, { url, idEnvio: '99' });

  assert.equal(respuesta.codigo, '0300');
  assert.match(respuesta.mensaje, /Lote recibido con éxito/);
  assert.match(respuesta.numeroLote, /^\d{15}$/);
  assert.ok(respuesta.tiempoEstimadoSegundos >= 0);
});

test('la consulta del lote devuelve 0362 y el resultado de cada DE', async () => {
  const envio = await enviarLote(documentos, { url });
  const consulta = await consultarLote(envio.numeroLote, { url });

  assert.equal(consulta.codigoLote, '0362');
  assert.equal(consulta.documentos.length, 3);
  for (const documento of consulta.documentos) {
    assert.equal(documento.estado, 'Aprobado');
    assert.equal(documento.codigo, '0260');
    assert.match(documento.cdc, /^\d{44}$/);
  }
});

test('un lote con un documento inválido informa ese rechazo individual', async () => {
  const roto = (documentos[0] ?? '').replace('<iTiDE>1</iTiDE>', '<iTiDE>3</iTiDE>');
  const envio = await enviarLote([documentos[1] ?? '', roto], { url });
  const consulta = await consultarLote(envio.numeroLote, { url });

  const codigos = consulta.documentos.map((d) => d.codigo).sort();
  assert.deepEqual(codigos, ['0100', '0260']);
});

test('consultar un lote inexistente devuelve 0360', async () => {
  const consulta = await consultarLote('000000000000001', { url });
  assert.equal(consulta.codigoLote, '0360');
  assert.equal(consulta.documentos.length, 0);
});
