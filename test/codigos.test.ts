import { test } from 'node:test';
import assert from 'node:assert/strict';

import { buscarCodigo, cargarCodigos, esReintentable } from '../src/cliente/codigos.ts';

test('el catálogo trae los códigos que usa el simulador', async () => {
  for (const [codigo, mensajeEsperado] of [
    ['0260', /Autorización del DE satisfactoria/],
    ['0160', /XML malformado/],
    ['0100', /Fallo de schema XML/],
    ['0141', /SignatureValue/],
    ['0200', /superior a 1000 KB|Mensaje de datos de entrada/],
  ] as const) {
    const fila = await buscarCodigo(codigo);
    assert.ok(fila, `falta el código ${codigo}`);
    assert.match(fila.mensaje, mensajeEsperado);
  }
});

test('el catálogo incluye los códigos que introdujeron las notas técnicas', async () => {
  // 1910/1911 base gravada, 1921 base exenta: los agregó la NT 13.
  for (const codigo of ['1910', '1911', '1921']) {
    const fila = await buscarCodigo(codigo);
    assert.ok(fila, `falta el código ${codigo}`);
    assert.match(fila.origen, /NT013/);
  }
  // 1321 innominado: última redacción en la NT 24.
  const innominado = await buscarCodigo('1321');
  assert.match(innominado?.origen ?? '', /NT024/);
});

test('los códigos tienen forma de cuatro dígitos y efecto conocido', async () => {
  const catalogo = await cargarCodigos();
  assert.ok(catalogo.size > 300, `sólo ${catalogo.size} códigos`);
  for (const fila of catalogo.values()) {
    assert.match(fila.codigo, /^\d{4}$/);
    assert.ok(['R', 'A', 'N', ''].includes(fila.efecto), `efecto raro: ${fila.efecto}`);
    assert.ok(fila.origen.length > 0);
  }
});

test('sólo los códigos de servicio caído son reintentables', () => {
  assert.equal(esReintentable('0161'), true);
  assert.equal(esReintentable('0162'), true);
  // Un rechazo por esquema o por firma no se reintenta: hay que corregir el DE.
  assert.equal(esReintentable('0100'), false);
  assert.equal(esReintentable('0141'), false);
  assert.equal(esReintentable('0260'), false);
});

test('un código inventado no está en el catálogo', async () => {
  assert.equal(await buscarCodigo('9999'), undefined);
});
