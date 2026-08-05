/**
 * Persistencia y máquina de estados de los documentos emitidos.
 *
 * Sin esto no hay reenvío, ni auditoría, ni forma de saber qué pasó con un
 * documento. Usa **`node:sqlite`**, incluido en Node 22: cero dependencias.
 *
 * Estados y transiciones permitidas:
 *
 *   generado ──firmar──▶ firmado ──enviar──▶ enviado
 *                                    │
 *                     ┌──────────────┼──────────────┐
 *                     ▼              ▼              ▼
 *                 aprobado       rechazado    (reintento → enviado)
 *                     │
 *                 cancelar
 *                     ▼
 *                 cancelado
 *
 * Un rechazado puede volver a `firmado` si se corrige. El manual (§6) permite
 * **reutilizar el mismo CDC** cuando la corrección no altera ninguno de los
 * campos que lo componen; si los altera, hay que generar uno nuevo. Eso lo
 * decide `puedeReutilizarCDC`.
 */

import { DatabaseSync } from 'node:sqlite';

import { desglosarCDC } from '../core/cdc.ts';

export type EstadoDocumento =
  | 'generado'
  | 'firmado'
  | 'enviado'
  | 'aprobado'
  | 'rechazado'
  | 'cancelado';

/** Transiciones admitidas. Cualquier otra es un error de programa, no de datos. */
const TRANSICIONES: Record<EstadoDocumento, readonly EstadoDocumento[]> = {
  generado: ['firmado'],
  firmado: ['enviado'],
  enviado: ['aprobado', 'rechazado'],
  aprobado: ['cancelado'],
  // Se corrige y se vuelve a firmar; o se reintenta el envío tal cual.
  rechazado: ['firmado', 'enviado'],
  cancelado: [],
};

export interface RegistroDocumento {
  readonly cdc: string;
  readonly estado: EstadoDocumento;
  readonly establecimiento: string;
  readonly puntoExpedicion: string;
  readonly numeroDocumento: string;
  readonly xml: string;
  readonly codigoRespuesta: string | null;
  readonly mensajeRespuesta: string | null;
  readonly protocoloAutorizacion: string | null;
  readonly intentos: number;
  readonly creadoEn: string;
  readonly actualizadoEn: string;
  /** Tipo de documento (C002), tal como viene en el CDC: `01` factura. */
  readonly tipoDocumento: string | null;
  /** Fecha de emisión en AAAAMMDD, como la trae el CDC. */
  readonly fechaEmision: string | null;
  readonly rucReceptor: string | null;
  readonly nombreReceptor: string | null;
  readonly total: number | null;
  readonly moneda: string | null;
}

/** Datos que no salen del CDC y hay que sacar de la factura para poder buscar. */
export interface DatosBusqueda {
  readonly rucReceptor?: string;
  readonly nombreReceptor?: string;
  readonly total?: number;
  readonly moneda?: string;
}

const ESQUEMA = `
CREATE TABLE IF NOT EXISTS documentos (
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

-- Un mismo número no puede repetirse dentro del punto de expedición: es lo que
-- impide que dos emisiones concurrentes generen documentos duplicados.
CREATE UNIQUE INDEX IF NOT EXISTS ix_numeracion
  ON documentos (establecimiento, punto_expedicion, numero_documento);

CREATE INDEX IF NOT EXISTS ix_estado ON documentos (estado);

-- Contador de numeración por punto de expedición.
CREATE TABLE IF NOT EXISTS numeracion (
  establecimiento  TEXT NOT NULL,
  punto_expedicion TEXT NOT NULL,
  ultimo           INTEGER NOT NULL,
  PRIMARY KEY (establecimiento, punto_expedicion)
);
`;

/**
 * Versión del esquema, guardada en `PRAGMA user_version`.
 *
 * Para cambiar el esquema: subir este número de a uno y agregar la sentencia
 * correspondiente en `MIGRACIONES`. Una base vieja se pone al día sola al abrirla,
 * sin perder lo que ya tiene.
 */
const VERSION_ESQUEMA = 2;

