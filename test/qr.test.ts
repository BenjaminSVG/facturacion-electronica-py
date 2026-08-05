import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  URL_QR_PRODUCCION,
  calcularHashQR,
  construirDatosQR,
  construirUrlQR,
  insertarCamposFueraFirma,
  type DatosQR,
} from '../src/kude/qr.ts';

/**
 * Caso tomado de la documentación oficial: Manual Técnico SIFEN v150, §13.8.4.
 * Todos los valores (incluido el CSC y el hash esperado) salen de ese ejemplo.
 */
const DATOS_OFICIALES: DatosQR = {
  version: '150',
  cdc: '01444444017001001001452822017012515873260988',
  fechaEmision: '2017-01-25T09:35:17',
  identificacionReceptor: '88899990',
  totalGeneral: 300000,
  totalIVA: 27272,
  cantidadItems: 2,
  digestValue: 'yzGYhUx1/XYYzksWB+fPR3Qc50c=',
  idCSC: '0001',
};

const CSC_OFICIAL = 'ABCD0000000000000000000000000000';

const DATOS_ESPERADOS =
  'nVersion=150&Id=01444444017001001001452822017012515873260988' +
  '&dFeEmiDE=323031372d30312d32355430393a33353a3137' +
  '&dRucRec=88899990&dTotGralOpe=300000&dTotIVA=27272&cItems=2' +
  '&DigestValue=797a4759685578312f5859597a6b7357422b6650523351633530633d' +
  '&IdCSC=0001';

const HASH_ESPERADO = '97ddbb3c1e7d65af03a70ffe21f2b34846ab1c89e0566c35222086766b7374ed';

test('el paso 1 reproduce la concatenación del ejemplo oficial', () => {
  assert.equal(construirDatosQR(DATOS_OFICIALES), DATOS_ESPERADOS);
});

test('el paso 3 reproduce el hash SHA-256 del ejemplo oficial', () => {
  assert.equal(calcularHashQR(DATOS_ESPERADOS, CSC_OFICIAL), HASH_ESPERADO);
});

test('la URL del QR es la del ejemplo oficial', () => {
  assert.equal(
    construirUrlQR(DATOS_OFICIALES, CSC_OFICIAL),
    `${URL_QR_PRODUCCION}${DATOS_ESPERADOS}&cHashQR=${HASH_ESPERADO}`,
  );
});

test('cambiar cualquier dato cambia el hash', () => {
  const alterado = construirUrlQR({ ...DATOS_OFICIALES, totalGeneral: 300001 }, CSC_OFICIAL);
  assert.ok(!alterado.includes(HASH_ESPERADO));
});

test('el CSC nunca aparece en la URL', () => {
  const url = construirUrlQR(DATOS_OFICIALES, CSC_OFICIAL);
  assert.ok(!url.includes(CSC_OFICIAL));
});

test('un CSC distinto produce un hash distinto', () => {
  assert.notEqual(
    calcularHashQR(DATOS_ESPERADOS, 'ZZZZ0000000000000000000000000000'),
    HASH_ESPERADO,
  );
});

test('un receptor no contribuyente usa dNumIDRec en vez de dRucRec', () => {
  // §13.8.2 escribe el parámetro como "dRucRec/dNumIDRec": el nombre cambia
  // según se informe el RUC (D206) o el documento de identidad (D210).
  const datos = construirDatosQR({
    ...DATOS_OFICIALES,
    identificacionReceptor: '1234567',
    campoIdentificacionReceptor: 'dNumIDRec',
  });
  assert.match(datos, /&dNumIDRec=1234567&/);
  assert.ok(!datos.includes('dRucRec'));
});

test('los montos ausentes se informan como 0', () => {
  const datos = construirDatosQR({ ...DATOS_OFICIALES, totalGeneral: 0, totalIVA: 0 });
  assert.match(datos, /&dTotGralOpe=0&dTotIVA=0&/);
});

test('insertarCamposFueraFirma escapa los & y deja gCamFuFD dentro de rDE', () => {
  const xml = '<rDE><dVerFor>150</dVerFor><DE Id="x"/></rDE>';
  const resultado = insertarCamposFueraFirma(xml, 'https://x/?a=1&b=2', 'Nota');

  assert.ok(resultado.endsWith('</gCamFuFD></rDE>'));
  assert.ok(resultado.includes('<dCarQR>https://x/?a=1&amp;b=2</dCarQR>'));
  assert.ok(resultado.includes('<dInfAdic>Nota</dInfAdic>'));
  // El & literal no debe quedar suelto: rompería el XML.
  assert.equal(/&(?!amp;)/.test(resultado), false);
});
