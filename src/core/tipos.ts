/**
 * Tipos de entrada para armar una factura electrónica.
 *
 * Sólo se modela lo que el alcance de la primera versión necesita: factura
 * electrónica (`iTiDE = 1`), en guaraníes. Los nombres de los campos siguen los
 * del XSD cuando hay correspondencia directa, para que sea fácil rastrearlos.
 *
 * Fuente de cada restricción: DE_v150.xsd y DE_Types_v150.xsd.
 */

/** 1 = persona física, 2 = persona jurídica (`tiTipCont`). */
export type TipoContribuyente = 1 | 2;

/** 1 = normal, 2 = contingencia (`tiTipEmi`). Sólo se implementa 1. */
export type TipoEmision = 1 | 2;

/** 1 = B2B, 2 = B2C, 3 = B2G, 4 = B2F (`tiTiOpe`). */
export type TipoOperacion = 1 | 2 | 3 | 4;

/** 1 = contribuyente, 2 = no contribuyente (`tiNatRec`). */
export type NaturalezaReceptor = 1 | 2;

/** 1 = contado, 2 = crédito (`tiCondOpe`). Sólo se implementa contado. */
export type CondicionOperacion = 1 | 2;

/** 1 = gravado, 2 = exonerado, 3 = exento, 4 = gravado parcial (`tiAfecIVA`). */
export type AfectacionIVA = 1 | 2 | 3 | 4;

/** Tasas del IVA admitidas por el manual: 0 para exonerado/exento. */
export type TasaIVA = 0 | 5 | 10;

/** Indicador de presencia (`tiIndPres`). 1 = operación presencial. */
export type IndicadorPresencia = 1 | 2 | 3 | 4 | 5 | 6 | 9;

export interface ActividadEconomica {
  /** cActEco: hasta 8 caracteres alfanuméricos. */
  readonly codigo: string;
  readonly descripcion: string;
}

export interface Emisor {
  /** dRucEm: RUC sin el dígito verificador. */
  readonly ruc: string;
  /** dDVEmi. */
  readonly dv: number;
  /** iTipCont. */
  readonly tipoContribuyente: TipoContribuyente;
  /** dNomEmi: razón social. */
  readonly nombre: string;
  /** dNomFanEmi: nombre de fantasía. */
  readonly nombreFantasia?: string;
  /** dDirEmi. */
  readonly direccion: string;
  /** dNumCas. */
  readonly numeroCasa: string;
  /** cDepEmi y dDesDepEmi: código y nombre según Departamentos_v141.xsd. */
  readonly departamento: number;
  readonly departamentoDescripcion: string;
  /** cCiuEmi y dDesCiuEmi. */
  readonly ciudad: number;
  readonly ciudadDescripcion: string;
  /** cDisEmi y dDesDisEmi (opcionales en el XSD). */
  readonly distrito?: number;
  readonly distritoDescripcion?: string;
  /** dTelEmi: entre 6 y 15 caracteres. */
  readonly telefono: string;
  /** dEmailE. */
  readonly email: string;
  /** gActEco: al menos una, hasta 9. */
  readonly actividades: readonly ActividadEconomica[];
}

export interface Receptor {
  /** iNatRec. */
  readonly naturaleza: NaturalezaReceptor;
  /** iTiOpe. */
  readonly tipoOperacion: TipoOperacion;
  /** dRucRec / dDVRec: obligatorios si el receptor es contribuyente. */
  readonly ruc?: string;
  readonly dv?: number;
  /** iTiContRec: sólo si es contribuyente. */
  readonly tipoContribuyente?: TipoContribuyente;
  /** iTipIDRec / dDTipIDRec / dNumIDRec: para receptor no contribuyente. */
  readonly tipoDocumento?: number;
  readonly tipoDocumentoDescripcion?: string;
  readonly numeroDocumento?: string;
  /** dNomRec. */
  readonly nombre: string;
  /** dDirRec. */
  readonly direccion?: string;
  /** dEmailRec. */
  readonly email?: string;
}

export interface ItemFactura {
  /** dCodInt: código interno de la mercadería. */
  readonly codigoInterno: string;
  /** dDesProSer. */
  readonly descripcion: string;
  /** cUniMed y dDesUniMed: códigos de Unidades_Medida_v141.xsd (77 = "UNI"). */
  readonly unidadMedida: number;
  readonly unidadMedidaDescripcion: string;
  /** dCantProSer. */
  readonly cantidad: number;
  /** dPUniProSer: precio unitario con impuestos incluidos. */
  readonly precioUnitario: number;
  /** iAfecIVA. */
  readonly afectacionIVA: AfectacionIVA;
  /** dTasaIVA. */
  readonly tasaIVA: TasaIVA;
  /** dPropIVA: porcentaje gravado. 100 salvo gravado parcial. */
  readonly proporcionIVA?: number;
}

export interface Timbrado {
  /** dNumTim: 8 dígitos. */
  readonly numero: string;
  /** dEst: 3 dígitos. */
  readonly establecimiento: string;
  /** dPunExp: 3 dígitos. */
  readonly puntoExpedicion: string;
  /** dNumDoc: 7 dígitos. */
  readonly numeroDocumento: string;
  /** dFeIniT: AAAA-MM-DD, no anterior a 2018-05-01. */
  readonly fechaInicioVigencia: string;
}

export interface Factura {
  readonly timbrado: Timbrado;
  /** dFeEmiDE: AAAA-MM-DDThh:mm:ss. */
  readonly fechaEmision: string;
  /** dFecFirma: AAAA-MM-DDThh:mm:ss. Debe ser anterior a la transmisión. */
  readonly fechaFirma?: string;
  /** iTipEmi. */
  readonly tipoEmision: TipoEmision;
  /** dCodSeg. Si no se pasa, se genera. */
  readonly codigoSeguridad?: string;
  /** iIndPres. */
  readonly indicadorPresencia: IndicadorPresencia;
  /** iCondOpe. */
  readonly condicionOperacion: CondicionOperacion;
  readonly emisor: Emisor;
  readonly receptor: Receptor;
  readonly items: readonly ItemFactura[];
  /** dInfAdic: texto libre fuera de la firma. */
  readonly informacionAdicional?: string;
}
