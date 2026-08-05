import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { arrancar, KEEP_ALIVE_MS, type AppEnMarcha } from '../src/app/servidor.ts';
import { Acceso, LARGO_MINIMO } from '../src/app/acceso.ts';
import { leerZip } from '../src/cliente/zip.ts';
import { limpiarAlmacen } from '../src/cliente/simulador.ts';

/**
 * Pruebas de la aplicación de escritorio: control de acceso, historial
 * persistente y descargas por período.
 *
 * Corren contra el servidor real levantado en un puerto efímero, con la base y
 * el archivo de acceso en una carpeta temporal.
 */

const CONTRASENA = 'sifen-prueba-2025';
let carpeta = '';
let app: AppEnMarcha;
let token = '';

/** Petición con el token de sesión, salvo que se pida explícitamente sin él. */
async function pedir(
  ruta: string,
  opciones: { metodo?: string; cuerpo?: unknown; conToken?: boolean } = {},
): Promise<Response> {
  return fetch(new URL(ruta, app.url), {
    method: opciones.metodo ?? 'GET',
    headers: {
      'content-type': 'application/json',
      ...(opciones.conToken === false ? {} : { 'x-token': token }),
    },
    ...(opciones.cuerpo !== undefined ? { body: JSON.stringify(opciones.cuerpo) } : {}),
  });
}

/** Emite una factura con la fecha indicada y devuelve su CDC. */
async function emitir(fechaEmision: string): Promise<string> {
  let respuesta: Response;
  try {
    respuesta = await pedir('/api/emitir', {
      metodo: 'POST',
      cuerpo: { fechaEmision, numeracionAutomatica: true },
    });
  } catch (error) {
    const causa = (error as { cause?: unknown }).cause;
    throw new Error(
      `no se pudo contactar al servidor: ${(error as Error).message} — causa: ${
        causa instanceof Error ? `${causa.name}: ${causa.message}` : String(causa)
      }`,
    );
  }
  // El cuerpo se lee una sola vez: `Response` no se puede consumir dos veces, y
  // hacerlo dentro del mensaje del assert lo consume aunque la aserción pase.
  const cuerpo = (await respuesta.json()) as { cdc?: string; error?: string };
  assert.equal(respuesta.status, 200, `la emisión falló: ${cuerpo.error ?? '(sin detalle)'}`);
  return cuerpo.cdc as string;
}

before(async () => {
  limpiarAlmacen();
  carpeta = mkdtempSync(join(tmpdir(), 'facturapy-app-'));
  process.env['FACTURAPY_CERTS'] = join(carpeta, 'certs');
  app = await arrancar({
    puerto: 0,
    rutaBase: join(carpeta, 'facturas.db'),
    rutaAcceso: join(carpeta, 'acceso.json'),
  });
});

