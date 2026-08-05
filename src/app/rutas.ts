/**
 * Dónde guarda sus cosas la aplicación instalada.
 *
 * La base **no** va junto al programa: si fuera así, desinstalar o actualizar se
 * llevaría puestas las facturas. Va en la carpeta de datos del usuario, que
 * sobrevive a las dos cosas.
 */

import { homedir, platform } from 'node:os';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';

const NOMBRE = 'FacturacionPy';

/**
 * Carpeta de datos del usuario. Se crea si no existe.
 *
 * `FACTURAPY_DATOS` la sobreescribe: es lo que usan las pruebas y lo que permite
 * llevarse la base en un pendrive.
 */
export function carpetaDatos(): string {
  const carpeta = rutaSegunSistema();
  mkdirSync(carpeta, { recursive: true });
  return carpeta;
}

function rutaSegunSistema(): string {
  const propia = process.env['FACTURAPY_DATOS'];
  if (propia !== undefined && propia !== '') return propia;

  if (platform() === 'win32') {
    // LOCALAPPDATA no se sincroniza con el perfil móvil, que es lo correcto para
    // una base SQLite: sincronizarla la corrompe.
    const local = process.env['LOCALAPPDATA'];
    if (local !== undefined && local !== '') return join(local, NOMBRE);
    return join(homedir(), 'AppData', 'Local', NOMBRE);
  }

  if (platform() === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', NOMBRE);
  }

  const xdg = process.env['XDG_DATA_HOME'];
  return join(xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.local', 'share'), NOMBRE);
}

/** Archivo de la base. Se crea solo la primera vez que se abre. */
export function rutaBaseDatos(): string {
  return join(carpetaDatos(), 'facturas.db');
}

/** Archivo con el hash de la contraseña maestra. Nunca la contraseña. */
export function rutaAcceso(): string {
  return join(carpetaDatos(), 'acceso.json');
}

/** Dónde se guarda el certificado de demostración de esta instalación. */
export function carpetaCertificados(): string {
  const carpeta = join(carpetaDatos(), 'certs');
  mkdirSync(carpeta, { recursive: true });
  return carpeta;
}
