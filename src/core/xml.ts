/**
 * Generación del XML `rDE` de una factura electrónica, versión 150.
 *
 * El orden de los elementos NO es negociable: los `xs:sequence` del XSD lo
 * fijan, y un orden distinto hace fallar la validación. Cada grupo de abajo
 * sigue el orden de su `complexType` en DE_v150.xsd.
 *
 * Fuentes: DE_v150.xsd, DE_Types_v150.xsd y Manual Técnico v150 §10.4 (grupos
 * de campos) y §F (fórmulas de subtotales y totales).
 */

import { generarCDC, generarCodigoSeguridad } from './cdc.ts';
import type { Factura, ItemFactura } from './tipos.ts';

export const VERSION_FORMATO = '150';
export const NAMESPACE_SIFEN = 'http://ekuatia.set.gov.py/sifen/xsd';

/** Moneda única soportada en esta versión. */
export const MONEDA = { codigo: 'PYG', descripcion: 'Guaraní' } as const;

/** iTiDE = 1. Única descripción habilitada en `tdDesTiDE`. */
const TIPO_FACTURA = { codigo: 1, descripcion: 'Factura electrónica' } as const;

const DESCRIPCION_TIPO_EMISION = { 1: 'Normal', 2: 'Contingencia' } as const;

const DESCRIPCION_CONDICION = { 1: 'Contado', 2: 'Crédito' } as const;

const DESCRIPCION_INDICADOR_PRESENCIA: Record<number, string> = {
  1: 'Operación presencial',
  2: 'Operación electrónica',
  3: 'Operación telemarketing',
  4: 'Venta a domicilio',
  5: 'Operación bancaria',
  6: 'Operación cíclica',
};

/**
 * Umbral en guaraníes por encima del cual no se admite receptor innominado.
 * Nota Técnica 24, vigente desde el 01/01/2025.
 */
export const UMBRAL_INNOMINADO = 7_000_000;

const DESCRIPCION_AFECTACION_IVA = {
  1: 'Gravado IVA',
  2: 'Exonerado (Art. 100 - Ley 6380/2019)',
  3: 'Exento',
  4: 'Gravado parcial (Grav- Exento)',
} as const;

// ---------------------------------------------------------------------------
// Serialización
// ---------------------------------------------------------------------------