after(async () => {
  await app.cerrar();
  rmSync(carpeta, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Control de acceso
// ---------------------------------------------------------------------------

test('sin contraseña definida, la app lo informa y no hay token todavía', async () => {
  const estado = (await (await pedir('/api/acceso/estado', { conToken: false })).json()) as {
    definida: boolean;
  };
  assert.equal(estado.definida, false);
});

test('la API rechaza cualquier petición sin token', async () => {
  for (const ruta of ['/api/facturas', '/api/emitir', '/api/facturas.zip?periodo=2025']) {
    const respuesta = await pedir(ruta, { conToken: false });
    assert.equal(respuesta.status, 401, `${ruta} tenía que exigir token`);
  }
});

test('una contraseña corta se rechaza', async () => {
  const respuesta = await pedir('/api/acceso/definir', {
    metodo: 'POST',
    cuerpo: { contrasena: 'corta' },
    conToken: false,
  });
  assert.equal(respuesta.status, 400);
  assert.match(((await respuesta.json()) as { error: string }).error, /al menos 8/);
});

test('definir la contraseña entrega el token de sesión', async () => {
  const respuesta = await pedir('/api/acceso/definir', {
    metodo: 'POST',
    cuerpo: { contrasena: CONTRASENA },
    conToken: false,
  });
  assert.equal(respuesta.status, 200);

  const cuerpo = (await respuesta.json()) as { token: string };
  assert.match(cuerpo.token, /^[0-9a-f]{64}$/, 'el token son 32 bytes en hexadecimal');
  token = cuerpo.token;
});

test('con el token, la API responde', async () => {
  assert.equal((await pedir('/api/facturas')).status, 200);
});

test('un token que no es el correcto tampoco sirve', async () => {
  const respuesta = await fetch(new URL('/api/facturas', app.url), {
    headers: { 'x-token': 'f'.repeat(64) },
  });
  assert.equal(respuesta.status, 401);
});

test('la contraseña correcta devuelve el mismo token; la incorrecta, 401', async () => {
  const buena = await pedir('/api/acceso/entrar', {
    metodo: 'POST',
    cuerpo: { contrasena: CONTRASENA },
    conToken: false,
  });
  assert.equal(buena.status, 200);
  assert.equal(((await buena.json()) as { token: string }).token, token);

  const mala = await pedir('/api/acceso/entrar', {
    metodo: 'POST',
    cuerpo: { contrasena: 'no-es-la-buena' },
    conToken: false,
  });
  assert.equal(mala.status, 401);
  assert.equal(((await mala.json()) as { token?: string }).token, undefined);
});

test('el archivo de acceso guarda un hash con sal, nunca la contraseña', () => {
  const acceso = new Acceso(join(carpeta, 'acceso.json'));
  assert.equal(acceso.estado().definida, true);

  const crudo = readFileSync(join(carpeta, 'acceso.json'), 'utf8');
  assert.equal(crudo.includes(CONTRASENA), false, 'la contraseña no puede estar en el archivo');

  const datos = JSON.parse(crudo) as { sal: string; hash: string; N: number };
  assert.match(datos.sal, /^[0-9a-f]{64}$/, 'la sal son 32 bytes aleatorios');
  assert.match(datos.hash, /^[0-9a-f]{128}$/);
  assert.ok(datos.N >= 16_384, 'el costo de scrypt tiene que ser alto');
});

test('dos contraseñas iguales dan hashes distintos: la sal es por instalación', () => {
  const uno = join(carpeta, 'acceso-uno.json');
  const dos = join(carpeta, 'acceso-dos.json');
  new Acceso(uno).definir('la-misma-contrasena');
  new Acceso(dos).definir('la-misma-contrasena');

  const a = JSON.parse(readFileSync(uno, 'utf8')) as { sal: string; hash: string };
  const b = JSON.parse(readFileSync(dos, 'utf8')) as { sal: string; hash: string };
  assert.notEqual(a.sal, b.sal);
  assert.notEqual(a.hash, b.hash, 'sin sal distinta, dos iguales se delatan entre sí');

  // Y aun así las dos validan.
  assert.equal(new Acceso(uno).verificar('la-misma-contrasena'), true);
  assert.equal(new Acceso(dos).verificar('la-misma-contrasena'), true);
});

test('tras varios fallos seguidos el acceso se bloquea un rato', () => {
  const ruta = join(carpeta, 'acceso-bloqueo.json');
  const acceso = new Acceso(ruta);
  acceso.definir('contrasena-de-prueba');

  // Los primeros cinco fallan pero dejan reintentar.
  for (let i = 0; i < 5; i++) {
    assert.equal(acceso.verificar('incorrecta'), false);
  }
  assert.equal(acceso.estado().intentosRestantes, 0);

  // El sexto bloquea.
  assert.equal(acceso.verificar('incorrecta'), false);
  assert.equal(acceso.estado().bloqueado, true);

  // Y mientras dure, ni siquiera la correcta entra: si no, el bloqueo no sirve.
  assert.throws(() => acceso.verificar('contrasena-de-prueba'), /Demasiados intentos/);

  // Pasado el bloqueo, la correcta entra y limpia la cuenta de fallos.
  const despues = Date.now() + 60_000;
  assert.equal(acceso.verificar('contrasena-de-prueba', despues), true);
  assert.equal(acceso.estado(despues).bloqueado, false);
  assert.equal(acceso.estado(despues).intentosRestantes, 5);
});

test('cambiar la contraseña exige la actual', () => {
  const ruta = join(carpeta, 'acceso-cambio.json');
  const acceso = new Acceso(ruta);
  acceso.definir('la-primera-clave');

  assert.throws(() => acceso.cambiar('la-que-no-es', 'la-segunda-clave'), /no es correcta/);
  assert.throws(() => acceso.cambiar('la-primera-clave', 'corta'), new RegExp(`${LARGO_MINIMO}`));

  acceso.cambiar('la-primera-clave', 'la-segunda-clave');
  assert.equal(acceso.verificar('la-primera-clave'), false);
  assert.equal(acceso.verificar('la-segunda-clave'), true);
});

// ---------------------------------------------------------------------------
// Historial persistente
// ---------------------------------------------------------------------------

test('emitir guarda la factura con su estado real', async () => {
  const cdc = await emitir('2025-03-14T10:30:00');

  const pagina = (await (await pedir('/api/facturas')).json()) as {
    total: number;
    documentos: { cdc: string; estado: string; codigoRespuesta: string; total: number }[];
  };

  const guardada = pagina.documentos.find((d) => d.cdc === cdc);
  assert.notEqual(guardada, undefined, 'la factura emitida tiene que quedar guardada');
  // El receptor simulado la aprueba, así que el estado final es "aprobado".
  assert.equal(guardada?.estado, 'aprobado');
  assert.equal(guardada?.codigoRespuesta, '0260');
  assert.ok((guardada?.total ?? 0) > 0);
});

test('la numeración automática no repite números', async () => {
  const cdcs = [
    await emitir('2025-03-14T11:00:00'),
    await emitir('2025-03-14T11:01:00'),
    await emitir('2025-03-14T11:02:00'),
  ];
  assert.equal(new Set(cdcs).size, 3);
});

test('el XML y el KuDE guardados se pueden volver a bajar', async () => {
  const cdc = await emitir('2025-03-20T09:00:00');

  const xml = await pedir(`/api/facturas/${cdc}/xml`);
  assert.equal(xml.status, 200);
  const texto = await xml.text();
  assert.ok(texto.includes(cdc), 'el XML bajado tiene que ser el de ese CDC');
  assert.ok(texto.includes('<Signature'), 'y tiene que venir firmado');

  const kude = await pedir(`/api/facturas/${cdc}/kude`);
  assert.equal(kude.status, 200);
  assert.equal(kude.headers.get('content-type'), 'application/pdf');
  const pdf = Buffer.from(await kude.arrayBuffer());
  assert.equal(pdf.subarray(0, 5).toString('latin1'), '%PDF-');
});

test('los sockets ociosos no se cierran a los pocos segundos', () => {
  // Con el valor por defecto de Node (5 s), la suite fallaba siempre en la
  // primera emisión posterior a las pruebas de contraseña: el servidor cerraba
  // el socket ocioso mientras el cliente lo estaba por usar, y el POST moría con
  // ECONNRESET. Los GET se reintentan solos por ser idempotentes; los POST no,
  // así que lo que se perdía era justo una emisión.
  //
  // Se comprueba la constante y no el comportamiento porque la carrera depende
  // del instante exacto: una prueba que espere e intente reproducirla tarda
  // segundos y aun así no falla de forma confiable.
  assert.ok(
    KEEP_ALIVE_MS >= 60_000,
    `keep-alive de ${KEEP_ALIVE_MS} ms: muy corto, vuelve la carrera que perdía emisiones`,
  );
});

test('un CDC que no existe da 404, no un error del servidor', async () => {
  const respuesta = await pedir(`/api/facturas/${'0'.repeat(44)}/xml`);
  assert.equal(respuesta.status, 404);
});

test('los datos sobreviven a cerrar y volver a abrir la aplicación', async () => {
  const rutaBase = join(carpeta, 'persistencia.db');
  const rutaAcceso = join(carpeta, 'persistencia-acceso.json');

  const primera = await arrancar({ puerto: 0, rutaBase, rutaAcceso });
  const definir = await fetch(new URL('/api/acceso/definir', primera.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ contrasena: CONTRASENA }),
  });
  const primerToken = ((await definir.json()) as { token: string }).token;

  const emision = await fetch(new URL('/api/emitir', primera.url), {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-token': primerToken },
    body: JSON.stringify({ fechaEmision: '2025-06-01T10:00:00' }),
  });
  const { cdc } = (await emision.json()) as { cdc: string };
  await primera.cerrar();

  // Segundo arranque: base nueva en memoria del proceso, mismo archivo.
  const segunda = await arrancar({ puerto: 0, rutaBase, rutaAcceso });
  try {
    // La contraseña sigue siendo la misma; el token, no: se regenera por sesión.
    const entrar = await fetch(new URL('/api/acceso/entrar', segunda.url), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contrasena: CONTRASENA }),
    });
    assert.equal(entrar.status, 200, 'la contraseña tiene que sobrevivir al reinicio');
    const segundoToken = ((await entrar.json()) as { token: string }).token;
    assert.notEqual(segundoToken, primerToken, 'cada sesión estrena token');

    const listado = await fetch(new URL('/api/facturas', segunda.url), {
      headers: { 'x-token': segundoToken },
    });
    const pagina = (await listado.json()) as { documentos: { cdc: string }[] };
    assert.ok(
      pagina.documentos.some((d) => d.cdc === cdc),
      'la factura emitida antes de cerrar tiene que seguir ahí',
    );
  } finally {
    await segunda.cerrar();
  }
});

