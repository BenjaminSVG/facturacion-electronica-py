import { test } from 'node:test';
import assert from 'node:assert/strict';

import { REGLAS, REGLAS_NO_VERIFICABLES, evaluarCDC, evaluarReglas } from '../src/reglas/motor.ts';
import { buscarCodigo } from '../src/cliente/codigos.ts';
import { generarFacturaXML } from '../src/core/xml.ts';
import { FACTURA_EJEMPLO } from '../src/ejemplo.ts';

test('la factura de ejemplo no incumple ninguna regla', () => {
  const r = evaluarReglas(FACTURA_EJEMPLO);
  assert.deepEqual(r.incumplimientos, []);
  assert.equal(r.valido, true);
});

test('cada regla cita un código que existe en el catálogo oficial', async () => {
  for (const regla of REGLAS) {
    // `null` significa que el manual enuncia la condición sin publicar código.
    if (regla.codigo === null) continue;
    const fila = await buscarCodigo(regla.codigo);
    assert.ok(fila, `la regla ${regla.id} cita el código ${regla.codigo}, que no está en el catálogo`);
  }
  for (const regla of REGLAS_NO_VERIFICABLES) {
    assert.ok(await buscarCodigo(regla.codigo), `código ${regla.codigo} inexistente`);
  }
});

test('detecta el innominado por encima del umbral (1321)', () => {
  const r = evaluarReglas({
    ...FACTURA_EJEMPLO,
    receptor: {
      naturaleza: 2,
      tipoOperacion: 2,
      tipoDocumento: 5,
      tipoDocumentoDescripcion: 'Innominado',
      numeroDocumento: '0',
      nombre: 'Sin nombre',
    },
  });

  const innominado = r.incumplimientos.find((i) => i.codigo === '1321');
  assert.ok(innominado, 'debía detectar el innominado');
  assert.match(innominado.detalle, /alcanza el umbral/);
  assert.equal(r.valido, false);
});

test('acepta el innominado por debajo del umbral', () => {
  const r = evaluarReglas({
    ...FACTURA_EJEMPLO,
    receptor: {
      naturaleza: 2,
      tipoOperacion: 2,
      tipoDocumento: 5,
      tipoDocumentoDescripcion: 'Innominado',
      numeroDocumento: '0',
      nombre: 'Sin nombre',
    },
    items: [
      {
        codigoInterno: 'A',
        descripcion: 'Compra chica',
        unidadMedida: 77,
        unidadMedidaDescripcion: 'UNI',
        cantidad: 1,
        precioUnitario: 50_000,
        afectacionIVA: 1,
        tasaIVA: 10,
      },
    ],
  });
  assert.equal(r.incumplimientos.find((i) => i.codigo === '1321'), undefined);
});

test('detecta el documento de identidad informado cuando no corresponde (1322)', () => {
  const r = evaluarReglas({
    ...FACTURA_EJEMPLO,
    receptor: { ...FACTURA_EJEMPLO.receptor, tipoDocumento: 1, tipoDocumentoDescripcion: 'Cédula paraguaya' },
  });
  const fallo = r.incumplimientos.find((i) => i.codigo === '1322');
  assert.ok(fallo);
  assert.match(fallo.detalle, /no debe informarse/);
});

test('detecta un timbrado anterior a la vigencia del sistema', () => {
  const r = evaluarReglas({
    ...FACTURA_EJEMPLO,
    timbrado: { ...FACTURA_EJEMPLO.timbrado, fechaInicioVigencia: '2017-01-01' },
  });
  assert.ok(r.incumplimientos.some((i) => i.id === 'C008'));
});

test('detecta una fecha de emisión anterior al lanzamiento del SIFEN (1156)', () => {
  const r = evaluarReglas({ ...FACTURA_EJEMPLO, fechaEmision: '2018-01-01T10:00:00' });
  assert.ok(r.incumplimientos.some((i) => i.codigo === '1156'));
});

test('detecta un código de seguridad inválido', () => {
  assert.ok(
    evaluarReglas({ ...FACTURA_EJEMPLO, codigoSeguridad: '000000000' }).incumplimientos.some(
      (i) => i.id === 'B004',
    ),
  );
  assert.ok(
    evaluarReglas({ ...FACTURA_EJEMPLO, codigoSeguridad: '123' }).incumplimientos.some(
      (i) => i.id === 'B004',
    ),
  );
  // Igual al número de documento: prohibido por §10.3.
  assert.ok(
    evaluarReglas({ ...FACTURA_EJEMPLO, codigoSeguridad: '000000001' }).incumplimientos.some(
      (i) => i.id === 'B004',
    ),
  );
});

test('un gravado parcial bien calculado no dispara las reglas de la NT 13', () => {
  const r = evaluarReglas({
    ...FACTURA_EJEMPLO,
    items: [
      {
        codigoInterno: 'P',
        descripcion: 'Ítem gravado parcial',
        unidadMedida: 77,
        unidadMedidaDescripcion: 'UNI',
        cantidad: 1,
        precioUnitario: 210_000,
        afectacionIVA: 4,
        tasaIVA: 10,
        proporcionIVA: 50,
      },
    ],
  });
  for (const codigo of ['1910', '1911', '1921', '2353']) {
    assert.equal(r.incumplimientos.find((i) => i.codigo === codigo), undefined, `disparó ${codigo}`);
  }
});

test('evaluarCDC detecta un dígito verificador que no cierra', () => {
  const g = generarFacturaXML(FACTURA_EJEMPLO);
  assert.equal(evaluarCDC(g.cdc), null);

  const roto = g.cdc.slice(0, 43) + ((Number(g.cdc.slice(-1)) + 1) % 10);
  const fallo = evaluarCDC(roto);
  assert.ok(fallo);
  assert.equal(fallo.codigo, '1003');
});

test('las reglas no verificables están declaradas, no escondidas', () => {
  assert.ok(REGLAS_NO_VERIFICABLES.length >= 5);
  for (const regla of REGLAS_NO_VERIFICABLES) {
    assert.ok(regla.motivo.length > 20, `${regla.id} sin motivo explicado`);
  }
});
