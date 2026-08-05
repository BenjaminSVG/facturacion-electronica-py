import { test } from 'node:test';
import assert from 'node:assert/strict';

import QRCode from 'qrcode';

import { agruparCDC, generarKuDE } from '../src/kude/pdf.ts';
import { calcularTotales } from '../src/core/xml.ts';
import { construirUrlQR, URL_QR_TEST } from '../src/kude/qr.ts';
import { CSC_DEMO, FACTURA_EJEMPLO, ID_CSC_DEMO } from '../src/ejemplo.ts';

const CDC = '01444444017001001001452822017012515873260988';

test('el CDC se expone en once grupos de cuatro (§13.4.4)', () => {
  const agrupado = agruparCDC(CDC);
  assert.equal(agrupado, '0144 4444 0170 0100 1001 4528 2201 7012 5158 7326 0988');
  assert.equal(agrupado.split(' ').length, 11);
});

test('el KuDE se genera como PDF', async () => {
  const totales = calcularTotales(FACTURA_EJEMPLO.items);
  const pdf = await generarKuDE({
    factura: FACTURA_EJEMPLO,
    cdc: CDC,
    totales,
    urlQR: construirUrlQR(
      {
        version: '150',
        cdc: CDC,
        fechaEmision: FACTURA_EJEMPLO.fechaEmision,
        identificacionReceptor: FACTURA_EJEMPLO.receptor.ruc ?? '0',
        totalGeneral: totales.totalGeneral,
        totalIVA: totales.totalIVA,
        cantidadItems: FACTURA_EJEMPLO.items.length,
        digestValue: 'yzGYhUx1/XYYzksWB+fPR3Qc50c=',
        idCSC: ID_CSC_DEMO,
      },
      CSC_DEMO,
      URL_QR_TEST,
    ),
  });

  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
  assert.ok(pdf.length > 5_000, `el PDF parece vacío: ${pdf.length} bytes`);
});

test('el QR codifica exactamente la URL de consulta, sin recortes', async () => {
  const url = construirUrlQR(
    {
      version: '150',
      cdc: CDC,
      fechaEmision: '2017-01-25T09:35:17',
      identificacionReceptor: '88899990',
      totalGeneral: 300000,
      totalIVA: 27272,
      cantidadItems: 2,
      digestValue: 'yzGYhUx1/XYYzksWB+fPR3Qc50c=',
      idCSC: '0001',
    },
    CSC_DEMO,
    URL_QR_TEST,
  );

  // `create` devuelve los segmentos que se van a codificar en el símbolo. Si la
  // URL no entrara o se truncara, esto no coincidiría con la URL original.
  // El codificador parte la URL en segmentos de distinto modo: los numéricos
  // llegan como texto y los de bytes como Uint8Array, así que hay que unirlos.
  const simbolo = QRCode.create(url, { errorCorrectionLevel: 'M' });
  const codificado = simbolo.segments
    .map((s) => (typeof s.data === 'string' ? s.data : Buffer.from(s.data).toString('utf8')))
    .join('');
  assert.equal(codificado, url);
  assert.ok(simbolo.modules.size > 0);
});

test('la URL del QR arranca por la base de consulta del ambiente indicado', () => {
  const url = construirUrlQR(
    {
      version: '150',
      cdc: CDC,
      fechaEmision: '2017-01-25T09:35:17',
      identificacionReceptor: '88899990',
      totalGeneral: 1,
      totalIVA: 0,
      cantidadItems: 1,
      digestValue: 'x',
      idCSC: '0001',
    },
    CSC_DEMO,
    URL_QR_TEST,
  );
  assert.ok(url.startsWith(URL_QR_TEST));
  assert.ok(url.includes('&cHashQR='));
});