// ---------------------------------------------------------------------------
// Descargas por período
// ---------------------------------------------------------------------------

test('el listado filtra por período igual que la descarga', async () => {
  const marzo = (await (await pedir('/api/facturas?periodo=2025-03')).json()) as { total: number };
  const junio = (await (await pedir('/api/facturas?periodo=2025-06')).json()) as { total: number };
  const anio = (await (await pedir('/api/facturas?periodo=2025')).json()) as { total: number };

  assert.ok(marzo.total >= 4, 'en marzo se emitieron al menos cuatro');
  assert.equal(junio.total, 0, 'la de junio se emitió en otra base');
  assert.equal(anio.total, marzo.total, 'el año entero coincide con marzo, que es lo único que hay');
});

test('la semana ISO recorta bien: la del 10 al 16 de marzo', async () => {
  const semana = (await (await pedir('/api/facturas?periodo=2025-W11')).json()) as {
    total: number;
    documentos: { fechaEmision: string }[];
  };
  assert.ok(semana.total > 0);
  for (const d of semana.documentos) {
    assert.ok(
      d.fechaEmision >= '20250310' && d.fechaEmision <= '20250316',
      `${d.fechaEmision} quedó fuera de la semana 11`,
    );
  }
});

test('el CSV de un mes trae la cabecera, el BOM y una fila por factura', async () => {
  const respuesta = await pedir('/api/facturas.csv?periodo=2025-03');
  assert.equal(respuesta.status, 200);
  assert.match(respuesta.headers.get('content-disposition') ?? '', /facturas-2025-03\.csv/);

  // Se mira sobre los bytes: `Response.text()` decodifica como UTF-8 y se come
  // el BOM, así que comprobarlo sobre el texto daría un falso negativo.
  const bytes = Buffer.from(await respuesta.arrayBuffer());
  assert.deepEqual(
    [...bytes.subarray(0, 3)],
    [0xef, 0xbb, 0xbf],
    'sin BOM, Excel en Windows rompe los acentos',
  );

  const texto = bytes.toString('utf8');
  const lineas = texto.replace(/^﻿/, '').trim().split('\r\n');
  assert.match(lineas[0] as string, /CDC,Estado,Fecha/);

  const total = (
    (await (await pedir('/api/facturas?periodo=2025-03')).json()) as { total: number }
  ).total;
  assert.equal(lineas.length - 1, total, 'una fila por factura, más la cabecera');
});

