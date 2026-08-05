import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';

import { emitirFactura } from '../src/emitir.ts';
import { generarCertificadoDemo } from '../src/firma/cert.ts';
import { generarKuDE } from '../src/kude/pdf.ts';
import { crearServidorSimulado, limpiarAlmacen } from '../src/cliente/simulador.ts';
import { consultarDE, enviarDocumento, enviarEvento } from '../src/cliente/receptor.ts';
import { consultarLote, enviarLote } from '../src/cliente/lote.ts';
import { firmarEvento } from '../src/eventos/eventos.ts';
import { calcularHashQR } from '../src/kude/qr.ts';
import { CSC_DEMO, FACTURA_EJEMPLO, ID_CSC_DEMO } from '../src/ejemplo.ts';
import type { Factura } from '../src/core/tipos.ts';

/**
 * Escenarios de la *Guía de Pruebas para e-Kuatiá* (DNIT, 13/12/2024), §4.
 *
 * La guía pide, como mínimo, por cada tipo de documento electrónico:
 *   §4.2  5 DE aprobados y 5 rechazados por el WS síncrono;
 *         5 aprobados y 5 rechazados por el WS asíncrono (en lote);
 *   §4.3  registro de eventos y su asociación al DTE;
 *   §4.4  consulta del DTE y de sus eventos;
 *   §4.5  generación del KuDE por cada tipo de DTE.
 *
 * **Alcance:** acá sólo se cubre la factura electrónica, que es el único tipo
 * que este proyecto emite. Los escenarios de nota de crédito, nota de débito,
 * autofactura y nota de remisión quedan sin cubrir por eso, no por olvido.
 *
 * **Limitación:** corren contra el receptor simulado, no contra el ambiente de
 * pruebas de la DNIT, que exige certificado de contribuyente. Que estos
 * escenarios pasen no equivale a haber aprobado la habilitación.
 */

const MATERIAL = generarCertificadoDemo();
const servidor = crearServidorSimulado();
let url = '';

/** Cinco facturas con datos correctos, cada una con dos ítems como pide §4.2. */
function facturasCorrectas(): Factura[] {
  return Array.from({ length: 5 }, (_, i) => ({
    ...FACTURA_EJEMPLO,
    timbrado: {
      ...FACTURA_EJEMPLO.timbrado,
      numeroDocumento: String(i + 1).padStart(7, '0'),
    },
  }));
}

/** Cinco maneras distintas de que un DE sea rechazado, como pide §4.2. */
const DEFECTOS: readonly { nombre: string; romper: (xml: string) => string; codigo: string }[] = [
  {
    nombre: 'tipo de documento fuera de dominio',
    romper: (xml) => xml.replace('<iTiDE>1</iTiDE>', '<iTiDE>3</iTiDE>'),
    codigo: '0100',
  },
  {
    nombre: 'importe alterado después de firmar',
    romper: (xml) => xml.replace(/<dTotGralOpe>[^<]*</, '<dTotGralOpe>1<'),
    codigo: '0141',
  },
  {
    // ZZZ no está en Monedas_v150.xsd. Ojo con "XXX": es un código ISO 4217
    // legítimo ("sin moneda") y el esquema lo acepta, así que ese caso no
    // prueba lo que parece.
    nombre: 'moneda inexistente',
    romper: (xml) => xml.replace('<cMoneOpe>PYG</cMoneOpe>', '<cMoneOpe>ZZZ</cMoneOpe>'),
    codigo: '0100',
  },
  {
    // Cambio que el esquema acepta pero la firma no: XXX es ISO 4217 válido.
    // Demuestra que las dos comprobaciones son independientes.
    nombre: 'moneda válida para el esquema pero alterada tras firmar',
    romper: (xml) => xml.replace('<cMoneOpe>PYG</cMoneOpe>', '<cMoneOpe>XXX</cMoneOpe>'),
    codigo: '0141',
  },
  {
    nombre: 'falta un campo obligatorio',
    romper: (xml) => xml.replace(/<dCodSeg>[^<]*<\/dCodSeg>/, ''),
    codigo: '0100',
  },
  {
    nombre: 'firma eliminada',
    romper: (xml) => xml.replace(/<Signature[\s\S]*?<\/Signature>/, ''),
    codigo: '0100',
  },
];