function escapar(texto: string): string {
  return texto
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

type Nodo = { tag: string; hijos?: Nodo[]; texto?: string; atributos?: Record<string, string> };

/** Elemento con texto. Devuelve `null` si el valor es undefined, para poder
 * armar listas con elementos opcionales y filtrarlas después. */
function el(tag: string, valor: string | number | undefined): Nodo | null {
  if (valor === undefined) return null;
  return { tag, texto: String(valor) };
}

function grupo(tag: string, hijos: (Nodo | null)[], atributos?: Record<string, string>): Nodo {
  const nodo: Nodo = { tag, hijos: hijos.filter((h): h is Nodo => h !== null) };
  if (atributos) nodo.atributos = atributos;
  return nodo;
}

function serializar(nodo: Nodo, sangria = ''): string {
  const atributos = Object.entries(nodo.atributos ?? {})
    .map(([k, v]) => ` ${k}="${escapar(v)}"`)
    .join('');

  if (nodo.hijos === undefined) {
    return `${sangria}<${nodo.tag}${atributos}>${escapar(nodo.texto ?? '')}</${nodo.tag}>`;
  }
  const interior = nodo.hijos.map((h) => serializar(h, sangria + '  ')).join('\n');
  return `${sangria}<${nodo.tag}${atributos}>\n${interior}\n${sangria}</${nodo.tag}>`;
}

// ---------------------------------------------------------------------------
// Cálculos
// ---------------------------------------------------------------------------

/**
 * Los montos del XML son `xs:decimal`. Se emiten sin notación científica y sin
 * ceros decimales sobrantes, porque el guaraní no usa decimales pero el tipo
 * admite hasta 8.
 */
function monto(valor: number): string {
  const redondeado = redondear8(valor);
  return Number.isInteger(redondeado) ? String(redondeado) : redondeado.toFixed(8).replace(/0+$/, '');
}

/**
 * Redondea a 8 decimales, que es el máximo que admite `tMontoBase`.
 *
 * No es cosmético: dividir por 1,1 en punto flotante da 199999.99999999997 para
 * una base que debe ser 200000, y ese arrastre se propaga a los totales, que el
 * SIFEN compara contra la suma de los ítems.
 */
function redondear8(valor: number): number {
  return Math.round(valor * 1e8) / 1e8;
}

export interface TotalesItem {
  /** dTotBruOpeItem = precio unitario × cantidad (E727). */
  readonly totalBruto: number;
  /** dTotOpeItem (EA008). Sin descuentos ni anticipos, coincide con el bruto. */
  readonly totalOperacion: number;
  /** dBasGravIVA (E735). */
  readonly baseGravada: number;
  /** dLiqIVAItem (E736) = E735 × tasa/100. */
  readonly liquidacionIVA: number;
  /** dBasExe (E737): parte exenta de un ítem gravado parcial. */
  readonly baseExenta: number;
  /** dPropIVA (E733) efectivamente informado. */
  readonly proporcionIVA: number;
}

/**
 * Importes de un ítem, según las fórmulas de la **Nota Técnica 13**
 * (vigente en producción desde el 17/06/2023), que reemplazan a las del
 * Manual Técnico v150:
 *
 *   E735 dBasGravIVA = [100 × EA008 × E733] / [10000 + (E734 × E733)]   si E731 ∈ {1,4}, si no 0
 *   E736 dLiqIVAItem = E735 × (E734/100)                                 si E731 ∈ {1,4}, si no 0
 *   E737 dBasExe     = [100 × EA008 × (100 − E733)] / [10000 + (E734 × E733)]  sólo si E731 = 4, si no 0
 *
 * Para un ítem gravado al 100 % la primera fórmula equivale a dividir por 1,1 o
 * por 1,05, pero **no** son equivalentes en gravado parcial: ahí la proporción
 * entra también en el denominador. Ese es justamente el caso que la NT 13 vino
 * a corregir, y el que tiene su propio código de rechazo (1910/1911/1921).
 */
export function calcularItem(item: ItemFactura): TotalesItem {
  const totalBruto = item.precioUnitario * item.cantidad;
  const totalOperacion = totalBruto; // sin descuentos ni anticipos en esta versión
  const proporcion = item.proporcionIVA ?? (item.afectacionIVA === 1 ? 100 : 0);
  const tasa = item.tasaIVA;

  const gravado = item.afectacionIVA === 1 || item.afectacionIVA === 4;
  const denominador = 10_000 + tasa * proporcion;

  const baseGravada = gravado
    ? redondear8((100 * totalOperacion * proporcion) / denominador)
    : 0;
  const liquidacionIVA = gravado ? redondear8(baseGravada * (tasa / 100)) : 0;
  // El manual v150 dejaba dBasExe sin fórmula; la NT 13 la define y aclara que
  // vale 0 salvo en gravado parcial. Antes acá se calculaba por resta, lo que
  // daba un valor distinto de cero para los ítems exentos.
  const baseExenta =
    item.afectacionIVA === 4
      ? redondear8((100 * totalOperacion * (100 - proporcion)) / denominador)
      : 0;

  return {
    totalBruto: redondear8(totalBruto),
    totalOperacion: redondear8(totalOperacion),
    baseGravada,
    liquidacionIVA,
    baseExenta,
    proporcionIVA: proporcion,
  };
}

export interface TotalesFactura {
  readonly subtotalExento: number;
  readonly subtotalExonerado: number;
  readonly subtotal5: number;
  readonly subtotal10: number;
  readonly totalOperacion: number;
  readonly totalGeneral: number;
  readonly iva5: number;
  readonly iva10: number;
  readonly totalIVA: number;
  readonly baseGravada5: number;
  readonly baseGravada10: number;
  readonly totalBaseGravada: number;
}

/** Subtotales y totales del grupo F, con redondeo y comisión en cero. */
export function calcularTotales(items: readonly ItemFactura[]): TotalesFactura {
  let subtotalExento = 0;
  let subtotalExonerado = 0;
  let subtotal5 = 0;
  let subtotal10 = 0;
  let iva5 = 0;
  let iva10 = 0;
  let baseGravada5 = 0;
  let baseGravada10 = 0;

  // Composición según la Nota Técnica 13 (F002, F004 y F005):
  //  - F002 dSubExe  = Σ EA008 con E731=3, más Σ E737 con E731=4
  //  - F004 dSub5    = Σ EA008 con E734=5 y E731=1, más Σ(E735+E736) con E734=5 y E731=4
  //  - F005 dSub10   = ídem con E734=10
  // Un ítem gravado parcial aporta a dos subtotales a la vez: al exento por su
  // parte no gravada y al de su tasa por la parte gravada más su IVA.
  for (const item of items) {
    const t = calcularItem(item);

    if (item.afectacionIVA === 3) subtotalExento += t.totalOperacion;
    else if (item.afectacionIVA === 2) subtotalExonerado += t.totalOperacion;

    if (item.afectacionIVA === 4) subtotalExento += t.baseExenta;

    const aporteTasa =
      item.afectacionIVA === 1
        ? t.totalOperacion
        : item.afectacionIVA === 4
          ? t.baseGravada + t.liquidacionIVA
          : 0;

    if (item.tasaIVA === 5) {
      subtotal5 += aporteTasa;
      iva5 += t.liquidacionIVA;
      baseGravada5 += t.baseGravada;
    } else if (item.tasaIVA === 10) {
      subtotal10 += aporteTasa;
      iva10 += t.liquidacionIVA;
      baseGravada10 += t.baseGravada;
    }
  }

  const totalOperacion = redondear8(subtotalExento + subtotalExonerado + subtotal5 + subtotal10);

  return {
    subtotalExento: redondear8(subtotalExento),
    subtotalExonerado: redondear8(subtotalExonerado),
    subtotal5: redondear8(subtotal5),
    subtotal10: redondear8(subtotal10),
    totalOperacion,
    // F014 = F008 - F013 (redondeo) + F025 (comisión); ambos en cero acá.
    totalGeneral: totalOperacion,
    iva5: redondear8(iva5),
    iva10: redondear8(iva10),
    // F017 = F015 + F016 - F036 - F037 + F026; los tres últimos en cero acá.
    totalIVA: redondear8(iva5 + iva10),
    baseGravada5: redondear8(baseGravada5),
    baseGravada10: redondear8(baseGravada10),
    totalBaseGravada: redondear8(baseGravada5 + baseGravada10),
  };
}

// ---------------------------------------------------------------------------
// Armado del XML
// ---------------------------------------------------------------------------

export interface FacturaGenerada {
  readonly cdc: string;
  readonly codigoSeguridad: string;
  readonly totales: TotalesFactura;
  /** XML sin firma ni QR. La firma se agrega después, el QR al final. */
  readonly xml: string;
}

function fechaDeIso(fechaHora: string): string {
  const fecha = fechaHora.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(fecha)) {
    throw new Error(`fechaEmision debe ser AAAA-MM-DDThh:mm:ss, recibido "${fechaHora}".`);
  }
  return fecha;
}

