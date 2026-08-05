/**
 * Motor de reglas de validación del capítulo 12.
 *
 * Las validaciones del manual son declarativas por naturaleza: un campo, una
 * condición, un código de rechazo y un mensaje. Modelarlas como datos en vez de
 * como `if` dispersos permite tres cosas que el código a mano no da:
 *
 *  1. validar **antes** de transmitir y explicar el rechazo en castellano;
 *  2. citar el código oficial de cada regla, que es lo que devolvería el SIFEN;
 *  3. agregar reglas nuevas sin tocar el motor cuando salga una nota técnica.
 *
 * Alcance honesto: acá están las reglas que se pudieron **citar** del manual o
 * de las notas técnicas y que se pueden comprobar sin acceso al padrón de la
 * DNIT. Las que dependen del RUC, del timbrado, de la fecha de aprobación o de
 * la secuencia ya enviada no se pueden verificar del lado del emisor y quedan
 * fuera; están enumeradas en `REGLAS_NO_VERIFICABLES`.
 *
 * Cada `codigo` de este archivo existe en `codigos-respuesta.json`, y hay una
 * prueba que lo comprueba. Cuando el manual enuncia una condición pero no
 * publica código, el campo va en `null` — no se inventa uno.
 */

import { calcularItem, calcularTotales, UMBRAL_INNOMINADO } from '../core/xml.ts';
import { verificarCDC } from '../core/cdc.ts';
import type { Factura } from '../core/tipos.ts';

export type Severidad = 'rechazo' | 'observacion';

export interface Regla {
  /** Identificador de la validación en el manual, p. ej. "D208c". */
  readonly id: string;
  /**
   * Código que devolvería el SIFEN, tal como figura en el manual.
   * `null` cuando la condición está enunciada pero sin código publicado.
   */
  readonly codigo: string | null;
  readonly severidad: Severidad;
  /** Dónde está escrita: "MT150 §12.4, validación 223", "NT 13", … */
  readonly fuente: string;
  readonly mensaje: string;
  /** Devuelve `null` si la regla se cumple, o el detalle del incumplimiento. */
  readonly comprobar: (factura: Factura) => string | null;
}

export interface Incumplimiento {
  readonly id: string;
  readonly codigo: string | null;
  readonly severidad: Severidad;
  readonly fuente: string;
  readonly mensaje: string;
  readonly detalle: string;
}

/** Redondeo a 8 decimales, el mismo que usa el generador. */
function r8(n: number): number {
  return Math.round(n * 1e8) / 1e8;
}

function comprobarBaseGravada(factura: Factura, tasa: 5 | 10): string | null {
  for (const [i, item] of factura.items.entries()) {
    if (item.tasaIVA !== tasa) continue;
    if (item.afectacionIVA !== 1 && item.afectacionIVA !== 4) continue;

    const t = calcularItem(item);
    const esperado = r8((100 * t.totalOperacion * t.proporcionIVA) / (10_000 + tasa * t.proporcionIVA));
    if (t.baseGravada !== esperado) {
      return `Ítem ${i + 1}: dBasGravIVA = ${t.baseGravada}, la fórmula da ${esperado}`;
    }
  }
  return null;
}

