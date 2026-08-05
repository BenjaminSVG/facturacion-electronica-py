/**
 * Orquestación de los pasos de emisión.
 *
 * El orden no es arbitrario:
 *   1. generar el XML — necesita el CDC, que se calcula de los datos;
 *   2. firmar — la firma cubre el elemento `DE`;
 *   3. armar el QR — necesita el `DigestValue` que produjo la firma;
 *   4. insertar `gCamFuFD` — va fuera de la firma, así que no la invalida;
 *   5. validar contra el XSD — recién acá el documento está completo, porque
 *      `siRecepDE_v150.xsd` exige tanto `Signature` como `gCamFuFD`.
 */

import { generarFacturaXML, VERSION_FORMATO, type TotalesFactura } from './core/xml.ts';
import { validarContraXSD, type ResultadoValidacion } from './core/validar.ts';
import { firmarDocumento, verificarFirma, type MaterialFirma } from './firma/firmar.ts';
import { construirUrlQR, insertarCamposFueraFirma, URL_QR_PRODUCCION } from './kude/qr.ts';
import type { Factura } from './core/tipos.ts';

export interface OpcionesEmision {
  readonly material: MaterialFirma;
  /** Código de Seguridad del Contribuyente, entregado por el SIFEN. */
  readonly csc: string;
  readonly idCSC: string;
  /** Base de la URL de consulta del QR: producción o test. */
  readonly urlQR?: string;
}

export interface DocumentoEmitido {
  readonly cdc: string;
  readonly totales: TotalesFactura;
  /** XML final: firmado y con el QR. Es el que se envía al SIFEN. */
  readonly xml: string;
  readonly digestValue: string;
  readonly urlQR: string;
  readonly firmaValida: boolean;
  readonly firmaMotivo?: string;
  readonly validacion: ResultadoValidacion;
}

export async function emitirFactura(
  factura: Factura,
  opciones: OpcionesEmision,
): Promise<DocumentoEmitido> {
  const generado = generarFacturaXML(factura);

  const firmado = firmarDocumento(generado.xml, generado.cdc, opciones.material);

  const urlQR = construirUrlQR(
    {
      version: VERSION_FORMATO,
      cdc: generado.cdc,
      fechaEmision: factura.fechaEmision,
      // Contribuyente informa RUC (D206); no contribuyente, su documento (D210).
      ...(factura.receptor.ruc !== undefined
        ? { identificacionReceptor: factura.receptor.ruc, campoIdentificacionReceptor: 'dRucRec' as const }
        : {
            identificacionReceptor: factura.receptor.numeroDocumento ?? '0',
            campoIdentificacionReceptor: 'dNumIDRec' as const,
          }),
      totalGeneral: generado.totales.totalGeneral,
      totalIVA: generado.totales.totalIVA,
      cantidadItems: factura.items.length,
      digestValue: firmado.digestValue,
      idCSC: opciones.idCSC,
    },
    opciones.csc,
    opciones.urlQR ?? URL_QR_PRODUCCION,
  );

  const xml = insertarCamposFueraFirma(firmado.xml, urlQR, factura.informacionAdicional);

  const verificacion = verificarFirma(xml);
  const validacion = await validarContraXSD(xml);

  return {
    cdc: generado.cdc,
    totales: generado.totales,
    xml,
    digestValue: firmado.digestValue,
    urlQR,
    firmaValida: verificacion.valida,
    ...(verificacion.motivo === undefined ? {} : { firmaMotivo: verificacion.motivo }),
    validacion,
  };
}