function nodoEmisor(factura: Factura): Nodo {
  const e = factura.emisor;
  return grupo('gEmis', [
    el('dRucEm', e.ruc),
    el('dDVEmi', e.dv),
    el('iTipCont', e.tipoContribuyente),
    el('dNomEmi', e.nombre),
    el('dNomFanEmi', e.nombreFantasia),
    el('dDirEmi', e.direccion),
    el('dNumCas', e.numeroCasa),
    el('cDepEmi', e.departamento),
    el('dDesDepEmi', e.departamentoDescripcion),
    el('cDisEmi', e.distrito),
    el('dDesDisEmi', e.distritoDescripcion),
    el('cCiuEmi', e.ciudad),
    el('dDesCiuEmi', e.ciudadDescripcion),
    el('dTelEmi', e.telefono),
    el('dEmailE', e.email),
    ...e.actividades.map((a) =>
      grupo('gActEco', [el('cActEco', a.codigo), el('dDesActEco', a.descripcion)]),
    ),
  ]);
}

function nodoReceptor(factura: Factura): Nodo {
  const r = factura.receptor;
  return grupo('gDatRec', [
    el('iNatRec', r.naturaleza),
    el('iTiOpe', r.tipoOperacion),
    el('cPaisRec', 'PRY'),
    el('dDesPaisRe', 'Paraguay'),
    el('iTiContRec', r.tipoContribuyente),
    el('dRucRec', r.ruc),
    el('dDVRec', r.dv),
    el('iTipIDRec', r.tipoDocumento),
    el('dDTipIDRec', r.tipoDocumentoDescripcion),
    el('dNumIDRec', r.numeroDocumento),
    el('dNomRec', r.nombre),
    el('dDirRec', r.direccion),
    el('dEmailRec', r.email),
  ]);
}

