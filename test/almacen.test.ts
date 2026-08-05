import { test, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { Almacen, puedeReutilizarCDC } from '../src/almacen/almacen.ts';
import { enviarConReintentos } from '../src/almacen/envio.ts';
import { emitirFactura } from '../src/emitir.ts';
import { generarCertificadoDemo } from '../src/firma/cert.ts';
import { crearServidorSimulado, limpiarAlmacen } from '../src/cliente/simulador.ts';
import { generarCDC } from '../src/core/cdc.ts';
import { CSC_DEMO, FACTURA_EJEMPLO, ID_CSC_DEMO } from '../src/ejemplo.ts';

const MATERIAL = generarCertificadoDemo();
const servidor = crearServidorSimulado();
let url = '';
let documento: Awaited<ReturnType<typeof emitirFactura>>;
let almacen: Almacen;

const DATOS_CDC = {
  tipoDocumento: 1,
  rucEmisor: '80000001',
  dvRucEmisor: 0,
  establecimiento: '001',
  puntoExpedicion: '001',
  numeroDocumento: '0000001',
  tipoContribuyente: 2,
  fechaEmision: '2025-03-14',
  tipoEmision: 1,
  codigoSeguridad: '123456789',
} as const;

before(async () => {
  limpiarAlmacen();
  await new Promise<void>((r) => servidor.listen(0, '127.0.0.1', r));
  url = `http://127.0.0.1:${(servidor.address() as AddressInfo).port}/`;
  documento = await emitirFactura(FACTURA_EJEMPLO, {
    material: MATERIAL,
    csc: CSC_DEMO,
    idCSC: ID_CSC_DEMO,
  });
});

after(() => servidor.close());

beforeEach(() => {
  almacen = new Almacen(':memory:');
});

test('la numeración es correlativa y con siete dígitos', () => {
  assert.equal(almacen.reservarNumero('001', '001'), '0000001');
  assert.equal(almacen.reservarNumero('001', '001'), '0000002');
  // Cada punto de expedición lleva su propio contador.
  assert.equal(almacen.reservarNumero('001', '002'), '0000001');
  assert.equal(almacen.reservarNumero('002', '001'), '0000001');
});

test('cien reservas seguidas no repiten ni saltan números', () => {
  const numeros = Array.from({ length: 100 }, () => almacen.reservarNumero('001', '001'));
  assert.equal(new Set(numeros).size, 100);
  assert.equal(numeros.at(-1), '0000100');
});

test('el índice único impide dos documentos con el mismo número', () => {
  const cdc = generarCDC(DATOS_CDC);
  almacen.registrar(cdc, '<rDE/>');
  // Mismo establecimiento, punto y número, pero otro código de seguridad: es
  // otro CDC y aun así no puede convivir con el primero.
  const gemelo = generarCDC({ ...DATOS_CDC, codigoSeguridad: '987654321' });
  assert.notEqual(gemelo, cdc);
  assert.throws(() => almacen.registrar(gemelo, '<rDE/>'), /UNIQUE|constraint/i);
});

test('el ciclo de vida completo respeta las transiciones', () => {
  const cdc = generarCDC(DATOS_CDC);
  assert.equal(almacen.registrar(cdc, '<rDE/>').estado, 'generado');
  assert.equal(almacen.transicionar(cdc, 'firmado').estado, 'firmado');
  assert.equal(almacen.transicionar(cdc, 'enviado').estado, 'enviado');
  assert.equal(almacen.transicionar(cdc, 'aprobado', { protocolo: '1234567890' }).estado, 'aprobado');
  assert.equal(almacen.transicionar(cdc, 'cancelado').estado, 'cancelado');
  assert.equal(almacen.obtener(cdc)?.protocoloAutorizacion, '1234567890');
});

test('una transición imposible falla con un mensaje que dice qué se podía hacer', () => {
  const cdc = generarCDC(DATOS_CDC);
  almacen.registrar(cdc, '<rDE/>');
  assert.throws(() => almacen.transicionar(cdc, 'aprobado'), /generado → aprobado/);
  assert.throws(() => almacen.transicionar(cdc, 'aprobado'), /sólo se puede pasar a: firmado/);
});

test('un documento cancelado ya no admite transiciones', () => {
  const cdc = generarCDC(DATOS_CDC);
  almacen.registrar(cdc, '<rDE/>');
  almacen.transicionar(cdc, 'firmado');
  almacen.transicionar(cdc, 'enviado');
  almacen.transicionar(cdc, 'aprobado');
  almacen.transicionar(cdc, 'cancelado');
  assert.throws(() => almacen.transicionar(cdc, 'enviado'), /ningún estado/);
});

test('un rechazado puede corregirse y volver a firmarse', () => {
  const cdc = generarCDC(DATOS_CDC);
  almacen.registrar(cdc, '<rDE/>');
  almacen.transicionar(cdc, 'firmado');
  almacen.transicionar(cdc, 'enviado');
  almacen.transicionar(cdc, 'rechazado', { codigo: '0100', mensaje: 'Fallo de schema' });

  const corregido = almacen.transicionar(cdc, 'firmado', { xml: '<rDE corregido="1"/>' });
  assert.equal(corregido.estado, 'firmado');
  assert.equal(corregido.xml, '<rDE corregido="1"/>');
  // El código del rechazo anterior queda para auditoría.
  assert.equal(corregido.codigoRespuesta, '0100');
});

test('se puede reutilizar el CDC si la corrección no toca sus campos (§6)', () => {
  const original = generarCDC(DATOS_CDC);
  // Corregir el nombre del receptor no altera ningún campo del CDC.
  assert.equal(puedeReutilizarCDC(original, original), true);

  // Cambiar el número de documento sí lo altera.
  const otroNumero = generarCDC({ ...DATOS_CDC, numeroDocumento: '0000002' });
  assert.equal(puedeReutilizarCDC(original, otroNumero), false);

  // Cambiar la fecha de emisión también.
  const otraFecha = generarCDC({ ...DATOS_CDC, fechaEmision: '2025-03-15' });
  assert.equal(puedeReutilizarCDC(original, otraFecha), false);
});

test('listarPorEstado devuelve sólo los de ese estado', () => {
  const a = generarCDC(DATOS_CDC);
  const b = generarCDC({ ...DATOS_CDC, numeroDocumento: '0000002' });
  almacen.registrar(a, '<rDE/>');
  almacen.registrar(b, '<rDE/>');
  almacen.transicionar(a, 'firmado');

  assert.deepEqual(
    almacen.listarPorEstado('firmado').map((d) => d.cdc),
    [a],
  );
  assert.deepEqual(
    almacen.listarPorEstado('generado').map((d) => d.cdc),
    [b],
  );
});

test('el envío persiste el resultado y deja el documento aprobado', async () => {
  almacen.registrar(documento.cdc, documento.xml);
  almacen.transicionar(documento.cdc, 'firmado');

  const resultado = await enviarConReintentos(almacen, documento.cdc, { url });

  assert.equal(resultado.respuesta.codigo, '0260');
  assert.equal(resultado.registro.estado, 'aprobado');
  assert.equal(resultado.registro.codigoRespuesta, '0260');
  assert.equal(resultado.registro.intentos, 1);
  assert.match(resultado.registro.protocoloAutorizacion ?? '', /^\d{10}$/);
});

test('un rechazo definitivo no se reintenta', async () => {
  const roto = documento.xml.replace('<iTiDE>1</iTiDE>', '<iTiDE>3</iTiDE>');
  const cdc = generarCDC({ ...DATOS_CDC, numeroDocumento: '0000009' });
  almacen.registrar(cdc, roto);
  almacen.transicionar(cdc, 'firmado');

  const esperas: number[] = [];
  const resultado = await enviarConReintentos(
    almacen,
    cdc,
    { url },
    {
      intentosMaximos: 5,
      dormir: async (ms) => {
        esperas.push(ms);
      },
    },
  );

  assert.equal(resultado.respuesta.codigo, '0100');
  assert.equal(resultado.registro.estado, 'rechazado');
  // Un fallo de esquema no mejora reintentando: un solo intento.
  assert.equal(resultado.intentos, 1);
  assert.deepEqual(esperas, []);
});

test('un fallo de red se reintenta con espera creciente', async () => {
  const cdc = generarCDC({ ...DATOS_CDC, numeroDocumento: '0000010' });
  almacen.registrar(cdc, documento.xml);
  almacen.transicionar(cdc, 'firmado');

  const esperas: number[] = [];
  await assert.rejects(
    () =>
      enviarConReintentos(
        almacen,
        cdc,
        // Puerto donde no hay nadie escuchando.
        { url: 'http://127.0.0.1:1/', timeoutMs: 200 },
        {
          intentosMaximos: 4,
          esperaInicialMs: 100,
          esperaMaximaMs: 300,
          dormir: async (ms) => {
            esperas.push(ms);
          },
        },
      ),
    /tras 4 intentos/,
  );

  // Backoff exponencial con tope: 100, 200, 300.
  assert.deepEqual(esperas, [100, 200, 300]);
  assert.equal(almacen.obtener(cdc)?.intentos, 4);
});

test('no se envía un documento que no esté firmado', async () => {
  const cdc = generarCDC({ ...DATOS_CDC, numeroDocumento: '0000011' });
  almacen.registrar(cdc, documento.xml);
  await assert.rejects(() => enviarConReintentos(almacen, cdc, { url }), /sólo se envía firmado/);
});

// ---------------------------------------------------------------------------
// Migración de esquema, historial y respaldo
// ---------------------------------------------------------------------------

/** Esquema tal cual era en la versión 1, para poder migrarlo de verdad. */
const ESQUEMA_V1 = `
CREATE TABLE documentos (
  cdc                    TEXT PRIMARY KEY,
  estado                 TEXT NOT NULL,
  establecimiento        TEXT NOT NULL,
  punto_expedicion       TEXT NOT NULL,
  numero_documento       TEXT NOT NULL,
  xml                    TEXT NOT NULL,
  codigo_respuesta       TEXT,
  mensaje_respuesta      TEXT,
  protocolo_autorizacion TEXT,
  intentos               INTEGER NOT NULL DEFAULT 0,
  creado_en              TEXT NOT NULL,
  actualizado_en         TEXT NOT NULL
);
CREATE UNIQUE INDEX ix_numeracion ON documentos (establecimiento, punto_expedicion, numero_documento);
CREATE INDEX ix_estado ON documentos (estado);
CREATE TABLE numeracion (
  establecimiento  TEXT NOT NULL,
  punto_expedicion TEXT NOT NULL,
  ultimo           INTEGER NOT NULL,
  PRIMARY KEY (establecimiento, punto_expedicion)
);
`;

/** Carpeta temporal propia por prueba; las bases en archivo no pueden compartirse. */
function carpetaTemporal(): string {
  return mkdtempSync(join(tmpdir(), 'facturapy-'));
}

test('una base de la versión 1 se migra sin perder datos', () => {
  const carpeta = carpetaTemporal();
  const ruta = join(carpeta, 'v1.db');
  const cdc = generarCDC(DATOS_CDC);

  // Base tal como la dejaba la versión anterior: sin columnas de búsqueda y con
  // user_version en 0, que es lo que había antes de que existiera el versionado.
  const vieja = new DatabaseSync(ruta);
  vieja.exec(ESQUEMA_V1);
  vieja
    .prepare(
      `INSERT INTO documentos
         (cdc, estado, establecimiento, punto_expedicion, numero_documento, xml,
          intentos, creado_en, actualizado_en)
       VALUES (?, 'aprobado', '001', '001', '0000001', '<rDE/>', 1, ?, ?)`,
    )
    .run(cdc, '2025-03-14T10:00:00.000Z', '2025-03-14T10:00:00.000Z');
  assert.equal(
    (vieja.prepare('PRAGMA user_version').get() as unknown as { user_version: number })
      .user_version,
    0,
  );
  vieja.close();

  const migrado = new Almacen(ruta);
  try {
    const registro = migrado.obtener(cdc);
    assert.notEqual(registro, undefined, 'la fila anterior tiene que sobrevivir');
    assert.equal(registro?.estado, 'aprobado');
    assert.equal(registro?.intentos, 1);

    // El tipo y la fecha se rellenan desde el propio CDC, sin releer el XML.
    assert.equal(registro?.tipoDocumento, '01');
    assert.equal(registro?.fechaEmision, '20250314');

    // Lo que sólo estaba en el XML no se inventa.
    assert.equal(registro?.rucReceptor, null);
    assert.equal(registro?.total, null);
  } finally {
    migrado.cerrar();
    rmSync(carpeta, { recursive: true, force: true });
  }
});

test('la migración es idempotente: abrir dos veces no rompe nada', () => {
  const carpeta = carpetaTemporal();
  const ruta = join(carpeta, 'dos-veces.db');
  const cdc = generarCDC(DATOS_CDC);

  const primera = new Almacen(ruta);
  primera.registrar(cdc, '<rDE/>', { rucReceptor: '80000002', total: 7_750_000 });
  primera.cerrar();

  // Segunda apertura: ya está en la última versión, no debe volver a migrar.
  const segunda = new Almacen(ruta);
  try {
    assert.equal(segunda.obtener(cdc)?.rucReceptor, '80000002');
    assert.equal(segunda.obtener(cdc)?.total, 7_750_000);
  } finally {
    segunda.cerrar();
    rmSync(carpeta, { recursive: true, force: true });
  }
});

test('registrar guarda los datos de búsqueda y el tipo y la fecha del CDC', () => {
  const cdc = generarCDC(DATOS_CDC);
  const registro = almacen.registrar(cdc, '<rDE/>', {
    rucReceptor: '80000002',
    nombreReceptor: 'Cliente de Prueba SA',
    total: 7_750_000,
    moneda: 'PYG',
  });

  assert.equal(registro.rucReceptor, '80000002');
  assert.equal(registro.nombreReceptor, 'Cliente de Prueba SA');
  assert.equal(registro.total, 7_750_000);
  assert.equal(registro.moneda, 'PYG');
  assert.equal(registro.tipoDocumento, '01');
  assert.equal(registro.fechaEmision, '20250314');
});

/** Tres documentos en dos fechas y con dos receptores, para filtrar sobre algo. */
function sembrar(destino: Almacen): { marzo14: string; marzo15: string; abril: string } {
  const marzo14 = generarCDC(DATOS_CDC);
  const marzo15 = generarCDC({
    ...DATOS_CDC,
    numeroDocumento: '0000002',
    fechaEmision: '2025-03-15',
  });
  const abril = generarCDC({
    ...DATOS_CDC,
    numeroDocumento: '0000003',
    fechaEmision: '2025-04-01',
  });

  destino.registrar(
    marzo14,
    '<rDE/>',
    { rucReceptor: '80000002', nombreReceptor: 'Cliente Uno SA', total: 1_000_000, moneda: 'PYG' },
    '2025-03-14T10:00:00.000Z',
  );
  destino.registrar(
    marzo15,
    '<rDE/>',
    { rucReceptor: '80000003', nombreReceptor: 'Cliente Dos SRL', total: 2_000_000, moneda: 'PYG' },
    '2025-03-15T10:00:00.000Z',
  );
  destino.registrar(
    abril,
    '<rDE/>',
    { rucReceptor: '80000002', nombreReceptor: 'Cliente Uno SA', total: 4_000_000, moneda: 'PYG' },
    '2025-04-01T10:00:00.000Z',
  );
  return { marzo14, marzo15, abril };
}

test('listar sin filtros devuelve todo, del más nuevo al más viejo', () => {
  const { marzo14, marzo15, abril } = sembrar(almacen);
  const pagina = almacen.listar();

  assert.equal(pagina.total, 3);
  assert.deepEqual(
    pagina.documentos.map((d) => d.cdc),
    [abril, marzo15, marzo14],
  );
});

test('listar filtra por texto en CDC, RUC y nombre del receptor', () => {
  const { marzo14, abril } = sembrar(almacen);

  // Por RUC: dos de los tres documentos son del mismo cliente.
  assert.deepEqual(
    almacen.listar({ buscar: '80000003' }).documentos.map((d) => d.nombreReceptor),
    ['Cliente Dos SRL'],
  );

  // Por nombre, parcial y sin importar el resto de la fila.
  assert.equal(almacen.listar({ buscar: 'Cliente Uno' }).total, 2);

  // Por CDC completo.
  assert.deepEqual(
    almacen.listar({ buscar: marzo14 }).documentos.map((d) => d.cdc),
    [marzo14],
  );

  // Por número de documento. Ojo: es un solo buscador sobre varias columnas, así
  // que "0000003" cae tanto en el número del de abril como dentro del RUC
  // 80000003 del de marzo. Se busca por todas o no sirve de nada; lo que no
  // puede pasar es que el que se busca quede afuera.
  const porNumero = almacen.listar({ buscar: '0000003' }).documentos.map((d) => d.cdc);
  assert.ok(porNumero.includes(abril), 'el documento 0000003 tiene que aparecer');
  assert.deepEqual(
    almacen.listar({ buscar: '0000003', estado: 'generado', desde: '2025-04-01' }).documentos.map(
      (d) => d.cdc,
    ),
    [abril],
    'combinando con la fecha se llega a uno solo',
  );

  // Algo que no está no devuelve nada.
  assert.equal(almacen.listar({ buscar: 'no existe' }).total, 0);
});

test('listar filtra por estado y por rango de fechas', () => {
  const { marzo14, marzo15, abril } = sembrar(almacen);
  almacen.transicionar(marzo14, 'firmado');

  assert.deepEqual(
    almacen.listar({ estado: 'firmado' }).documentos.map((d) => d.cdc),
    [marzo14],
  );
  assert.equal(almacen.listar({ estado: 'generado' }).total, 2);

  // El rango incluye los dos extremos.
  assert.deepEqual(
    almacen.listar({ desde: '2025-03-14', hasta: '2025-03-15' }).documentos.map((d) => d.cdc),
    [marzo15, marzo14],
  );
  assert.deepEqual(
    almacen.listar({ desde: '2025-03-16' }).documentos.map((d) => d.cdc),
    [abril],
  );
  assert.deepEqual(
    almacen.listar({ hasta: '2025-03-14' }).documentos.map((d) => d.cdc),
    [marzo14],
  );

  // Admite también el formato del CDC, sin guiones.
  assert.equal(almacen.listar({ desde: '20250401' }).total, 1);

  // Los filtros se combinan.
  assert.equal(almacen.listar({ estado: 'generado', hasta: '2025-03-15' }).total, 1);
});

test('listar pagina y el total refleja todas las coincidencias, no la página', () => {
  const { marzo15, abril } = sembrar(almacen);

  const primera = almacen.listar({ pagina: 1, porPagina: 2 });
  assert.equal(primera.total, 3, 'el total es el de la consulta entera');
  assert.deepEqual(
    primera.documentos.map((d) => d.cdc),
    [abril, marzo15],
  );

  const segunda = almacen.listar({ pagina: 2, porPagina: 2 });
  assert.equal(segunda.documentos.length, 1);
  assert.equal(segunda.total, 3);

  // Una página más allá del final devuelve vacío, no un error.
  assert.deepEqual(almacen.listar({ pagina: 9, porPagina: 2 }).documentos, []);
});

test('estadisticas cuenta por estado y suma sólo lo aprobado', () => {
  const { marzo14, marzo15 } = sembrar(almacen);
  almacen.transicionar(marzo14, 'firmado');
  almacen.transicionar(marzo14, 'enviado');
  almacen.transicionar(marzo14, 'aprobado');
  almacen.transicionar(marzo15, 'firmado');

  const resumen = almacen.estadisticas();
  assert.equal(resumen.documentos, 3);
  assert.deepEqual(resumen.porEstado, { aprobado: 1, firmado: 1, generado: 1 });

  // Sólo el aprobado suma: un generado o un rechazado no facturó nada.
  assert.equal(resumen.montoTotal, 1_000_000);
});

test('el respaldo es una base completa que se puede volver a abrir', () => {
  const carpeta = carpetaTemporal();
  const original = new Almacen(join(carpeta, 'original.db'));
  const destino = join(carpeta, 'respaldo.db');

  try {
    const { abril } = sembrar(original);
    original.respaldar(destino);

    // Se sigue escribiendo en la original: la copia no debe verlo.
    original.registrar(
      generarCDC({ ...DATOS_CDC, numeroDocumento: '0000004' }),
      '<rDE/>',
      {},
      '2025-05-01T10:00:00.000Z',
    );

    const copia = new Almacen(destino);
    try {
      assert.equal(copia.listar().total, 3, 'la copia trae lo que había al respaldar');
      assert.equal(copia.obtener(abril)?.total, 4_000_000);
      // Y queda usable, no sólo legible.
      assert.equal(copia.reservarNumero('009', '009'), '0000001');
    } finally {
      copia.cerrar();
    }

    assert.equal(original.listar().total, 4, 'la original siguió su camino');
  } finally {
    original.cerrar();
    rmSync(carpeta, { recursive: true, force: true });
  }
});
