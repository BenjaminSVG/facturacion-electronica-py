/**
 * KuDE: representación gráfica del Documento Electrónico, en PDF.
 *
 * Manual Técnico v150 §13. La estructura sigue §13.4:
 *   - encabezado (datos del emisor, del timbrado, generales y del receptor),
 *   - ítems de la operación,
 *   - subtotales y totales con liquidación de IVA,
 *   - información de consulta en SIFEN (CDC en once grupos de cuatro),
 *   - código QR.
 *
 * El manual deja libre el formato y el tamaño de papel (§13.5); acá se usa A4.
 * Los campos obligatorios los fija la reglamentación de la Administración
 * Tributaria, no este código: lo que se muestra es el conjunto enumerado en
 * §13.4.1 a §13.4.4.
 */

import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

import type { Factura } from '../core/tipos.ts';
import { calcularItem } from '../core/xml.ts';
import type { TotalesFactura } from '../core/xml.ts';

export interface DatosKuDE {
  readonly factura: Factura;
  readonly cdc: string;
  readonly totales: TotalesFactura;
  readonly urlQR: string;
}

/** El CDC se expone en once grupos de cuatro caracteres (§13.4.4). */
export function agruparCDC(cdc: string): string {
  return (cdc.match(/.{1,4}/g) ?? []).join(' ');
}

/** Formato de guaraníes: sin decimales y con punto como separador de miles. */
function guaranies(valor: number): string {
  return Math.round(valor).toLocaleString('es-PY').replace(/,/g, '.');
}

const MARGEN = 40;
const ANCHO_UTIL = 595.28 - MARGEN * 2; // A4 en puntos

/** Genera el PDF del KuDE y lo devuelve como Buffer. */
export async function generarKuDE(datos: DatosKuDE): Promise<Buffer> {
  const { factura, cdc, totales, urlQR } = datos;

  // El QR se genera como PNG en memoria; el manual sólo exige ISO/IEC 18004 y
  // un tamaño mínimo impreso de 25 mm (§13.8.1), que abajo se respeta.
  const qrPng = await QRCode.toBuffer(urlQR, { errorCorrectionLevel: 'M', margin: 1, width: 400 });

  const doc = new PDFDocument({ size: 'A4', margin: MARGEN });
  const trozos: Buffer[] = [];
  doc.on('data', (t: Buffer) => trozos.push(t));
  const terminado = new Promise<Buffer>((resolver) => {
    doc.on('end', () => resolver(Buffer.concat(trozos)));
  });

  doc.font('Helvetica-Bold').fontSize(14).text('KuDE DE FACTURA ELECTRÓNICA', { align: 'center' });
  doc.moveDown(0.3);
  doc
    .font('Helvetica')
    .fontSize(7)
    .fillColor('#a00')
    .text('DOCUMENTO DE EJEMPLO — SIN VALIDEZ FISCAL — CERTIFICADO DE PRUEBA AUTOFIRMADO', {
      align: 'center',
    });
  doc.fillColor('#000');
  doc.moveDown(0.8);

  encabezado(doc, factura, cdc);
  doc.moveDown(0.6);
  datosReceptor(doc, factura);
  doc.moveDown(0.6);
  tablaItems(doc, factura);
  doc.moveDown(0.6);
  bloqueTotales(doc, totales);
  doc.moveDown(0.8);
  consultaYQR(doc, cdc, qrPng);

  doc.end();
  return terminado;
}

type Doc = PDFKit.PDFDocument;

function linea(doc: Doc): void {
  doc
    .moveTo(MARGEN, doc.y)
    .lineTo(MARGEN + ANCHO_UTIL, doc.y)
    .strokeColor('#ccc')
    .stroke();
  doc.moveDown(0.4);
}

function encabezado(doc: Doc, factura: Factura, cdc: string): void {
  const e = factura.emisor;
  const t = factura.timbrado;
  const y = doc.y;
  const anchoColumna = ANCHO_UTIL / 2 - 10;

  doc.font('Helvetica-Bold').fontSize(10).text(e.nombre, MARGEN, y, { width: anchoColumna });
  doc.font('Helvetica').fontSize(8);
  if (e.nombreFantasia !== undefined) doc.text(e.nombreFantasia, { width: anchoColumna });
  doc.text(e.actividades.map((a) => a.descripcion).join(' / '), { width: anchoColumna });
  doc.text(`${e.direccion} — ${e.ciudadDescripcion}`, { width: anchoColumna });
  doc.text(`Tel.: ${e.telefono}`, { width: anchoColumna });
  doc.text(e.email, { width: anchoColumna });
  const finIzquierda = doc.y;

  const x = MARGEN + ANCHO_UTIL / 2 + 10;
  doc.font('Helvetica').fontSize(8);
  doc.text(`RUC: ${e.ruc}-${e.dv}`, x, y, { width: anchoColumna });
  doc.text(`Timbrado Nº ${t.numero}`, { width: anchoColumna });
  doc.text(`Inicio de vigencia: ${t.fechaInicioVigencia}`, { width: anchoColumna });
  doc
    .font('Helvetica-Bold')
    .text(`Factura Electrónica Nº ${t.establecimiento}-${t.puntoExpedicion}-${t.numeroDocumento}`, {
      width: anchoColumna,
    });

  doc.y = Math.max(finIzquierda, doc.y);
  doc.x = MARGEN;
  doc.moveDown(0.5);
  linea(doc);

  doc.font('Helvetica').fontSize(8);
  doc.text(
    `Fecha y hora de emisión: ${factura.fechaEmision}    ` +
      `Condición de venta: ${factura.condicionOperacion === 1 ? 'Contado' : 'Crédito'}    ` +
      `Moneda: PYG`,
    MARGEN,
    doc.y,
    { width: ANCHO_UTIL },
  );
  doc.font('Helvetica').fontSize(7).fillColor('#555');
  doc.text(`CDC: ${agruparCDC(cdc)}`, { width: ANCHO_UTIL });
  doc.fillColor('#000');
}