/** Cada entrada lleva el esquema de la versión anterior a la de su clave. */
const MIGRACIONES: Readonly<Record<number, string>> = {
  // v2: columnas por las que se busca en el historial. El XML las tiene todas,
  // pero buscar dentro de un TEXT de 20 KB por fila no escala.
  2: `
    ALTER TABLE documentos ADD COLUMN tipo_documento  TEXT;
    ALTER TABLE documentos ADD COLUMN fecha_emision   TEXT;
    ALTER TABLE documentos ADD COLUMN ruc_receptor    TEXT;
    ALTER TABLE documentos ADD COLUMN nombre_receptor TEXT;
    ALTER TABLE documentos ADD COLUMN total           REAL;
    ALTER TABLE documentos ADD COLUMN moneda          TEXT;

    -- El KuDE se guarda tal como se emitió en vez de regenerarlo al reimprimir:
    -- es la representación gráfica de *ese* documento, y si mañana cambia el
    -- generador, una reimpresión no puede salir distinta del papel que se dio.
    ALTER TABLE documentos ADD COLUMN kude BLOB;

    -- Estos dos son tramos del CDC (§10.1), así que las filas ya guardadas se
    -- rellenan sin volver a leer el XML: tipo 1-2, fecha 26-33.
    UPDATE documentos
       SET tipo_documento = substr(cdc, 1, 2),
           fecha_emision  = substr(cdc, 26, 8);

    -- El resto (receptor, total, moneda) sólo está en el XML: las filas viejas
    -- quedan en NULL a propósito. No se inventa lo que no se guardó.

    CREATE INDEX IF NOT EXISTS ix_fecha ON documentos (fecha_emision);
  `,
};

interface FilaDocumento {
  cdc: string;
  estado: string;
  establecimiento: string;
  punto_expedicion: string;
  numero_documento: string;
  xml: string;
  codigo_respuesta: string | null;
  mensaje_respuesta: string | null;
  protocolo_autorizacion: string | null;
  intentos: number;
  creado_en: string;
  actualizado_en: string;
  tipo_documento: string | null;
  fecha_emision: string | null;
  ruc_receptor: string | null;
  nombre_receptor: string | null;
  total: number | null;
  moneda: string | null;
}

function aRegistro(fila: FilaDocumento): RegistroDocumento {
  return {
    cdc: fila.cdc,
    estado: fila.estado as EstadoDocumento,
    establecimiento: fila.establecimiento,
    puntoExpedicion: fila.punto_expedicion,
    numeroDocumento: fila.numero_documento,
    xml: fila.xml,
    codigoRespuesta: fila.codigo_respuesta,
    mensajeRespuesta: fila.mensaje_respuesta,
    protocoloAutorizacion: fila.protocolo_autorizacion,
    intentos: fila.intentos,
    creadoEn: fila.creado_en,
    actualizadoEn: fila.actualizado_en,
    tipoDocumento: fila.tipo_documento,
    fechaEmision: fila.fecha_emision,
    rucReceptor: fila.ruc_receptor,
    nombreReceptor: fila.nombre_receptor,
    total: fila.total,
    moneda: fila.moneda,
  };
}

/**
 * Columnas que se leen al armar un `RegistroDocumento`.
 *
 * Se enumeran en vez de usar `SELECT *` para dejar afuera `kude`: es un PDF de
 * unos 15 KB y no tiene por qué viajar en cada listado.
 */
const COLUMNAS = `cdc, estado, establecimiento, punto_expedicion, numero_documento, xml,
  codigo_respuesta, mensaje_respuesta, protocolo_autorizacion, intentos, creado_en,
  actualizado_en, tipo_documento, fecha_emision, ruc_receptor, nombre_receptor, total, moneda`;

/** Acepta `2025-03-14` o `20250314` y devuelve el formato del CDC. */
function aFechaCDC(fecha: string): string {
  return fecha.replace(/-/g, '');
}

export class Almacen {
  readonly #db: DatabaseSync;

