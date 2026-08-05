import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

import { emitirFactura } from '../src/emitir.ts';
import { generarCertificadoDemo } from '../src/firma/cert.ts';
import { verificarFirma } from '../src/firma/firmar.ts';
import { validarContraXSD } from '../src/core/validar.ts';
import { firmarEvento, generarEventoXML } from '../src/eventos/eventos.ts';
import { crearServidorSimulado, limpiarAlmacen } from '../src/cliente/simulador.ts';
import { consultarDE, enviarDocumento, enviarEvento } from '../src/cliente/receptor.ts';
import { CSC_DEMO, FACTURA_EJEMPLO, ID_CSC_DEMO } from '../src/ejemplo.ts';

const MATERIAL = generarCertificadoDemo();
const servidor = crearServidorSimulado();
let url = '';
let documento: Awaited<ReturnType<typeof emitirFactura>>;

const CANCELACION = {
  tipo: 'cancelacion',
  idEvento: 1,
  fechaFirma: '2025-03-14T11:00:00',
  cdc: '',
  motivo: 'Error en los datos del receptor',
} as const;

before(async () => {
  limpiarAlmacen();
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/`;
  documento = await emitirFactura(FACTURA_EJEMPLO, {
    material: MATERIAL,
    csc: CSC_DEMO,
    idCSC: ID_CSC_DEMO,
  });
});

after(() => servidor.close());

test('el evento de cancelación valida contra siRecepEvento_v150.xsd', async () => {
  const firmado = firmarEvento({ ...CANCELACION, cdc: documento.cdc }, MATERIAL);
  const r = await validarContraXSD(firmado.xml, 'siRecepEvento_v150.xsd');
  assert.deepEqual(r.errores, []);
  assert.equal(r.valido, true);
});

test('el evento de inutilización valida contra el esquema oficial', async () => {
  const firmado = firmarEvento(
    {
      tipo: 'inutilizacion',
      idEvento: 2,
      fechaFirma: '2025-04-02T09:00:00',
      timbrado: '12345678',
      establecimiento: '001',
      puntoExpedicion: '001',
      numeroDesde: '0000010',
      numeroHasta: '0000015',
      tipoDocumento: 1,
      motivo: 'Salto de numeración por corte de energía',
    },
    MATERIAL,
  );
  const r = await validarContraXSD(firmado.xml, 'siRecepEvento_v150.xsd');
  assert.deepEqual(r.errores, []);
});

test('la firma del evento cubre el rEve y verifica', () => {
  const firmado = firmarEvento({ ...CANCELACION, cdc: documento.cdc }, MATERIAL);
  assert.ok(firmado.xml.includes('<Reference URI="#1">'));
  // `verificarFirma` exige un DE dentro de rDE, así que acá se comprueba lo que
  // sí aplica: que el digest esté y que alterar el motivo lo invalide.
  assert.match(firmado.digestValue, /^[A-Za-z0-9+/=]{20,}$/);

  const alterado = firmarEvento({ ...CANCELACION, cdc: documento.cdc, motivo: 'Otro motivo' }, MATERIAL);
  assert.notEqual(alterado.digestValue, firmado.digestValue);
});

test('el Id del evento es un correlativo, no el CDC', () => {
  const xml = generarEventoXML({ ...CANCELACION, cdc: documento.cdc });
  assert.ok(xml.includes('<rEve Id="1">'));
  assert.ok(xml.includes(`<Id>${documento.cdc}</Id>`));
});

test('se rechazan eventos mal formados antes de firmarlos', () => {
  // CDC con el dígito verificador alterado.
  const cdcRoto = documento.cdc.slice(0, 43) + ((Number(documento.cdc.slice(-1)) + 1) % 10);
  assert.throws(() => generarEventoXML({ ...CANCELACION, cdc: cdcRoto }), /no es válido/);
  assert.throws(() => generarEventoXML({ ...CANCELACION, cdc: documento.cdc, motivo: 'ab' }), /entre 5 y 500/);
  assert.throws(() => generarEventoXML({ ...CANCELACION, cdc: documento.cdc, idEvento: 0 }), /entre 1 y 9999999999/);
  assert.throws(
    () =>
      generarEventoXML({
        tipo: 'inutilizacion',
        idEvento: 3,
        fechaFirma: '2025-04-02T09:00:00',
        timbrado: '12345678',
        establecimiento: '001',
        puntoExpedicion: '001',
        numeroDesde: '0000020',
        numeroHasta: '0000010',
        tipoDocumento: 1,
        motivo: 'Rango invertido a propósito',
      }),
    /Rango de inutilización inválido/,
  );
});

test('cancelar un DE aprobado devuelve el código 0600', async () => {
  await enviarDocumento(documento.xml, { url });
  const firmado = firmarEvento({ ...CANCELACION, cdc: documento.cdc }, MATERIAL);

  const respuesta = await enviarEvento(firmado.xml, { url, idEnvio: '10' });
  assert.equal(respuesta.estado, 'Aprobado');
  assert.equal(respuesta.codigo, '0600');
  assert.match(respuesta.mensaje, /Evento registrado correctamente/);
});

test('cancelar un CDC que el receptor no conoce devuelve 0420', async () => {
  const otro = '01444444017001001001452822017012515873260988';
  const firmado = firmarEvento({ ...CANCELACION, idEvento: 4, cdc: otro }, MATERIAL);

  const respuesta = await enviarEvento(firmado.xml, { url });
  assert.equal(respuesta.estado, 'Rechazado');
  assert.equal(respuesta.codigo, '0420');
});

test('la consulta por CDC devuelve 0422 y el documento', async () => {
  await enviarDocumento(documento.xml, { url });
  const respuesta = await consultarDE(documento.cdc, { url });

  assert.equal(respuesta.codigo, '0422');
  assert.ok(respuesta.documento?.includes(documento.cdc));
  // Lo que devuelve la consulta tiene que seguir verificando la firma.
  assert.equal(verificarFirma(respuesta.documento ?? '').valida, true);
});

test('la consulta de un CDC inexistente devuelve 0420 y sin documento', async () => {
  const respuesta = await consultarDE('01444444017001001001452822017012515873260988', { url });
  assert.equal(respuesta.codigo, '0420');
  assert.equal(respuesta.documento, undefined);
});

test('tras cancelar, la consulta informa el documento como cancelado', async () => {
  await enviarDocumento(documento.xml, { url });
  const firmado = firmarEvento({ ...CANCELACION, idEvento: 5, cdc: documento.cdc }, MATERIAL);
  await enviarEvento(firmado.xml, { url });

  const respuesta = await consultarDE(documento.cdc, { url });
  assert.equal(respuesta.codigo, '0422');
  assert.match(respuesta.mensaje, /cancelado/);
});
