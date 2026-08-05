import { test } from 'node:test';
import assert from 'node:assert/strict';

import { calcularItem, calcularTotales, generarFacturaXML } from '../src/core/xml.ts';
import { validarContraXSD } from '../src/core/validar.ts';
import { emitirFactura } from '../src/emitir.ts';
import { generarCertificadoDemo } from '../src/firma/cert.ts';
import { CSC_DEMO, FACTURA_EJEMPLO, ID_CSC_DEMO } from '../src/ejemplo.ts';
import type { ItemFactura } from '../src/core/tipos.ts';

const MATERIAL = generarCertificadoDemo();

const ITEM_GRAVADO_10: ItemFactura = {
  codigoInterno: 'X',
  descripcion: 'Ítem gravado al 10%',
  unidadMedida: 77,
  unidadMedidaDescripcion: 'UNI',
  cantidad: 2,
  precioUnitario: 110_000,
  afectacionIVA: 1,
  tasaIVA: 10,
};

test('el total bruto por ítem es precio × cantidad (E727)', () => {
  assert.equal(calcularItem(ITEM_GRAVADO_10).totalBruto, 220_000);
});

test('la base gravada al 10% sigue la fórmula de la NT 13 (E735)', () => {
  // [100 × EA008 × E733] / [10000 + (E734 × E733)]
  // = (100 × 220000 × 100) / (10000 + 10×100) = 2.200.000.000 / 11.000
  const t = calcularItem(ITEM_GRAVADO_10);
  assert.equal(t.baseGravada, 200_000);
  assert.equal(t.liquidacionIVA, 20_000);
  // Al 100 % de proporción la fórmula coincide con dividir por 1,1 (salvo el
  // redondeo a 8 decimales que exige tMontoBase).
  assert.ok(Math.abs(t.baseGravada - t.totalOperacion / 1.1) < 1e-6);
  assert.equal(t.baseGravada + t.liquidacionIVA, t.totalOperacion);
});

test('la base gravada al 5% al 100% de proporción equivale a dividir por 1,05', () => {
  const t = calcularItem({ ...ITEM_GRAVADO_10, cantidad: 1, precioUnitario: 105_000, tasaIVA: 5 });
  assert.equal(t.baseGravada, 100_000);
  assert.equal(t.liquidacionIVA, 5_000);
});

test('un ítem exento tiene base gravada, IVA y base exenta en cero (NT 13)', () => {
  // La NT 13 es explícita: dBasExe vale 0 si E731 = 1, 2 o 3. Sólo el gravado
  // parcial informa base exenta. Antes acá se calculaba por resta y devolvía el
  // total del ítem, que es justamente lo que la NT vino a corregir.
  const t = calcularItem({ ...ITEM_GRAVADO_10, afectacionIVA: 3, tasaIVA: 0 });
  assert.equal(t.baseGravada, 0);
  assert.equal(t.liquidacionIVA, 0);
  assert.equal(t.baseExenta, 0);
});

test('el gravado parcial reparte el ítem entre base gravada, IVA y base exenta (NT 13)', () => {
  // Proporción 50 % al 10 %: denominador = 10000 + 10×50 = 10500.
  //   E735 = 100 × 210000 × 50 / 10500 = 100000
  //   E736 = 100000 × 0,10             =  10000
  //   E737 = 100 × 210000 × 50 / 10500 = 100000
  const t = calcularItem({
    ...ITEM_GRAVADO_10,
    cantidad: 1,
    precioUnitario: 210_000,
    afectacionIVA: 4,
    tasaIVA: 10,
    proporcionIVA: 50,
  });

  assert.equal(t.baseGravada, 100_000);
  assert.equal(t.liquidacionIVA, 10_000);
  assert.equal(t.baseExenta, 100_000);
  // Las tres partes reconstruyen el total: es la comprobación que hace el SIFEN.
  assert.equal(t.baseGravada + t.liquidacionIVA + t.baseExenta, t.totalOperacion);
});

test('la fórmula vieja y la de la NT 13 difieren en gravado parcial', () => {
  // Con la fórmula anterior —[EA008 × E733/100] / (1 + E734/100)— daba 95454,54…
  // La NT 13 mete la proporción también en el denominador.
  const t = calcularItem({
    ...ITEM_GRAVADO_10,
    cantidad: 1,
    precioUnitario: 210_000,
    afectacionIVA: 4,
    tasaIVA: 10,
    proporcionIVA: 50,
  });
  const formulaVieja = (210_000 * 0.5) / 1.1;
  assert.notEqual(t.baseGravada, formulaVieja);
  assert.equal(t.baseGravada, 100_000);
});

test('los subtotales se separan por tasa y afectación', () => {
  const totales = calcularTotales([
    ITEM_GRAVADO_10,
    { ...ITEM_GRAVADO_10, cantidad: 1, precioUnitario: 105_000, tasaIVA: 5 },
    { ...ITEM_GRAVADO_10, cantidad: 1, precioUnitario: 50_000, afectacionIVA: 3, tasaIVA: 0 },
  ]);

  assert.equal(totales.subtotal10, 220_000);
  assert.equal(totales.subtotal5, 105_000);
  assert.equal(totales.subtotalExento, 50_000);
  assert.equal(totales.totalOperacion, 375_000);
  assert.equal(totales.totalIVA, 25_000);
  assert.equal(totales.totalBaseGravada, 300_000);
});