function nodoItem(item: ItemFactura): Nodo {
  const t = calcularItem(item);
  const proporcion = t.proporcionIVA;

  return grupo('gCamItem', [
    el('dCodInt', item.codigoInterno),
    el('dDesProSer', item.descripcion),
    el('cUniMed', item.unidadMedida),
    el('dDesUniMed', item.unidadMedidaDescripcion),
    el('dCantProSer', monto(item.cantidad)),
    grupo('gValorItem', [
      el('dPUniProSer', monto(item.precioUnitario)),
      el('dTotBruOpeItem', monto(t.totalBruto)),
      grupo('gValorRestaItem', [el('dTotOpeItem', monto(t.totalOperacion))]),
    ]),
    grupo('gCamIVA', [
      el('iAfecIVA', item.afectacionIVA),
      el('dDesAfecIVA', DESCRIPCION_AFECTACION_IVA[item.afectacionIVA]),
      el('dPropIVA', proporcion),
      el('dTasaIVA', item.tasaIVA),
      el('dBasGravIVA', monto(t.baseGravada)),
      el('dLiqIVAItem', monto(t.liquidacionIVA)),
      el('dBasExe', monto(t.baseExenta)),
    ]),
  ]);
}

function nodoTotales(totales: TotalesFactura): Nodo {
  // El orden sigue el xs:sequence de tgTotSub. Los campos de descuentos,
  // anticipos, redondeo y comisión van en cero: están fuera del alcance pero
  // el XSD los exige.
  return grupo('gTotSub', [
    totales.subtotalExento > 0 ? el('dSubExe', monto(totales.subtotalExento)) : null,
    totales.subtotalExonerado > 0 ? el('dSubExo', monto(totales.subtotalExonerado)) : null,
    totales.subtotal5 > 0 ? el('dSub5', monto(totales.subtotal5)) : null,
    totales.subtotal10 > 0 ? el('dSub10', monto(totales.subtotal10)) : null,
    el('dTotOpe', monto(totales.totalOperacion)),
    el('dTotDesc', '0'),
    el('dTotDescGlotem', '0'),
    el('dTotAntItem', '0'),
    el('dTotAnt', '0'),
    el('dPorcDescTotal', '0'),
    el('dDescTotal', '0'),
    el('dAnticipo', '0'),
    el('dRedon', '0'),
    el('dTotGralOpe', monto(totales.totalGeneral)),
    totales.iva5 > 0 ? el('dIVA5', monto(totales.iva5)) : null,
    totales.iva10 > 0 ? el('dIVA10', monto(totales.iva10)) : null,
    el('dLiqTotIVA5', '0'),
    el('dLiqTotIVA10', '0'),
    el('dTotIVA', monto(totales.totalIVA)),
    totales.baseGravada5 > 0 ? el('dBaseGrav5', monto(totales.baseGravada5)) : null,
    totales.baseGravada10 > 0 ? el('dBaseGrav10', monto(totales.baseGravada10)) : null,
    el('dTBasGraIVA', monto(totales.totalBaseGravada)),
  ]);
}

/**
 * Comprobaciones de dominio previas al armado.
 *
 * Son las que, de no hacerse, producirían un XML sintácticamente correcto pero
 * inválido para el SIFEN. Falla acá con un mensaje claro en vez de más adelante
 * con un error de esquema o, peor, con un campo vacío que pasa desapercibido.
 */