  /** `:memory:` para pruebas; una ruta de archivo para uso real. */
  constructor(ruta = ':memory:') {
    this.#db = new DatabaseSync(ruta);
    this.#db.exec('PRAGMA journal_mode = WAL');
    this.#db.exec('PRAGMA foreign_keys = ON');
    this.#db.exec(ESQUEMA);
    this.#migrar();
  }

  /**
   * Lleva la base a `VERSION_ESQUEMA` aplicando las migraciones que falten.
   *
   * Cada migración va en su propia transacción: si una falla, la base queda en la
   * versión anterior, coherente, y el error se propaga. Peor que no migrar es
   * migrar a medias.
   */
  #migrar(): void {
    const fila = this.#db.prepare('PRAGMA user_version').get() as unknown as {
      user_version: number;
    };
    // `ESQUEMA` acaba de crear la forma de la versión 1, así que una base en 0
    // —recién creada, o hecha antes de que existiera el versionado— ya es una v1.
    let version = Math.max(fila.user_version, 1);

    while (version < VERSION_ESQUEMA) {
      const siguiente = version + 1;
      const migracion = MIGRACIONES[siguiente];
      if (migracion === undefined) {
        throw new Error(`Falta la migración a la versión ${siguiente} del esquema.`);
      }

      this.#db.exec('BEGIN IMMEDIATE');
      try {
        this.#db.exec(migracion);
        // El pragma no admite parámetros; el valor es un entero de esta constante.
        this.#db.exec(`PRAGMA user_version = ${siguiente}`);
        this.#db.exec('COMMIT');
      } catch (error) {
        this.#db.exec('ROLLBACK');
        throw error;
      }
      version = siguiente;
    }
  }

  cerrar(): void {
    this.#db.close();
  }

  /**
   * Copia la base a otro archivo con `VACUUM INTO`, que es parte de SQLite.
   *
   * Sirve con la base abierta y en WAL: SQLite arma una copia consistente y
   * compactada. El destino no puede existir.
   */
  respaldar(destino: string): void {
    this.#db.prepare('VACUUM INTO ?').run(destino);
  }

  /**
   * Reserva el siguiente número de documento para un punto de expedición.
   *
   * Va dentro de una transacción **inmediata**: dos procesos que reserven a la
   * vez no pueden obtener el mismo número. Sin esto, un contador en memoria
   * produce duplicados y el SIFEN los rechaza.
   */
  reservarNumero(establecimiento: string, puntoExpedicion: string): string {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db
        .prepare(
          `INSERT INTO numeracion (establecimiento, punto_expedicion, ultimo)
           VALUES (?, ?, 0) ON CONFLICT DO NOTHING`,
        )
        .run(establecimiento, puntoExpedicion);

      this.#db
        .prepare(
          `UPDATE numeracion SET ultimo = ultimo + 1
           WHERE establecimiento = ? AND punto_expedicion = ?`,
        )
        .run(establecimiento, puntoExpedicion);

      const fila = this.#db
        .prepare(
          `SELECT ultimo FROM numeracion WHERE establecimiento = ? AND punto_expedicion = ?`,
        )
        .get(establecimiento, puntoExpedicion) as unknown as { ultimo: number } | undefined;

      this.#db.exec('COMMIT');

      const siguiente = fila?.ultimo ?? 1;
      if (siguiente > 9_999_999) {
        throw new Error(
          `El punto ${establecimiento}-${puntoExpedicion} agotó la numeración (dNumDoc admite 7 dígitos). Corresponde usar serie.`,
        );
      }
      return String(siguiente).padStart(7, '0');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  /**
   * Registra un documento recién generado.
   *
   * El tipo y la fecha salen del CDC, que ya los trae. `datos` es sólo para lo
   * que no está ahí: receptor, total y moneda.
   */
  registrar(
    cdc: string,
    xml: string,
    datos: DatosBusqueda = {},
    momento = new Date().toISOString(),
  ): RegistroDocumento {
    const partes = desglosarCDC(cdc);
    this.#db
      .prepare(
        `INSERT INTO documentos
           (cdc, estado, establecimiento, punto_expedicion, numero_documento, xml,
            intentos, creado_en, actualizado_en,
            tipo_documento, fecha_emision, ruc_receptor, nombre_receptor, total, moneda)
         VALUES (?, 'generado', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        cdc,
        partes.establecimiento,
        partes.puntoExpedicion,
        partes.numeroDocumento,
        xml,
        momento,
        momento,
        partes.tipoDocumento,
        partes.fechaEmision,
        datos.rucReceptor ?? null,
        datos.nombreReceptor ?? null,
        datos.total ?? null,
        datos.moneda ?? null,
      );
    return this.obtener(cdc) as RegistroDocumento;
  }

  /**
   * Historial con los filtros de la pantalla de facturas.
   *
   * Devuelve la página pedida y además el total de coincidencias, que es lo que
   * necesita el paginador para saber cuántas páginas hay.
   */
  listar(
    filtros: {
      buscar?: string;
      estado?: EstadoDocumento;
      desde?: string;
      hasta?: string;
      pagina?: number;
      porPagina?: number;
    } = {},
  ): { documentos: RegistroDocumento[]; total: number; pagina: number; porPagina: number } {
    const condiciones: string[] = [];
    const parametros: (string | number)[] = [];

    const buscar = filtros.buscar?.trim();
    if (buscar !== undefined && buscar !== '') {
      condiciones.push(
        '(cdc LIKE ? OR ruc_receptor LIKE ? OR nombre_receptor LIKE ? OR numero_documento LIKE ?)',
      );
      const patron = `%${buscar}%`;
      parametros.push(patron, patron, patron, patron);
    }
    if (filtros.estado !== undefined) {
      condiciones.push('estado = ?');
      parametros.push(filtros.estado);
    }
    // Las fechas se comparan como texto AAAAMMDD, que ordena igual que la fecha.
    if (filtros.desde !== undefined && filtros.desde !== '') {
      condiciones.push('fecha_emision >= ?');
      parametros.push(aFechaCDC(filtros.desde));
    }
    if (filtros.hasta !== undefined && filtros.hasta !== '') {
      condiciones.push('fecha_emision <= ?');
      parametros.push(aFechaCDC(filtros.hasta));
    }

    const donde = condiciones.length === 0 ? '' : `WHERE ${condiciones.join(' AND ')}`;

    const { total } = this.#db
      .prepare(`SELECT COUNT(*) AS total FROM documentos ${donde}`)
      .get(...parametros) as unknown as { total: number };

    const porPagina = Math.min(Math.max(filtros.porPagina ?? 50, 1), 500);
    const pagina = Math.max(filtros.pagina ?? 1, 1);

    const filas = this.#db
      .prepare(
        `SELECT ${COLUMNAS} FROM documentos ${donde}
         ORDER BY creado_en DESC, cdc DESC
         LIMIT ? OFFSET ?`,
      )
      .all(...parametros, porPagina, (pagina - 1) * porPagina) as unknown as FilaDocumento[];

    return { documentos: filas.map(aRegistro), total, pagina, porPagina };
  }

  /** Conteo por estado y monto acumulado, para la cabecera del historial. */
  estadisticas(): { porEstado: Record<string, number>; documentos: number; montoTotal: number } {
    const filas = this.#db
      .prepare('SELECT estado, COUNT(*) AS cantidad FROM documentos GROUP BY estado')
      .all() as unknown as { estado: string; cantidad: number }[];

    // Sólo se suman los aprobados: un rechazado no facturó nada.
    const { monto } = this.#db
      .prepare(`SELECT COALESCE(SUM(total), 0) AS monto FROM documentos WHERE estado = 'aprobado'`)
      .get() as unknown as { monto: number };

    return {
      porEstado: Object.fromEntries(filas.map((f) => [f.estado, f.cantidad])),
      documentos: filas.reduce((suma, f) => suma + f.cantidad, 0),
      montoTotal: monto,
    };
  }

  obtener(cdc: string): RegistroDocumento | undefined {
    const fila = this.#db
      .prepare(`SELECT ${COLUMNAS} FROM documentos WHERE cdc = ?`)
      .get(cdc) as unknown as FilaDocumento | undefined;
    return fila === undefined ? undefined : aRegistro(fila);
  }

  listarPorEstado(estado: EstadoDocumento): RegistroDocumento[] {
    const filas = this.#db
      .prepare(`SELECT ${COLUMNAS} FROM documentos WHERE estado = ? ORDER BY creado_en`)
      .all(estado) as unknown as FilaDocumento[];
    return filas.map(aRegistro);
  }

  /** Guarda la representación gráfica emitida, para poder reimprimirla igual. */
  guardarKuDE(cdc: string, pdf: Uint8Array): void {
    const cambios = this.#db
      .prepare('UPDATE documentos SET kude = ? WHERE cdc = ?')
      .run(pdf, cdc);
    if (cambios.changes === 0) throw new Error(`No hay ningún documento con CDC ${cdc}.`);
  }

  /** `undefined` si el documento no existe o si se guardó sin KuDE. */
  obtenerKuDE(cdc: string): Uint8Array | undefined {
    const fila = this.#db.prepare('SELECT kude FROM documentos WHERE cdc = ?').get(cdc) as unknown as
      | { kude: Uint8Array | null }
      | undefined;
    return fila?.kude ?? undefined;
  }

  /** Aplica una transición comprobando que esté permitida. */
  transicionar(
    cdc: string,
    nuevo: EstadoDocumento,
    datos: {
      xml?: string;
      codigo?: string;
      mensaje?: string;
      protocolo?: string;
      sumarIntento?: boolean;
    } = {},
    momento = new Date().toISOString(),
  ): RegistroDocumento {
    const actual = this.obtener(cdc);
    if (actual === undefined) throw new Error(`No hay ningún documento con CDC ${cdc}.`);

    if (!TRANSICIONES[actual.estado].includes(nuevo)) {
      throw new Error(
        `Transición no permitida: ${actual.estado} → ${nuevo} (CDC ${cdc}). ` +
          `Desde "${actual.estado}" sólo se puede pasar a: ${TRANSICIONES[actual.estado].join(', ') || 'ningún estado'}.`,
      );
    }

    this.#db
      .prepare(
        `UPDATE documentos SET
           estado = ?,
           xml = COALESCE(?, xml),
           codigo_respuesta = COALESCE(?, codigo_respuesta),
           mensaje_respuesta = COALESCE(?, mensaje_respuesta),
           protocolo_autorizacion = COALESCE(?, protocolo_autorizacion),
           intentos = intentos + ?,
           actualizado_en = ?
         WHERE cdc = ?`,
      )
      .run(
        nuevo,
        datos.xml ?? null,
        datos.codigo ?? null,
        datos.mensaje ?? null,
        datos.protocolo ?? null,
        datos.sumarIntento === true ? 1 : 0,
        momento,
        cdc,
      );

    return this.obtener(cdc) as RegistroDocumento;
  }
}

/** Campos del CDC. Si cambia alguno, hay que generar un CDC nuevo. */
const CAMPOS_DEL_CDC = [
  'tipoDocumento',
  'rucEmisor',
  'dvRucEmisor',
  'establecimiento',
  'puntoExpedicion',
  'numeroDocumento',
  'tipoContribuyente',
  'fechaEmision',
  'tipoEmision',
  'codigoSeguridad',
] as const;

/**
 * Decide si un DE rechazado se puede reenviar con el mismo CDC.
 *
 * Manual §6: se puede reutilizar mientras la corrección no altere ninguno de los
 * campos que componen el CDC. Comparar los dos CDC alcanza, porque **son** esos
 * campos concatenados.
 */
export function puedeReutilizarCDC(cdcOriginal: string, cdcCorregido: string): boolean {
  const a = desglosarCDC(cdcOriginal);
  const b = desglosarCDC(cdcCorregido);
  return CAMPOS_DEL_CDC.every((campo) => a[campo] === b[campo]);
}