function datosReceptor(doc: Doc, factura: Factura): void {
  const r = factura.receptor;
  linea(doc);
  doc.font('Helvetica-Bold').fontSize(8).text('Datos del receptor', MARGEN, doc.y);
  doc.font('Helvetica').fontSize(8);
  const identificacion =
    r.ruc !== undefined ? `RUC: ${r.ruc}-${r.dv ?? ''}` : `Documento Nº: ${r.numeroDocumento ?? '-'}`;
  doc.text(`${identificacion}    Nombre o razón social: ${r.nombre}`, { width: ANCHO_UTIL });
  if (r.direccion !== undefined) doc.text(`Dirección: ${r.direccion}`, { width: ANCHO_UTIL });
  if (r.email !== undefined) doc.text(`Correo electrónico: ${r.email}`, { width: ANCHO_UTIL });
}

/** Anchos de las columnas de la tabla de ítems, en puntos. Suman ANCHO_UTIL. */
const COLUMNAS = [55, 175, 30, 40, 65, 60, 90] as const;

function fila(doc: Doc, celdas: readonly string[], negrita = false): void {
  const y = doc.y;
  doc.font(negrita ? 'Helvetica-Bold' : 'Helvetica').fontSize(7);
  let x = MARGEN;
  celdas.forEach((celda, i) => {
    const ancho = COLUMNAS[i] ?? 60;
    doc.text(celda, x, y, { width: ancho - 4, align: i >= 3 ? 'right' : 'left' });
    x += ancho;
  });
  doc.x = MARGEN;
  doc.y = y + 12;
}

function tablaItems(doc: Doc, factura: Factura): void {
  linea(doc);
  fila(doc, ['Código', 'Descripción', 'U.M.', 'Cant.', 'Precio unit.', 'IVA', 'Valor de venta'], true);
  linea(doc);

  for (const item of factura.items) {
    const t = calcularItem(item);
    fila(doc, [
      item.codigoInterno,
      item.descripcion,
      item.unidadMedidaDescripcion,
      String(item.cantidad),
      guaranies(item.precioUnitario),
      item.afectacionIVA === 1 ? `${item.tasaIVA}%` : 'Exento',
      guaranies(t.totalOperacion),
    ]);
  }
  linea(doc);
}

function bloqueTotales(doc: Doc, totales: TotalesFactura): void {
  const etiquetas: [string, number][] = [
    ['Subtotal exentas', totales.subtotalExento],
    ['Subtotal 5%', totales.subtotal5],
    ['Subtotal 10%', totales.subtotal10],
    ['TOTAL DE LA OPERACIÓN', totales.totalOperacion],
    ['TOTAL A PAGAR', totales.totalGeneral],
    ['Liquidación IVA 5%', totales.iva5],
    ['Liquidación IVA 10%', totales.iva10],
    ['TOTAL IVA', totales.totalIVA],
  ];

  for (const [etiqueta, valor] of etiquetas) {
    const destacado = etiqueta.startsWith('TOTAL');
    const y = doc.y;
    doc.font(destacado ? 'Helvetica-Bold' : 'Helvetica').fontSize(8);
    doc.text(etiqueta, MARGEN + ANCHO_UTIL - 260, y, { width: 160, align: 'right' });
    doc.text(guaranies(valor), MARGEN + ANCHO_UTIL - 95, y, { width: 95, align: 'right' });
    doc.x = MARGEN;
    doc.y = y + 12;
  }
}

function consultaYQR(doc: Doc, cdc: string, qrPng: Buffer): void {
  linea(doc);
  const y = doc.y;

  // 25 mm mínimo de ancho impreso (§13.8.1). 1 mm ≈ 2,8346 puntos PDF.
  const ladoQR = 30 * 2.8346;
  doc.image(qrPng, MARGEN, y, { width: ladoQR });

  const x = MARGEN + ladoQR + 15;
  doc.font('Helvetica-Bold').fontSize(8).text('Consulta en SIFEN', x, y);
  doc.font('Helvetica').fontSize(7);
  doc.text('https://ekuatia.set.gov.py/consultas/', x, doc.y, { width: ANCHO_UTIL - ladoQR - 15 });
  doc.moveDown(0.3);
  doc.text('CDC (once grupos de cuatro):', x, doc.y);
  doc.font('Courier').fontSize(8).text(agruparCDC(cdc), x, doc.y, {
    width: ANCHO_UTIL - ladoQR - 15,
  });
  doc.moveDown(0.5);
  doc
    .font('Helvetica')
    .fontSize(6)
    .fillColor('#666')
    .text(
      'Consulte la validez de este documento escaneando el QR o ingresando el CDC en el portal e-Kuatiá.',
      x,
      doc.y,
      { width: ANCHO_UTIL - ladoQR - 15 },
    );
  doc.fillColor('#000');
}
