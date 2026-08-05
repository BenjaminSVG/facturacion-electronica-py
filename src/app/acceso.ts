/**
 * Contraseña maestra de la aplicación.
 *
 * Lo que protege: que otra persona con acceso a la misma computadora abra la app
 * y vea o emita facturas.
 *
 * Lo que **no** protege: el archivo de la base sigue siendo un SQLite legible con
 * cualquier herramienta. Quien tenga acceso al disco puede leerlo sin pasar por
 * acá. Cifrar la base entera se evaluó y se descartó: `node:sqlite` no soporta
 * SQLCipher, y descifrar a un archivo temporal deja los datos en claro en disco
 * y expuestos a un corte de luz. Está anotado en el README para que nadie se
 * confíe de más.
 */

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';

/**
 * Parámetros de scrypt. `N` alto es lo que hace cara la fuerza bruta: con
 * N=2^15 cada intento cuesta ~100 ms y 32 MB de memoria.
 */
const SCRYPT = { N: 32_768, r: 8, p: 1, keylen: 64, maxmem: 96 * 1024 * 1024 } as const;

/** Menos de esto no es una contraseña, es un trámite. */
export const LARGO_MINIMO = 8;

/** Intentos antes de empezar a bloquear. */
const INTENTOS_LIBRES = 5;

/** Primer bloqueo, en milisegundos. Se duplica con cada fallo posterior. */
const BLOQUEO_INICIAL = 30_000;

/** Tope del bloqueo: quince minutos. Más que eso sólo castiga al dueño. */
const BLOQUEO_MAXIMO = 15 * 60_000;

interface ArchivoAcceso {
  version: number;
  sal: string;
  hash: string;
  N: number;
  r: number;
  p: number;
  keylen: number;
  intentosFallidos: number;
  bloqueadoHasta: string | null;
}

export interface EstadoAcceso {
  /** `false` la primera vez: hay que definirla antes de poder entrar. */
  readonly definida: boolean;
  readonly bloqueado: boolean;
  /** Milisegundos que faltan para poder reintentar. */
  readonly esperaMs: number;
  readonly intentosRestantes: number;
}

/**
 * Los parámetros se guardan junto al hash y se reusan al verificar: si mañana
 * sube el costo de `SCRYPT`, las contraseñas ya definidas siguen validando.
 */
interface ParametrosScrypt {
  readonly N: number;
  readonly r: number;
  readonly p: number;
  readonly keylen: number;
}

function derivar(contrasena: string, sal: Buffer, parametros: ParametrosScrypt = SCRYPT): Buffer {
  return scryptSync(contrasena.normalize('NFKC'), sal, parametros.keylen, {
    N: parametros.N,
    r: parametros.r,
    p: parametros.p,
    maxmem: SCRYPT.maxmem,
  });
}

export class Acceso {
  readonly #ruta: string;
  #datos: ArchivoAcceso | null;

  constructor(ruta: string) {
    this.#ruta = ruta;
    this.#datos = this.#leer();
  }

  #leer(): ArchivoAcceso | null {
    try {
      return JSON.parse(readFileSync(this.#ruta, 'utf8')) as ArchivoAcceso;
    } catch {
      // No existe todavía, o quedó ilegible. En ambos casos: no hay contraseña
      // definida. No se borra el archivo por las dudas.
      return null;
    }
  }

  #guardar(datos: ArchivoAcceso): void {
    // Sólo el dueño puede leerlo. En Windows el modo se ignora, pero en Linux y
    // macOS evita que otro usuario del equipo se lleve el hash.
    writeFileSync(this.#ruta, JSON.stringify(datos, null, 2), { encoding: 'utf8', mode: 0o600 });
    this.#datos = datos;
  }

  /** Milisegundos que faltan para poder reintentar; 0 si no está bloqueado. */
  #esperaRestante(ahora: number): number {
    const hasta = this.#datos?.bloqueadoHasta;
    if (hasta === null || hasta === undefined) return 0;
    return Math.max(0, Date.parse(hasta) - ahora);
  }