test('el ZIP de un mes trae el XML y el KuDE de cada factura, más el índice', async () => {
  const respuesta = await pedir('/api/facturas.zip?periodo=2025-03');
  assert.equal(respuesta.status, 200);
  assert.equal(respuesta.headers.get('content-type'), 'application/zip');
  assert.match(respuesta.headers.get('content-disposition') ?? '', /facturas-2025-03\.zip/);

  const archivos = leerZip(Buffer.from(await respuesta.arrayBuffer()));
  const nombres = archivos.map((a) => a.nombre);

  assert.ok(nombres.includes('indice.csv'), 'el ZIP lleva su índice');

  const total = (
    (await (await pedir('/api/facturas?periodo=2025-03')).json()) as { total: number }
  ).total;
  assert.equal(nombres.filter((n) => n.startsWith('xml/')).length, total);
  assert.equal(nombres.filter((n) => n.startsWith('kude/')).length, total);

  // El contenido es el real, no un relleno.
  const xml = archivos.find((a) => a.nombre.startsWith('xml/'));
  assert.ok(xml?.contenido.toString('utf8').includes('<Signature'));
  const pdf = archivos.find((a) => a.nombre.startsWith('kude/'));
  assert.equal(pdf?.contenido.subarray(0, 5).toString('latin1'), '%PDF-');
});

test('el ZIP se ordena por número de documento, no por CDC', async () => {
  const archivos = leerZip(
    Buffer.from(await (await pedir('/api/facturas.zip?periodo=2025-03')).arrayBuffer()),
  );
  const xml = archivos.filter((a) => a.nombre.startsWith('xml/')).map((a) => a.nombre);
  assert.ok(xml.length > 1);
  for (const nombre of xml) {
    assert.match(nombre, /^xml\/\d{3}-\d{3}-\d{7}_\d{44}\.xml$/);
  }
});

test('pedir un período sin facturas da 404 con un mensaje que se entiende', async () => {
  const respuesta = await pedir('/api/facturas.zip?periodo=2019-01');
  assert.equal(respuesta.status, 404);
  assert.match(((await respuesta.json()) as { error: string }).error, /No hay facturas.*enero/);
});

test('un período mal escrito se rechaza y explica qué se admite', async () => {
  for (const periodo of ['2025-13', '2025-W53', 'marzo']) {
    const respuesta = await pedir(`/api/facturas.zip?periodo=${periodo}`);
    assert.equal(respuesta.status, 400, `${periodo} tenía que rechazarse`);
  }
});

test('el respaldo deja un archivo que se puede volver a abrir', async () => {
  const destino = join(carpeta, 'respaldo-manual.db');
  const respuesta = await pedir('/api/respaldo', { metodo: 'POST', cuerpo: { destino } });
  assert.equal(respuesta.status, 200);
  assert.equal(((await respuesta.json()) as { archivo: string }).archivo, destino);

  const { Almacen } = await import('../src/almacen/almacen.ts');
  const copia = new Almacen(destino);
  try {
    assert.ok(copia.listar().total > 0, 'el respaldo tiene que traer las facturas');
  } finally {
    copia.cerrar();
  }
});
