/**
 * Períodos de descarga: un año, un mes o una semana.
 *
 * Las fechas se manejan como texto `AAAAMMDD`, que es el formato en que el CDC
 * guarda la fecha de emisión y el que usa `Almacen.listar`. Comparado como texto
 * ordena igual que la fecha, así que el filtro es un `BETWEEN` y nada más.
 *
 * Las semanas son **ISO 8601**, que es lo que espera cualquiera que trabaje con
 * períodos contables: la semana empieza el lunes, y la semana 1 de un año es la
 * que contiene su primer jueves. Eso hace que el 1 de enero pueda caer en la
 * semana 52 o 53 del año anterior, y que el 31 de diciembre pueda caer en la
 * semana 1 del siguiente. Un cálculo ingenuo ("día del año dividido siete") se
 * equivoca en esos bordes y deja facturas afuera de la descarga.
 */

export interface Rango {
  /** Primer día incluido, en AAAAMMDD. */
  readonly desde: string;
  /** Último día incluido, en AAAAMMDD. */
  readonly hasta: string;
  /** Cómo se muestra el período en la interfaz y en el nombre del archivo. */
  readonly etiqueta: string;
}

const MESES = [
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
] as const;

/** Fecha UTC a AAAAMMDD. Se usa UTC para que no la corra la zona horaria. */
function aTexto(fecha: Date): string {
  return [
    String(fecha.getUTCFullYear()).padStart(4, '0'),
    String(fecha.getUTCMonth() + 1).padStart(2, '0'),
    String(fecha.getUTCDate()).padStart(2, '0'),
  ].join('');
}

/** Días de un mes contando bisiestos: el día 0 del mes siguiente. */
function diasDelMes(anio: number, mes: number): number {
  return new Date(Date.UTC(anio, mes, 0)).getUTCDate();
}

/**
 * Lunes de la semana ISO indicada.
 *
 * Se apoya en la definición: el jueves de la semana 1 siempre cae en el año. Se
 * parte del 4 de enero —que por definición está en la semana 1— se retrocede a
 * su lunes, y desde ahí se suman semanas.
 */
export function lunesDeSemanaISO(anio: number, semana: number): Date {
  const cuatroDeEnero = new Date(Date.UTC(anio, 0, 4));
  // getUTCDay(): domingo es 0. En ISO el domingo es el día 7.
  const diaISO = cuatroDeEnero.getUTCDay() === 0 ? 7 : cuatroDeEnero.getUTCDay();
  const lunesSemana1 = new Date(cuatroDeEnero);
  lunesSemana1.setUTCDate(cuatroDeEnero.getUTCDate() - (diaISO - 1));

  const lunes = new Date(lunesSemana1);
  lunes.setUTCDate(lunesSemana1.getUTCDate() + (semana - 1) * 7);
  return lunes;
}

/**
 * Cuántas semanas ISO tiene un año: 52, salvo los años "largos", que tienen 53.
 *
 * Un año tiene 53 semanas si empieza en jueves, o si es bisiesto y empieza en
 * miércoles. Sirve para rechazar `2025-W53`, que no existe.
 */
export function semanasDelAnio(anio: number): number {
  const primero = new Date(Date.UTC(anio, 0, 1)).getUTCDay();
  const bisiesto = diasDelMes(anio, 2) === 29;
  // 4 = jueves, 3 = miércoles.
  return primero === 4 || (bisiesto && primero === 3) ? 53 : 52;
}

/**
 * Convierte un período a su rango de fechas.
 *
 * Formatos admitidos:
 *   - `2025`       → todo el año
 *   - `2025-03`    → marzo entero, con los días que tenga
 *   - `2025-W11`   → semana ISO 11, de lunes a domingo
 *
 * Lanza si el período no existe: `2025-13` y `2025-W53` no son fechas.
 */
export function rangoDePeriodo(periodo: string): Rango {
  const limpio = periodo.trim().toUpperCase();

  const anual = /^(\d{4})$/.exec(limpio);
  if (anual !== null) {
    const anio = Number(anual[1]);
    return { desde: `${anio}0101`, hasta: `${anio}1231`, etiqueta: String(anio) };
  }

  const mensual = /^(\d{4})-(\d{2})$/.exec(limpio);
  if (mensual !== null) {
    const anio = Number(mensual[1]);
    const mes = Number(mensual[2]);
    if (mes < 1 || mes > 12) throw new Error(`El mes ${mes} no existe: van del 01 al 12.`);
    const ultimo = diasDelMes(anio, mes);
    return {
      desde: `${anio}${String(mes).padStart(2, '0')}01`,
      hasta: `${anio}${String(mes).padStart(2, '0')}${ultimo}`,
      etiqueta: `${MESES[mes - 1]} de ${anio}`,
    };
  }

  const semanal = /^(\d{4})-W(\d{1,2})$/.exec(limpio);
  if (semanal !== null) {
    const anio = Number(semanal[1]);
    const semana = Number(semanal[2]);
    const tope = semanasDelAnio(anio);
    if (semana < 1 || semana > tope) {
      throw new Error(`El año ${anio} tiene ${tope} semanas ISO: la ${semana} no existe.`);
    }
    const lunes = lunesDeSemanaISO(anio, semana);
    const domingo = new Date(lunes);
    domingo.setUTCDate(lunes.getUTCDate() + 6);
    return {
      desde: aTexto(lunes),
      hasta: aTexto(domingo),
      // La semana puede cruzar el fin de año, así que se muestran las dos fechas.
      etiqueta: `semana ${semana} de ${anio} (${formatear(lunes)} al ${formatear(domingo)})`,
    };
  }

  throw new Error(
    `Período "${periodo}" no reconocido. Se admite AAAA (año), AAAA-MM (mes) o AAAA-Wnn (semana ISO).`,
  );
}

function formatear(fecha: Date): string {
  return `${String(fecha.getUTCDate()).padStart(2, '0')}/${String(fecha.getUTCMonth() + 1).padStart(2, '0')}`;
}

/** Nombre de archivo sin espacios ni acentos, para el ZIP y el CSV. */
export function nombreDePeriodo(periodo: string): string {
  return periodo.trim().toLowerCase().replace(/[^a-z0-9-]/g, '-');
}