  estado(ahora = Date.now()): EstadoAcceso {
    const espera = this.#esperaRestante(ahora);
    return {
      definida: this.#datos !== null,
      bloqueado: espera > 0,
      esperaMs: espera,
      intentosRestantes: Math.max(0, INTENTOS_LIBRES - (this.#datos?.intentosFallidos ?? 0)),
    };
  }

  /** Define la contraseña por primera vez. Falla si ya hay una. */
  definir(contrasena: string): void {
    if (this.#datos !== null) {
      throw new Error('Ya hay una contraseña definida. Usá el cambio de contraseña.');
    }
    this.#validar(contrasena);

    const sal = randomBytes(32);
    this.#guardar({
      version: 1,
      sal: sal.toString('hex'),
      hash: derivar(contrasena, sal).toString('hex'),
      N: SCRYPT.N,
      r: SCRYPT.r,
      p: SCRYPT.p,
      keylen: SCRYPT.keylen,
      intentosFallidos: 0,
      bloqueadoHasta: null,
    });
  }

  #validar(contrasena: string): void {
    if (contrasena.normalize('NFKC').length < LARGO_MINIMO) {
      throw new Error(`La contraseña necesita al menos ${LARGO_MINIMO} caracteres.`);
    }
  }

  /**
   * Comprueba la contraseña y lleva la cuenta de los fallos.
   *
   * Devuelve `false` en vez de lanzar cuando la contraseña es incorrecta; lanza
   * sólo cuando ni siquiera corresponde intentar (bloqueado, o sin definir).
   */
  verificar(contrasena: string, ahora = Date.now()): boolean {
    const datos = this.#datos;
    if (datos === null) throw new Error('Todavía no hay una contraseña definida.');

    const espera = this.#esperaRestante(ahora);
    if (espera > 0) {
      throw new Error(
        `Demasiados intentos fallidos. Probá de nuevo en ${Math.ceil(espera / 1000)} segundos.`,
      );
    }

    const esperado = Buffer.from(datos.hash, 'hex');
    const obtenido = derivar(contrasena, Buffer.from(datos.sal, 'hex'), datos);
    const coincide = esperado.length === obtenido.length && timingSafeEqual(esperado, obtenido);

    if (coincide) {
      // Acierto: se limpia el historial de fallos.
      this.#guardar({ ...datos, intentosFallidos: 0, bloqueadoHasta: null });
      return true;
    }

    const fallidos = datos.intentosFallidos + 1;
    const excedente = fallidos - INTENTOS_LIBRES;
    // A partir del sexto fallo el bloqueo se duplica: 30 s, 1 min, 2 min... y
    // frena en quince minutos.
    const bloqueo =
      excedente > 0 ? Math.min(BLOQUEO_INICIAL * 2 ** (excedente - 1), BLOQUEO_MAXIMO) : 0;

    this.#guardar({
      ...datos,
      intentosFallidos: fallidos,
      bloqueadoHasta: bloqueo > 0 ? new Date(ahora + bloqueo).toISOString() : null,
    });
    return false;
  }

  /** Cambia la contraseña. Exige la actual: no alcanza con estar dentro. */
  cambiar(actual: string, nueva: string, ahora = Date.now()): void {
    if (!this.verificar(actual, ahora)) throw new Error('La contraseña actual no es correcta.');
    this.#validar(nueva);

    const sal = randomBytes(32);
    this.#guardar({
      version: 1,
      sal: sal.toString('hex'),
      hash: derivar(nueva, sal).toString('hex'),
      N: SCRYPT.N,
      r: SCRYPT.r,
      p: SCRYPT.p,
      keylen: SCRYPT.keylen,
      intentosFallidos: 0,
      bloqueadoHasta: null,
    });
  }
}
