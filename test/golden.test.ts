import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { generarFacturaXML } from '../src/core/xml.ts';
import { FACTURA_EJEMPLO } from '../src/ejemplo.ts';

/**
 * Snapshot del XML de referencia.
 *
 * Cualquier cambio en el orden de los campos, en el formato de los importes o en
 * el armado del CDC aparece acá como una diferencia. Es la clase de regresión
 * que rompe la firma en silencio: el documento sigue siendo XML válido pero
 * canonicaliza distinto.
 *
 * Para regenerarlo a propósito: `ACTUALIZAR_GOLDEN=1 npm test`.
 */
const RUTA = join(dirname(fileURLToPath(import.meta.url)), 'golden', 'factura-ejemplo.xml');

// Código de seguridad fijo: `dCodSeg` es aleatorio por diseño y haría que el
// snapshot cambiara en cada corrida.
const FACTURA_FIJA = { ...FACTURA_EJEMPLO, codigoSeguridad: '587326098' } as const;

test('el XML de la factura de ejemplo no cambió', async () => {
  const generado = generarFacturaXML(FACTURA_FIJA).xml;

  if (process.env['ACTUALIZAR_GOLDEN'] === '1') {
    await writeFile(RUTA, generado, 'utf8');
    console.log(`golden actualizado: ${RUTA}`);
    return;
  }

  let esperado: string;
  try {
    esperado = await readFile(RUTA, 'utf8');
  } catch {
    assert.fail(`Falta el archivo de referencia ${RUTA}. Generalo con ACTUALIZAR_GOLDEN=1 npm test.`);
  }

  assert.equal(
    generado,
    esperado,
    'El XML generado difiere del de referencia. Si el cambio es intencional, ' +
      'regeneralo con ACTUALIZAR_GOLDEN=1 npm test y revisá el diff.',
  );
});

test('el CDC de la factura fija es estable', () => {
  // Si esto cambia, cambió la composición del CDC: es un cambio de esquema, no
  // un detalle de implementación.
  assert.equal(generarFacturaXML(FACTURA_FIJA).cdc, '01800000010001001000000122025031415873260988');
});
