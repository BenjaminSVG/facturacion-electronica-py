/**
 * Interfaz de línea de comandos.
 *
 * Sirve para inspeccionar documentos ajenos sin escribir código: pegar un XML y
 * saber si valida, si la firma cierra y qué dice su CDC.
 *
 * Usa `node:util.parseArgs`: cero dependencias.
 *
 *   facturapy cdc <CDC>            desglosa un CDC y verifica su dígito
 *   facturapy validar <archivo>    valida un rDE contra el XSD y su firma
 *   facturapy reglas <archivo>     corre el motor de reglas sobre una factura JSON
 *   facturapy emitir <archivo>     emite una factura desde un JSON
 *   facturapy qr <url>             recalcula el hash del QR de una URL
 */

import { parseArgs } from 'node:util';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';

import { desglosarCDC, verificarCDC } from './core/cdc.ts';
import { validarContraXSD } from './core/validar.ts';
import { verificarFirma } from './firma/firmar.ts';
import { generarCertificadoDemo, leerPkcs12 } from './firma/cert.ts';
import { leerCertificadoDemo } from './firma/firmar.ts';
import { emitirFactura } from './emitir.ts';
import { generarKuDE } from './kude/pdf.ts';
import { calcularHashQR } from './kude/qr.ts';
import { evaluarCDC, evaluarReglas } from './reglas/motor.ts';
import { CSC_DEMO, FACTURA_EJEMPLO, ID_CSC_DEMO } from './ejemplo.ts';
import type { Factura } from './core/tipos.ts';

const AYUDA = `facturacion-electronica-py — herramientas de línea de comandos

  facturapy cdc <CDC>                  Desglosa un CDC y verifica su dígito verificador
  facturapy validar <archivo.xml>      Valida un rDE contra el XSD oficial y verifica la firma
  facturapy reglas [archivo.json]      Corre el motor de reglas del capítulo 12
  facturapy emitir [archivo.json]      Emite una factura (usa el ejemplo si no se pasa archivo)
  facturapy qr <url>                   Recalcula el cHashQR de una URL de consulta

Opciones:
  --json                Salida en JSON en vez de texto
  --csc <codigo>        CSC para 'qr' y 'emitir' (por defecto, el del ejemplo del manual)
  --p12 <archivo>       Certificado PKCS#12 para 'emitir'
  --passphrase <clave>  Passphrase del PKCS#12
  --kude <archivo.pdf>  Escribe el KuDE en PDF
  --salida <archivo>    Escribe el XML emitido
  -h, --help            Esta ayuda
`;

const verde = (t: string): string => `[32m${t}[0m`;
const rojo = (t: string): string => `[31m${t}[0m`;
const marca = (ok: boolean): string => (ok ? verde('✓') : rojo('✗'));

async function comandoCDC(cdc: string, json: boolean): Promise<number> {
  if (cdc.length !== 44) {
    console.error(`El CDC debe tener 44 caracteres, tiene ${cdc.length}.`);
    return 2;
  }
  const partes = desglosarCDC(cdc);
  const valido = verificarCDC(cdc);

  if (json) {
    console.log(JSON.stringify({ cdc, valido, ...partes }, null, 2));
    return valido ? 0 : 1;
  }

  const etiquetas: Record<string, string> = {
    tipoDocumento: 'Tipo de documento (C002)',
    rucEmisor: 'RUC del emisor (D101)',
    dvRucEmisor: 'DV del emisor (D102)',
    establecimiento: 'Establecimiento (C005)',
    puntoExpedicion: 'Punto de expedición (C006)',
    numeroDocumento: 'Número de documento (C007)',
    tipoContribuyente: 'Tipo de contribuyente (D103)',
    fechaEmision: 'Fecha de emisión (D002)',
    tipoEmision: 'Tipo de emisión (B002)',
    codigoSeguridad: 'Código de seguridad (B004)',
    dv: 'Dígito verificador (A003)',
  };

  console.log((cdc.match(/.{1,4}/g) ?? []).join(' '));
  console.log();
  for (const [clave, valor] of Object.entries(partes)) {
    console.log(`  ${(etiquetas[clave] ?? clave).padEnd(32)} ${valor}`);
  }
  console.log();
  console.log(`  ${marca(valido)} dígito verificador módulo 11`);
  return valido ? 0 : 1;
}

async function comandoValidar(ruta: string, json: boolean): Promise<number> {
  const xml = await readFile(ruta, 'utf8');
  const validacion = await validarContraXSD(xml);
  const firma = verificarFirma(xml);
  const cdc = /<DE\s+Id="([^"]+)"/.exec(xml)?.[1] ?? '';
  const cdcOk = cdc !== '' ? evaluarCDC(cdc) === null : false;

  if (json) {
    console.log(JSON.stringify({ cdc, cdcOk, validacion, firma }, null, 2));
  } else {
    console.log(`Archivo: ${ruta}`);
    console.log(`  ${marca(cdcOk)} CDC ${cdc || '(no encontrado)'}`);
    console.log(`  ${marca(validacion.valido)} XSD siRecepDE_v150.xsd`);
    for (const e of validacion.errores) console.log(`      línea ${e.linea}: ${e.mensaje}`);
    console.log(`  ${marca(firma.valida)} firma digital ${firma.motivo ?? ''}`);
  }
  return validacion.valido && firma.valida && cdcOk ? 0 : 1;
}

/** Escribe creando el directorio destino si no existe. */
async function escribir(ruta: string, contenido: string | Uint8Array): Promise<void> {
  await mkdir(dirname(ruta), { recursive: true });
  await writeFile(ruta, contenido);
}

async function leerFactura(ruta: string | undefined): Promise<Factura> {
  if (ruta === undefined) return FACTURA_EJEMPLO;
  return JSON.parse(await readFile(ruta, 'utf8')) as Factura;
}

