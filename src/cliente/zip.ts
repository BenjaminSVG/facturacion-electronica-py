/**
 * Contenedor ZIP mínimo, sólo lo que necesita el envío por lote.
 *
 * `WS_SiRecepLoteDE_v141.xsd` declara `xDE` como `xs:base64Binary` con
 * `xmime:expectedContentTypes="application/zip"`: el lote viaja como un ZIP
 * codificado en base64.
 *
 * Se implementa acá en vez de traer una dependencia porque el formato que hace
 * falta es una fracción de la especificación: archivos deflate, sin cifrado, sin
 * ZIP64, sin carpetas. `node:zlib` ya trae el `deflateRaw` que usa el método 8.
 *
 * ponytail: sólo métodos 0 (almacenado) y 8 (deflate), sin ZIP64 ni cifrado. Si
 * algún día hay que abrir un ZIP arbitrario o pasar los 4 GB, ahí sí conviene
 * una librería.
 */

import { deflateRawSync, inflateRawSync } from 'node:zlib';

/** CRC-32 (polinomio 0xEDB88320), que es el que exige el formato ZIP. */
const TABLA_CRC = (() => {
  const tabla = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    tabla[i] = c >>> 0;
  }
  return tabla;
})();

export function crc32(datos: Buffer): number {
  let c = 0xffffffff;
  for (const byte of datos) c = (TABLA_CRC[(c ^ byte) & 0xff] as number) ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface ArchivoZip {
  readonly nombre: string;
  readonly contenido: Buffer;
}

/**
 * Fecha y hora en formato MS-DOS, que es lo que guarda el ZIP.
 *
 * Se acepta como parámetro para que la salida sea reproducible en las pruebas:
 * dos ZIP con el mismo contenido y la misma fecha son byte a byte iguales.
 */
function fechaDos(fecha: Date): { hora: number; dia: number } {
  const hora =
    (fecha.getHours() << 11) | (fecha.getMinutes() << 5) | Math.floor(fecha.getSeconds() / 2);
  const dia =
    ((fecha.getFullYear() - 1980) << 9) | ((fecha.getMonth() + 1) << 5) | fecha.getDate();
  return { hora, dia };
}

/** Arma un ZIP con los archivos dados. */
export function crearZip(archivos: readonly ArchivoZip[], fecha = new Date()): Buffer {
  const { hora, dia } = fechaDos(fecha);
  const locales: Buffer[] = [];
  const centrales: Buffer[] = [];
  let desplazamiento = 0;

  for (const archivo of archivos) {
    const nombre = Buffer.from(archivo.nombre, 'utf8');
    const comprimido = deflateRawSync(archivo.contenido);
    const suma = crc32(archivo.contenido);

    const cabeceraLocal = Buffer.alloc(30);
    cabeceraLocal.writeUInt32LE(0x04034b50, 0); // firma
    cabeceraLocal.writeUInt16LE(20, 4); // versión mínima
    cabeceraLocal.writeUInt16LE(0x0800, 6); // bandera: nombres en UTF-8
    cabeceraLocal.writeUInt16LE(8, 8); // método deflate
    cabeceraLocal.writeUInt16LE(hora, 10);
    cabeceraLocal.writeUInt16LE(dia, 12);
    cabeceraLocal.writeUInt32LE(suma, 14);
    cabeceraLocal.writeUInt32LE(comprimido.length, 18);
    cabeceraLocal.writeUInt32LE(archivo.contenido.length, 22);
    cabeceraLocal.writeUInt16LE(nombre.length, 26);
    cabeceraLocal.writeUInt16LE(0, 28); // sin campo extra

    locales.push(cabeceraLocal, nombre, comprimido);

    const cabeceraCentral = Buffer.alloc(46);
    cabeceraCentral.writeUInt32LE(0x02014b50, 0);
    cabeceraCentral.writeUInt16LE(20, 4); // versión que lo creó
    cabeceraCentral.writeUInt16LE(20, 6);
    cabeceraCentral.writeUInt16LE(0x0800, 8);
    cabeceraCentral.writeUInt16LE(8, 10);
    cabeceraCentral.writeUInt16LE(hora, 12);
    cabeceraCentral.writeUInt16LE(dia, 14);
    cabeceraCentral.writeUInt32LE(suma, 16);
    cabeceraCentral.writeUInt32LE(comprimido.length, 20);
    cabeceraCentral.writeUInt32LE(archivo.contenido.length, 24);
    cabeceraCentral.writeUInt16LE(nombre.length, 28);
    cabeceraCentral.writeUInt32LE(desplazamiento, 42);

    centrales.push(cabeceraCentral, nombre);
    desplazamiento += cabeceraLocal.length + nombre.length + comprimido.length;
  }

  const directorio = Buffer.concat(centrales);
  const fin = Buffer.alloc(22);
  fin.writeUInt32LE(0x06054b50, 0);
  fin.writeUInt16LE(archivos.length, 8);
  fin.writeUInt16LE(archivos.length, 10);
  fin.writeUInt32LE(directorio.length, 12);
  fin.writeUInt32LE(desplazamiento, 16);

  return Buffer.concat([...locales, directorio, fin]);
}

/**
 * Lee un ZIP recorriendo el directorio central, que es el índice fiable del
 * formato (las cabeceras locales pueden traer los tamaños en cero cuando el
 * archivo se escribió en flujo).
 *
 * Comprueba el CRC de cada entrada: un lote corrupto tiene que fallar acá y no
 * más adelante como "XML malformado".
 */
export function leerZip(zip: Buffer): ArchivoZip[] {
  let fin = -1;
  for (let i = zip.length - 22; i >= 0; i--) {
    if (zip.readUInt32LE(i) === 0x06054b50) {
      fin = i;
      break;
    }
  }
  if (fin === -1) throw new Error('No es un archivo ZIP: falta el fin de directorio.');

  const cantidad = zip.readUInt16LE(fin + 10);
  let posicion = zip.readUInt32LE(fin + 16);
  const archivos: ArchivoZip[] = [];

  for (let i = 0; i < cantidad; i++) {
    if (zip.readUInt32LE(posicion) !== 0x02014b50) {
      throw new Error('Directorio central del ZIP corrupto.');
    }
    const metodo = zip.readUInt16LE(posicion + 10);
    const sumaEsperada = zip.readUInt32LE(posicion + 16);
    const largoComprimido = zip.readUInt32LE(posicion + 20);
    const largoNombre = zip.readUInt16LE(posicion + 28);
    const largoExtra = zip.readUInt16LE(posicion + 30);
    const largoComentario = zip.readUInt16LE(posicion + 32);
    const desplazamientoLocal = zip.readUInt32LE(posicion + 42);
    const nombre = zip.toString('utf8', posicion + 46, posicion + 46 + largoNombre);

    const nombreLocal = zip.readUInt16LE(desplazamientoLocal + 26);
    const extraLocal = zip.readUInt16LE(desplazamientoLocal + 28);
    const inicioDatos = desplazamientoLocal + 30 + nombreLocal + extraLocal;
    const bruto = zip.subarray(inicioDatos, inicioDatos + largoComprimido);

    const contenido = metodo === 8 ? inflateRawSync(bruto) : Buffer.from(bruto);
    if (crc32(contenido) !== sumaEsperada) {
      throw new Error(`CRC incorrecto en "${nombre}": el ZIP está dañado.`);
    }

    archivos.push({ nombre, contenido });
    posicion += 46 + largoNombre + largoExtra + largoComentario;
  }

  return archivos;
}