function validarEntrada(factura: Factura): void {
  if (factura.items.length === 0) {
    throw new Error('La factura debe tener al menos un ítem.');
  }
  if (factura.items.length > 999) {
    throw new Error(`El XSD admite hasta 999 ítems, recibidos ${factura.items.length}.`);
  }
  if (factura.emisor.actividades.length === 0 || factura.emisor.actividades.length > 9) {
    throw new Error('El emisor debe declarar entre 1 y 9 actividades económicas (gActEco).');
  }
  if (DESCRIPCION_INDICADOR_PRESENCIA[factura.indicadorPresencia] === undefined) {
    // tiIndPres admite el 9, pero tdDesIndPres no publica su descripción y
    // dDesIndPres es obligatorio: no hay con qué llenarlo.
    throw new Error(
      `Indicador de presencia ${factura.indicadorPresencia} sin descripción publicada en el XSD.`,
    );
  }
  if (factura.receptor.naturaleza === 1 && factura.receptor.ruc === undefined) {
    throw new Error('Un receptor contribuyente (iNatRec=1) debe informar dRucRec y dDVRec.');
  }
  // NT 2: iTipIDRec y dNumIDRec son obligatorios si D201=2 **y D202≠4**, y no se
  // informan si D201=1 o D202=4 (B2F). El manual v150 no mencionaba el B2F.
  const exigeDocumento = factura.receptor.naturaleza === 2 && factura.receptor.tipoOperacion !== 4;
  if (exigeDocumento && factura.receptor.numeroDocumento === undefined) {
    throw new Error(
      'Un receptor no contribuyente (iNatRec=2) que no sea B2F debe informar iTipIDRec y dNumIDRec.',
    );
  }
  if (!exigeDocumento && factura.receptor.numeroDocumento !== undefined) {
    throw new Error(
      'No se informa dNumIDRec si el receptor es contribuyente (iNatRec=1) o la operación es B2F.',
    );
  }

  const totales = calcularTotales(factura.items);
  // NT 24, vigente desde el 01/01/2025 (reemplaza el umbral de 35.000.000 que
  // fijaba la NT 21): el receptor innominado sólo se admite por debajo de
  // 7.000.000 Gs, salvo muestras médicas. Código de rechazo 1321.
  if (factura.receptor.tipoDocumento === 5 && totales.totalGeneral >= UMBRAL_INNOMINADO) {
    throw new Error(
      `Receptor innominado (iTipIDRec=5) no admitido: el total ${totales.totalGeneral} ` +
        `alcanza el umbral de ${UMBRAL_INNOMINADO} Gs (NT 24, rechazo 1321).`,
    );
  }

  for (const [indice, item] of factura.items.entries()) {
    const posicion = `Ítem ${indice + 1} ("${item.descripcion}")`;
    if (!(item.cantidad > 0)) {
      throw new Error(`${posicion}: la cantidad debe ser mayor a cero.`);
    }
    // NT 23: dCantProSer pasa de 1-15p(0-8) a 1-10p(0-8).
    if (Math.trunc(item.cantidad) >= 1e10) {
      throw new Error(`${posicion}: la cantidad admite hasta 10 dígitos enteros (NT 23).`);
    }
    if (item.afectacionIVA === 4 && item.proporcionIVA === undefined) {
      throw new Error(`${posicion}: el gravado parcial (iAfecIVA=4) exige informar dPropIVA.`);
    }
    if (
      item.proporcionIVA !== undefined &&
      (item.proporcionIVA < 0 || item.proporcionIVA > 100)
    ) {
      throw new Error(`${posicion}: dPropIVA debe estar entre 0 y 100.`);
    }
    if (!(item.precioUnitario >= 0)) {
      throw new Error(`${posicion}: el precio unitario no puede ser negativo.`);
    }
    // E734: "0 (para E731 = 2 o 3); 5 o 10 (para E731 = 1 o 4)".
    const gravado = item.afectacionIVA === 1 || item.afectacionIVA === 4;
    if (gravado && item.tasaIVA === 0) {
      throw new Error(`${posicion}: una afectación gravada exige tasa 5 o 10, no 0.`);
    }
    if (!gravado && item.tasaIVA !== 0) {
      throw new Error(`${posicion}: exonerado o exento exige tasa 0, recibida ${item.tasaIVA}.`);
    }
  }
}