async function comandoReglas(ruta: string | undefined, json: boolean): Promise<number> {
  const factura = await leerFactura(ruta);
  const resultado = evaluarReglas(factura);

  if (json) {
    console.log(JSON.stringify(resultado, null, 2));
    return resultado.valido ? 0 : 1;
  }

  if (resultado.incumplimientos.length === 0) {
    console.log(`${verde('✓')} No se incumple ninguna de las reglas implementadas.`);
    return 0;
  }
  for (const i of resultado.incumplimientos) {
    console.log(`${rojo('✗')} ${i.id} ${i.codigo ?? '(sin código)'} — ${i.mensaje}`);
    console.log(`    ${i.detalle}`);
    console.log(`    fuente: ${i.fuente}`);
  }
  return resultado.valido ? 0 : 1;
}

async function comandoEmitir(
  ruta: string | undefined,
  opciones: { json: boolean; csc: string; p12?: string; passphrase?: string; kude?: string; salida?: string },
): Promise<number> {
  const factura = await leerFactura(ruta);

  const material =
    opciones.p12 !== undefined
      ? leerPkcs12(await readFile(opciones.p12), opciones.passphrase ?? '')
      : await leerCertificadoDemo().catch(() => generarCertificadoDemo());

  const documento = await emitirFactura(factura, {
    material,
    csc: opciones.csc,
    idCSC: ID_CSC_DEMO,
  });

  if (opciones.salida !== undefined) await escribir(opciones.salida, documento.xml);
  if (opciones.kude !== undefined) {
    const pdf = await generarKuDE({
      factura,
      cdc: documento.cdc,
      totales: documento.totales,
      urlQR: documento.urlQR,
    });
    await escribir(opciones.kude, pdf);
  }

  if (opciones.json) {
    console.log(
      JSON.stringify(
        {
          cdc: documento.cdc,
          totales: documento.totales,
          firmaValida: documento.firmaValida,
          validacion: documento.validacion,
          urlQR: documento.urlQR,
        },
        null,
        2,
      ),
    );
  } else {
    console.log(`CDC        ${documento.cdc}`);
    console.log(`Total      ${documento.totales.totalGeneral} Gs`);
    console.log(`  ${marca(documento.firmaValida)} firma`);
    console.log(`  ${marca(documento.validacion.valido)} XSD`);
    for (const e of documento.validacion.errores) console.log(`      ${e.mensaje}`);
    if (opciones.salida !== undefined) console.log(`XML        ${opciones.salida}`);
    if (opciones.kude !== undefined) console.log(`KuDE       ${opciones.kude}`);
  }

  return documento.firmaValida && documento.validacion.valido ? 0 : 1;
}

/**
 * Recalcula el hash de una URL de QR. Sirve para comprobar un QR ajeno: si el
 * hash recalculado con el CSC propio no coincide, el QR no lo generó ese CSC.
 */
function comandoQR(url: string, csc: string, json: boolean): number {
  const interrogante = url.indexOf('?');
  if (interrogante === -1) {
    console.error('La URL del QR no tiene parámetros.');
    return 2;
  }
  const consulta = url.slice(interrogante + 1);
  const corte = consulta.indexOf('&cHashQR=');
  if (corte === -1) {
    console.error('La URL no incluye cHashQR.');
    return 2;
  }

  const datos = consulta.slice(0, corte);
  const informado = consulta.slice(corte + '&cHashQR='.length);
  const recalculado = calcularHashQR(datos, csc);
  const coincide = informado === recalculado;

  if (json) {
    console.log(JSON.stringify({ datos, informado, recalculado, coincide }, null, 2));
  } else {
    console.log(`  informado    ${informado}`);
    console.log(`  recalculado  ${recalculado}`);
    console.log(`  ${marca(coincide)} ${coincide ? 'el hash cierra con el CSC dado' : 'no coincide'}`);
  }
  return coincide ? 0 : 1;
}

export async function ejecutar(argv: readonly string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: [...argv],
    allowPositionals: true,
    options: {
      json: { type: 'boolean', default: false },
      csc: { type: 'string' },
      p12: { type: 'string' },
      passphrase: { type: 'string' },
      kude: { type: 'string' },
      salida: { type: 'string' },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });

  const [comando, argumento] = positionals;
  if (values.help === true || comando === undefined) {
    console.log(AYUDA);
    return comando === undefined && values.help !== true ? 2 : 0;
  }

  const json = values.json === true;
  const csc = values.csc ?? CSC_DEMO;

  switch (comando) {
    case 'cdc':
      if (argumento === undefined) {
        console.error('Falta el CDC.');
        return 2;
      }
      return comandoCDC(argumento, json);

    case 'validar':
      if (argumento === undefined) {
        console.error('Falta el archivo XML.');
        return 2;
      }
      return comandoValidar(argumento, json);

    case 'reglas':
      return comandoReglas(argumento, json);

    case 'emitir':
      return comandoEmitir(argumento, {
        json,
        csc,
        ...(values.p12 === undefined ? {} : { p12: values.p12 }),
        ...(values.passphrase === undefined ? {} : { passphrase: values.passphrase }),
        ...(values.kude === undefined ? {} : { kude: values.kude }),
        ...(values.salida === undefined ? {} : { salida: values.salida }),
      });

    case 'qr':
      if (argumento === undefined) {
        console.error('Falta la URL del QR.');
        return 2;
      }
      return comandoQR(argumento, csc, json);

    default:
      console.error(`Comando desconocido: ${comando}\n`);
      console.log(AYUDA);
      return 2;
  }
}

if (process.argv[1]?.endsWith('cli.ts') === true) {
  process.exitCode = await ejecutar(process.argv.slice(2));
}