export const REGLAS: readonly Regla[] = [
  {
    id: 'A003',
    codigo: '1003',
    severidad: 'rechazo',
    fuente: 'MT150 §12.4, validación 4',
    mensaje: 'DV del CDC inválido',
    // Necesita el CDC ya armado; se comprueba con `evaluarCDC`.
    comprobar: () => null,
  },
  {
    id: 'D208c',
    codigo: '1321',
    severidad: 'rechazo',
    fuente: 'NT 24 (vigente 01/01/2025)',
    mensaje: 'Tipo de documento de identidad del receptor incorrecto para el total de la operación',
    comprobar: (f) => {
      if (f.receptor.tipoDocumento !== 5) return null;
      // Excepción del manual: muestras médicas (D011 = 13). Este proyecto no
      // emite tipo de transacción, así que la excepción todavía no aplica.
      const total = calcularTotales(f.items).totalGeneral;
      return total >= UMBRAL_INNOMINADO
        ? `El total ${total} Gs alcanza el umbral de ${UMBRAL_INNOMINADO} Gs`
        : null;
    },
  },
  {
    id: 'D208d',
    codigo: '1322',
    severidad: 'rechazo',
    fuente: 'MT150 §12.4, validación 63; NT 2',
    mensaje: 'El tipo de documento de identidad del receptor no corresponde',
    comprobar: (f) => {
      const debe = f.receptor.naturaleza === 2 && f.receptor.tipoOperacion !== 4;
      if (debe && f.receptor.tipoDocumento === undefined) {
        return 'Receptor no contribuyente que no es B2F: falta iTipIDRec';
      }
      if (!debe && f.receptor.tipoDocumento !== undefined) {
        return 'Receptor contribuyente u operación B2F: no debe informarse iTipIDRec';
      }
      return null;
    },
  },
  {
    id: 'E734',
    codigo: '1907',
    severidad: 'rechazo',
    fuente: 'MT150 §12.4, validación 155',
    mensaje: 'Tasa del IVA incorrecta para forma de afectación Exonerado o Exento',
    comprobar: (f) => {
      for (const [i, item] of f.items.entries()) {
        const gravado = item.afectacionIVA === 1 || item.afectacionIVA === 4;
        if (!gravado && item.tasaIVA !== 0) {
          return `Ítem ${i + 1}: exonerado o exento con tasa ${item.tasaIVA}`;
        }
      }
      return null;
    },
  },
  {
    id: 'E734a',
    codigo: '1908',
    severidad: 'rechazo',
    fuente: 'MT150 §12.4, validación 156',
    mensaje: 'Tasa del IVA incorrecta para forma de afectación Gravado o Gravado parcial',
    comprobar: (f) => {
      for (const [i, item] of f.items.entries()) {
        const gravado = item.afectacionIVA === 1 || item.afectacionIVA === 4;
        if (gravado && item.tasaIVA === 0) return `Ítem ${i + 1}: gravado con tasa 0`;
      }
      return null;
    },
  },
  {
    id: 'E735a',
    codigo: '1910',
    severidad: 'rechazo',
    fuente: 'NT 13',
    mensaje: 'Error en el cálculo de la base gravada del IVA por ítem para tasa del 5%',
    comprobar: (f) => comprobarBaseGravada(f, 5),
  },
  {
    id: 'E735b',
    codigo: '1911',
    severidad: 'rechazo',
    fuente: 'NT 13',
    mensaje: 'Error en el cálculo de la base gravada del IVA por ítem para tasa del 10%',
    comprobar: (f) => comprobarBaseGravada(f, 10),
  },
  {
    id: 'E737',
    codigo: '1921',
    severidad: 'rechazo',
    fuente: 'NT 13',
    mensaje: 'Error en el cálculo de la base exenta por ítem',
    comprobar: (f) => {
      for (const [i, item] of f.items.entries()) {
        const t = calcularItem(item);
        if (item.afectacionIVA !== 4 && t.baseExenta !== 0) {
          return `Ítem ${i + 1}: dBasExe debe ser 0 salvo en gravado parcial`;
        }
      }
      return null;
    },
  },
  {
    id: 'F002a',
    codigo: '2353',
    severidad: 'rechazo',
    fuente: 'NT 13',
    mensaje: 'Cálculo del subtotal de la operación exenta incorrecto',
    comprobar: (f) => {
      const totales = calcularTotales(f.items);
      const esperado = r8(
        f.items.reduce((suma, item) => {
          const t = calcularItem(item);
          if (item.afectacionIVA === 3) return suma + t.totalOperacion;
          if (item.afectacionIVA === 4) return suma + t.baseExenta;
          return suma;
        }, 0),
      );
      return totales.subtotalExento === esperado
        ? null
        : `dSubExe = ${totales.subtotalExento}, se esperaba ${esperado}`;
    },
  },
  {
    id: 'F014',
    codigo: '2365',
    severidad: 'rechazo',
    fuente: 'MT150 §12.4, validación 223',
    mensaje: 'Cálculo del total general de la operación incorrecto',
    comprobar: (f) => {
      const t = calcularTotales(f.items);
      const suma = r8(t.subtotalExento + t.subtotalExonerado + t.subtotal5 + t.subtotal10);
      return t.totalGeneral === suma
        ? null
        : `dTotGralOpe = ${t.totalGeneral}, suma de subtotales = ${suma}`;
    },
  },
  {
    id: 'F017a',
    codigo: '2371',
    severidad: 'rechazo',
    fuente: 'MT150 §12.4, validación 229',
    mensaje: 'Cálculo de la liquidación total del IVA incorrecto',
    comprobar: (f) => {
      const t = calcularTotales(f.items);
      const suma = r8(
        f.items.reduce((acumulado, item) => acumulado + calcularItem(item).liquidacionIVA, 0),
      );
      return t.totalIVA === suma ? null : `dTotIVA = ${t.totalIVA}, suma por ítem = ${suma}`;
    },
  },
  {
    id: 'C008',
    codigo: '1107',
    severidad: 'rechazo',
    fuente: 'MT150 §12.4, validación 17; tipo tdFeIniT',
    mensaje: 'Fecha de inicio de vigencia del timbrado incorrecta',
    comprobar: (f) =>
      f.timbrado.fechaInicioVigencia < '2018-05-01'
        ? `dFeIniT = ${f.timbrado.fechaInicioVigencia}, anterior al mínimo 2018-05-01`
        : null,
  },
  {
    id: 'D002a',
    codigo: '1156',
    severidad: 'rechazo',
    fuente: 'MT150 §12.4, validación 21',
    mensaje: 'Fecha y hora de emisión anterior a la fecha de lanzamiento del sistema',
    comprobar: (f) =>
      f.fechaEmision.slice(0, 10) < '2018-11-22' ? `dFeEmiDE = ${f.fechaEmision}` : null,
  },
  {
    id: 'B004',
    // El manual enuncia las condiciones de dCodSeg en §10.3 pero no publica un
    // código de validación propio. No se inventa uno.
    codigo: null,
    severidad: 'rechazo',
    fuente: 'MT150 §10.3 (sin código publicado)',
    mensaje: 'El código de seguridad no cumple las condiciones de la sección 10.3',
    comprobar: (f) => {
      const codigo = f.codigoSeguridad;
      if (codigo === undefined) return null; // lo genera el propio sistema
      if (!/^\d{9}$/.test(codigo)) return `dCodSeg = "${codigo}" no tiene 9 dígitos`;
      if (Number(codigo) === 0) return 'dCodSeg no puede ser 000000000';
      if (codigo === f.timbrado.numeroDocumento.padStart(9, '0')) {
        return 'dCodSeg no puede ser igual a dNumDoc';
      }
      return null;
    },
  },
];