/** Arma el `rDE` completo, sin firma y sin QR. */
export function generarFacturaXML(factura: Factura): FacturaGenerada {
  validarEntrada(factura);

  const codigoSeguridad =
    factura.codigoSeguridad ?? generarCodigoSeguridad(factura.timbrado.numeroDocumento);

  const cdc = generarCDC({
    tipoDocumento: TIPO_FACTURA.codigo,
    rucEmisor: factura.emisor.ruc,
    dvRucEmisor: factura.emisor.dv,
    establecimiento: factura.timbrado.establecimiento,
    puntoExpedicion: factura.timbrado.puntoExpedicion,
    numeroDocumento: factura.timbrado.numeroDocumento,
    tipoContribuyente: factura.emisor.tipoContribuyente,
    fechaEmision: fechaDeIso(factura.fechaEmision),
    tipoEmision: factura.tipoEmision,
    codigoSeguridad,
  });

  const totales = calcularTotales(factura.items);
  const totalPagado = totales.totalGeneral;

  const de = grupo(
    'DE',
    [
      el('dDVId', cdc.slice(-1)),
      el('dFecFirma', factura.fechaFirma ?? factura.fechaEmision),
      el('dSisFact', 1),
      grupo('gOpeDE', [
        el('iTipEmi', factura.tipoEmision),
        el('dDesTipEmi', DESCRIPCION_TIPO_EMISION[factura.tipoEmision]),
        el('dCodSeg', codigoSeguridad),
      ]),
      grupo('gTimb', [
        el('iTiDE', TIPO_FACTURA.codigo),
        el('dDesTiDE', TIPO_FACTURA.descripcion),
        el('dNumTim', factura.timbrado.numero),
        el('dEst', factura.timbrado.establecimiento),
        el('dPunExp', factura.timbrado.puntoExpedicion),
        el('dNumDoc', factura.timbrado.numeroDocumento),
        el('dFeIniT', factura.timbrado.fechaInicioVigencia),
      ]),
      grupo('gDatGralOpe', [
        el('dFeEmiDE', factura.fechaEmision),
        grupo('gOpeCom', [
          el('iTImp', 1),
          el('dDesTImp', 'IVA'),
          el('cMoneOpe', MONEDA.codigo),
          el('dDesMoneOpe', MONEDA.descripcion),
        ]),
        nodoEmisor(factura),
        nodoReceptor(factura),
      ]),
      grupo('gDtipDE', [
        grupo('gCamFE', [
          el('iIndPres', factura.indicadorPresencia),
          el('dDesIndPres', DESCRIPCION_INDICADOR_PRESENCIA[factura.indicadorPresencia]),
        ]),
        grupo('gCamCond', [
          el('iCondOpe', factura.condicionOperacion),
          el('dDCondOpe', DESCRIPCION_CONDICION[factura.condicionOperacion]),
          // Sólo contado, pagado en efectivo: el crédito está fuera de alcance.
          factura.condicionOperacion === 1
            ? grupo('gPaConEIni', [
                el('iTiPago', 1),
                el('dDesTiPag', 'Efectivo'),
                el('dMonTiPag', monto(totalPagado)),
                el('cMoneTiPag', MONEDA.codigo),
                el('dDMoneTiPag', MONEDA.descripcion),
              ])
            : null,
        ]),
        ...factura.items.map(nodoItem),
      ]),
      nodoTotales(totales),
    ],
    { Id: cdc },
  );

  const rde = grupo('rDE', [el('dVerFor', VERSION_FORMATO), de], {
    xmlns: NAMESPACE_SIFEN,
  });

  return {
    cdc,
    codigoSeguridad,
    totales,
    xml: `<?xml version="1.0" encoding="UTF-8"?>\n${serializar(rde)}\n`,
  };
}