test('un ítem gravado parcial aporta a dos subtotales a la vez (NT 13)', () => {
  // F002 suma la base exenta del gravado parcial; F005 suma (E735 + E736).
  const totales = calcularTotales([
    {
      ...ITEM_GRAVADO_10,
      cantidad: 1,
      precioUnitario: 210_000,
      afectacionIVA: 4,
      tasaIVA: 10,
      proporcionIVA: 50,
    },
  ]);

  assert.equal(totales.subtotalExento, 100_000);
  assert.equal(totales.subtotal10, 110_000);
  assert.equal(totales.subtotalExento + totales.subtotal10, 210_000);
  assert.equal(totales.totalIVA, 10_000);
  assert.equal(totales.totalBaseGravada, 100_000);
});

test('el CDC del XML coincide con el atributo Id del elemento DE', () => {
  const g = generarFacturaXML(FACTURA_EJEMPLO);
  assert.ok(g.xml.includes(`<DE Id="${g.cdc}">`));
  assert.ok(g.xml.includes(`<dDVId>${g.cdc.slice(-1)}</dDVId>`));
});

test('una factura sin ítems se rechaza', () => {
  assert.throws(() => generarFacturaXML({ ...FACTURA_EJEMPLO, items: [] }), /al menos un ítem/);
});

test('se rechaza una afectación gravada con tasa 0 (E734)', () => {
  assert.throws(
    () =>
      generarFacturaXML({
        ...FACTURA_EJEMPLO,
        items: [{ ...ITEM_GRAVADO_10, afectacionIVA: 1, tasaIVA: 0 }],
      }),
    /exige tasa 5 o 10/,
  );
});

test('se rechaza un ítem exento con tasa distinta de 0', () => {
  assert.throws(
    () =>
      generarFacturaXML({
        ...FACTURA_EJEMPLO,
        items: [{ ...ITEM_GRAVADO_10, afectacionIVA: 3, tasaIVA: 10 }],
      }),
    /exige tasa 0/,
  );
});

test('se rechazan cantidades y precios inválidos', () => {
  assert.throws(
    () => generarFacturaXML({ ...FACTURA_EJEMPLO, items: [{ ...ITEM_GRAVADO_10, cantidad: 0 }] }),
    /cantidad debe ser mayor a cero/,
  );
  assert.throws(
    () =>
      generarFacturaXML({ ...FACTURA_EJEMPLO, items: [{ ...ITEM_GRAVADO_10, precioUnitario: -1 }] }),
    /no puede ser negativo/,
  );
});

test('se rechaza un receptor contribuyente sin RUC', () => {
  const { ruc: _ruc, ...sinRuc } = FACTURA_EJEMPLO.receptor;
  assert.throws(
    () => generarFacturaXML({ ...FACTURA_EJEMPLO, receptor: { ...sinRuc, naturaleza: 1 } }),
    /debe informar dRucRec/,
  );
});

test('se rechaza un indicador de presencia sin descripción publicada', () => {
  // tiIndPres admite el 9, pero tdDesIndPres no publica su descripción y
  // dDesIndPres es obligatorio.
  assert.throws(
    () => generarFacturaXML({ ...FACTURA_EJEMPLO, indicadorPresencia: 9 }),
    /sin descripción publicada/,
  );
});

test('el XML sin firmar NO valida: el XSD exige Signature y gCamFuFD', async () => {
  // No es un defecto del generador. Lo dice siRecepDE_v150.xsd: ambos elementos
  // son obligatorios dentro de rDE, así que sólo el documento final valida.
  const g = generarFacturaXML(FACTURA_EJEMPLO);
  const r = await validarContraXSD(g.xml);
  assert.equal(r.valido, false);
  assert.ok(r.errores.some((e) => e.mensaje.includes('Signature')));
});

test('el documento completo valida contra el XSD oficial', async () => {
  const d = await emitirFactura(FACTURA_EJEMPLO, {
    material: MATERIAL,
    csc: CSC_DEMO,
    idCSC: ID_CSC_DEMO,
  });
  assert.deepEqual(d.validacion.errores, []);
  assert.equal(d.validacion.valido, true);
});

test('el modo contingencia cambia el CDC y sigue validando', async () => {
  // iTipEmi es uno de los tramos del CDC, así que emitir en contingencia produce
  // un identificador distinto para los mismos datos.
  const normal = generarFacturaXML({ ...FACTURA_EJEMPLO, codigoSeguridad: '123456789' });
  const contingencia = generarFacturaXML({
    ...FACTURA_EJEMPLO,
    codigoSeguridad: '123456789',
    tipoEmision: 2,
  });

  assert.notEqual(contingencia.cdc, normal.cdc);
  assert.equal(contingencia.cdc.charAt(33), '2');
  assert.ok(contingencia.xml.includes('<dDesTipEmi>Contingencia</dDesTipEmi>'));

  const d = await emitirFactura(
    { ...FACTURA_EJEMPLO, tipoEmision: 2 },
    { material: MATERIAL, csc: CSC_DEMO, idCSC: ID_CSC_DEMO },
  );
  assert.deepEqual(d.validacion.errores, []);
});

test('el XSD rechaza un valor fuera de dominio', async () => {
  const d = await emitirFactura(FACTURA_EJEMPLO, {
    material: MATERIAL,
    csc: CSC_DEMO,
    idCSC: ID_CSC_DEMO,
  });
  // iTiDE sólo admite 1|4|5|6|7|9|10 según tiTiDE.
  const roto = d.xml.replace('<iTiDE>1</iTiDE>', '<iTiDE>3</iTiDE>');
  const r = await validarContraXSD(roto);
  assert.equal(r.valido, false);
});