before(async () => {
  limpiarAlmacen();
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/`;
});

after(() => servidor.close());

async function emitir(factura: Factura): Promise<Awaited<ReturnType<typeof emitirFactura>>> {
  return emitirFactura(factura, { material: MATERIAL, csc: CSC_DEMO, idCSC: ID_CSC_DEMO });
}

test('§4.2 — cinco facturas correctas se aprueban por el WS síncrono', async () => {
  const cdcs = new Set<string>();

  for (const factura of facturasCorrectas()) {
    const documento = await emitir(factura);
    assert.deepEqual(documento.validacion.errores, []);

    const respuesta = await enviarDocumento(documento.xml, { url });
    assert.equal(respuesta.estado, 'Aprobado');
    assert.equal(respuesta.codigo, '0260');
    assert.match(respuesta.protocoloAutorizacion, /^\d{10}$/);

    // Cada DE tiene que traer un CDC distinto: la guía exige documentos únicos.
    assert.equal(cdcs.has(documento.cdc), false, `CDC repetido: ${documento.cdc}`);
    cdcs.add(documento.cdc);
  }

  assert.equal(cdcs.size, 5);
});

test('§4.2 — cada factura de prueba lleva al menos dos ítems', () => {
  for (const factura of facturasCorrectas()) {
    assert.ok(factura.items.length >= 2, 'la guía pide un mínimo de dos ítems');
  }
});

test('§4.2 — cinco facturas con errores distintos se rechazan por el WS síncrono', async () => {
  const documento = await emitir(FACTURA_EJEMPLO);

  for (const defecto of DEFECTOS) {
    const roto = defecto.romper(documento.xml);
    assert.notEqual(roto, documento.xml, `el defecto "${defecto.nombre}" no alteró el XML`);

    const respuesta = await enviarDocumento(roto, { url });
    assert.equal(respuesta.estado, 'Rechazado', `"${defecto.nombre}" debía rechazarse`);
    assert.equal(respuesta.codigo, defecto.codigo, `"${defecto.nombre}" con código inesperado`);
  }
});

test('§4.2 — cinco facturas correctas se aprueban en un lote asíncrono', async () => {
  const documentos: string[] = [];
  for (const factura of facturasCorrectas()) {
    documentos.push((await emitir(factura)).xml);
  }

  const envio = await enviarLote(documentos, { url });
  assert.equal(envio.codigo, '0300');

  const consulta = await consultarLote(envio.numeroLote, { url });
  assert.equal(consulta.codigoLote, '0362');
  assert.equal(consulta.documentos.length, 5);
  for (const d of consulta.documentos) {
    assert.equal(d.estado, 'Aprobado');
    assert.equal(d.codigo, '0260');
  }
});

test('§4.2 — un lote con documentos erróneos informa el rechazo de cada uno', async () => {
  const documento = await emitir(FACTURA_EJEMPLO);
  const rotos = DEFECTOS.map((d) => d.romper(documento.xml));

  const envio = await enviarLote(rotos, { url });
  // El lote se recibe igual: el rechazo es de cada DE, no del lote.
  assert.equal(envio.codigo, '0300');

  const consulta = await consultarLote(envio.numeroLote, { url });
  assert.equal(consulta.documentos.length, rotos.length);
  for (const d of consulta.documentos) {
    assert.equal(d.estado, 'Rechazado');
  }
});

test('§4.3 — el evento de cancelación se registra y queda asociado al DTE', async () => {
  const documento = await emitir({
    ...FACTURA_EJEMPLO,
    timbrado: { ...FACTURA_EJEMPLO.timbrado, numeroDocumento: '0000100' },
  });
  await enviarDocumento(documento.xml, { url });

  const evento = firmarEvento(
    {
      tipo: 'cancelacion',
      idEvento: 100,
      fechaFirma: '2025-03-14T12:00:00',
      cdc: documento.cdc,
      motivo: 'Prueba de cancelación según la Guía de Pruebas',
    },
    MATERIAL,
  );

  const respuesta = await enviarEvento(evento.xml, { url });
  assert.equal(respuesta.estado, 'Aprobado');
  assert.equal(respuesta.codigo, '0600');
});

test('§4.3 — el evento de inutilización se registra', async () => {
  const evento = firmarEvento(
    {
      tipo: 'inutilizacion',
      idEvento: 101,
      fechaFirma: '2025-04-01T09:00:00',
      timbrado: '12345678',
      establecimiento: '001',
      puntoExpedicion: '001',
      numeroDesde: '0000900',
      numeroHasta: '0000905',
      tipoDocumento: 1,
      motivo: 'Prueba de inutilización según la Guía de Pruebas',
    },
    MATERIAL,
  );

  const respuesta = await enviarEvento(evento.xml, { url });
  assert.equal(respuesta.codigo, '0600');
});

test('§4.4 — la consulta devuelve el DTE y refleja sus eventos', async () => {
  const documento = await emitir({
    ...FACTURA_EJEMPLO,
    timbrado: { ...FACTURA_EJEMPLO.timbrado, numeroDocumento: '0000200' },
  });
  await enviarDocumento(documento.xml, { url });

  const antes = await consultarDE(documento.cdc, { url });
  assert.equal(antes.codigo, '0422');
  assert.ok(antes.documento?.includes(documento.cdc));

  const evento = firmarEvento(
    {
      tipo: 'cancelacion',
      idEvento: 200,
      fechaFirma: '2025-03-14T12:30:00',
      cdc: documento.cdc,
      motivo: 'Cancelación para comprobar la consulta',
    },
    MATERIAL,
  );
  await enviarEvento(evento.xml, { url });

  const despues = await consultarDE(documento.cdc, { url });
  assert.equal(despues.codigo, '0422');
  assert.match(despues.mensaje, /cancelado/);
});

test('§4.5 — se genera el KuDE y su QR cierra con el CSC', async () => {
  const documento = await emitir({
    ...FACTURA_EJEMPLO,
    timbrado: { ...FACTURA_EJEMPLO.timbrado, numeroDocumento: '0000300' },
  });

  const pdf = await generarKuDE({
    factura: FACTURA_EJEMPLO,
    cdc: documento.cdc,
    totales: documento.totales,
    urlQR: documento.urlQR,
  });
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');

  // Validación del QR, que la guía pide expresamente en §4.
  const consulta = documento.urlQR.slice(documento.urlQR.indexOf('?') + 1);
  const corte = consulta.indexOf('&cHashQR=');
  const datos = consulta.slice(0, corte);
  const informado = consulta.slice(corte + '&cHashQR='.length);
  assert.equal(calcularHashQR(datos, CSC_DEMO), informado);
});

test('los escenarios de otros tipos de documento están declarados como no cubiertos', () => {
  // La guía pide los mismos escenarios para NCE, NDE, AFE y NRE. Este proyecto
  // sólo emite factura electrónica, así que no se cubren. Se deja constancia
  // para que la ausencia no se lea como que la guía está completa.
  const noCubiertos = ['Nota de Crédito', 'Nota de Débito', 'AutoFactura', 'Nota de Remisión'];
  assert.equal(noCubiertos.length, 4);
});