/**
 * Reglas que el manual define pero que **no se pueden comprobar** del lado del
 * emisor. Se listan para que quede claro que la ausencia es deliberada y no un
 * olvido.
 */
export const REGLAS_NO_VERIFICABLES: readonly { id: string; codigo: string; motivo: string }[] = [
  { id: 'C004', codigo: '1101', motivo: 'El timbrado se valida contra el padrón de la DNIT.' },
  { id: 'D101', codigo: '1250', motivo: 'La existencia del RUC emisor sale de la base de la DNIT.' },
  { id: 'D206b', codigo: '1306', motivo: 'La existencia del RUC receptor sale de la base Marangatu.' },
  { id: 'C007', codigo: '1109', motivo: 'Saber si un número fue inutilizado depende de lo ya enviado.' },
  { id: 'A002a', codigo: '1001', motivo: 'El CDC duplicado sólo lo detecta quien tiene todos los DE.' },
  { id: 'AA03', codigo: '0003', motivo: 'La cadena de confianza y la LCR las valida el SIFEN.' },
  { id: 'D002f', codigo: '1151', motivo: 'El adelanto máximo de 120 h se mide contra la transmisión.' },
];

export interface ResultadoReglas {
  readonly valido: boolean;
  readonly incumplimientos: readonly Incumplimiento[];
}

/** Corre todas las reglas contra una factura y devuelve lo que no se cumple. */
export function evaluarReglas(factura: Factura): ResultadoReglas {
  const incumplimientos: Incumplimiento[] = [];

  for (const regla of REGLAS) {
    let detalle: string | null;
    try {
      detalle = regla.comprobar(factura);
    } catch (error) {
      // Una regla que revienta es un incumplimiento, no un fallo del motor: si
      // no se pudo evaluar, el documento no queda probado como válido.
      detalle = `No se pudo evaluar: ${(error as Error).message}`;
    }
    if (detalle !== null) {
      incumplimientos.push({
        id: regla.id,
        codigo: regla.codigo,
        severidad: regla.severidad,
        fuente: regla.fuente,
        mensaje: regla.mensaje,
        detalle,
      });
    }
  }

  return {
    valido: !incumplimientos.some((i) => i.severidad === 'rechazo'),
    incumplimientos,
  };
}

/** Comprobación aparte, porque necesita el CDC ya armado. */
export function evaluarCDC(cdc: string): Incumplimiento | null {
  if (verificarCDC(cdc)) return null;
  return {
    id: 'A003',
    codigo: '1003',
    severidad: 'rechazo',
    fuente: 'MT150 §12.4, validación 4',
    mensaje: 'DV del CDC inválido',
    detalle: `CDC = ${cdc}`,
  };
}
