import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  calcularDigitoVerificador,
  desglosarCDC,
  generarCDC,
  verificarCDC,
  type DatosCDC,
} from '../src/core/cdc.ts';
import { calcularItem, calcularTotales } from '../src/core/xml.ts';
import type { ItemFactura } from '../src/core/tipos.ts';

/**
 * Pruebas basadas en propiedades, con generador propio.
 *
 * Un caso de ejemplo prueba un punto; una propiedad prueba una afirmación sobre
 * todo el dominio. Acá interesan tres invariantes que tienen que valer para
 * cualquier entrada válida, no sólo para el ejemplo del manual.
 *
 * El generador es un LCG con semilla fija: las corridas son reproducibles, así
 * que un fallo se puede repetir. Son ~25 líneas — no justifica una dependencia.
 */
function generador(semilla: number): () => number {
  let estado = semilla >>> 0;
  return () => {
    // Numerical Recipes: multiplicador y sumando clásicos del LCG de 32 bits.
    estado = (Math.imul(estado, 1664525) + 1013904223) >>> 0;
    return estado / 0x1_0000_0000;
  };
}

const CASOS = 500;

function enteroEntre(azar: () => number, minimo: number, maximo: number): number {
  return minimo + Math.floor(azar() * (maximo - minimo + 1));
}

function datosCDCAleatorios(azar: () => number): DatosCDC {
  const anio = enteroEntre(azar, 2019, 2035);
  const mes = enteroEntre(azar, 1, 12);
  const dia = enteroEntre(azar, 1, 28);
  return {
    tipoDocumento: 1,
    rucEmisor: String(enteroEntre(azar, 1, 99_999_999)),
    dvRucEmisor: enteroEntre(azar, 0, 9),
    establecimiento: String(enteroEntre(azar, 1, 999)),
    puntoExpedicion: String(enteroEntre(azar, 1, 999)),
    numeroDocumento: String(enteroEntre(azar, 1, 9_999_999)),
    tipoContribuyente: enteroEntre(azar, 1, 2) as 1 | 2,
    fechaEmision: `${anio}-${String(mes).padStart(2, '0')}-${String(dia).padStart(2, '0')}`,
    tipoEmision: enteroEntre(azar, 1, 2) as 1 | 2,
    codigoSeguridad: String(enteroEntre(azar, 1, 999_999_999)),
  };
}

test('propiedad: todo CDC generado se verifica a sí mismo', () => {
  const azar = generador(20250314);
  for (let i = 0; i < CASOS; i++) {
    const datos = datosCDCAleatorios(azar);
    const cdc = generarCDC(datos);
    assert.equal(cdc.length, 44, `longitud incorrecta para ${JSON.stringify(datos)}`);
    assert.equal(verificarCDC(cdc), true, `no verifica: ${cdc} de ${JSON.stringify(datos)}`);
  }
});

/**
 * Posiciones del CDC (0-based) cuyo peso en el módulo 11 es exactamente 11.
 *
 * Los pesos son 2..11 cíclicos de derecha a izquierda sobre los 43 primeros
 * caracteres. Un dígito multiplicado por 11 aporta 0 al resto módulo 11, así
 * que **cambiarlo no altera el dígito verificador**: el algoritmo es ciego en
 * esas cuatro posiciones.
 *
 * Contando desde la derecha, el peso es 11 en los índices 9, 19, 29 y 39; sobre
 * un CDC de 44 caracteres eso cae en las posiciones 3, 13, 23 y 33.
 *
 * No es un defecto de esta implementación —reproduce el ejemplo oficial y es el
 * módulo 11 clásico— sino una propiedad del algoritmo. Queda documentado acá y
 * en P2 de docs/PENDIENTE-VERIFICAR.md, porque si algún día aparece la
 * especificación oficial y usa otros pesos, esta prueba lo va a delatar.
 */
const POSICIONES_CIEGAS = new Set([3, 13, 23, 33]);

/** Suma ponderada módulo 11 de los 43 caracteres de la base. */
function restoDe(base: string): number {
  let peso = 2;
  let suma = 0;
  for (let i = base.length - 1; i >= 0; i--) {
    suma += Number(base[i]) * peso;
    peso = peso === 11 ? 2 : peso + 1;
  }
  return suma % 11;
}

test('propiedad: los únicos cambios de un dígito que el módulo 11 no ve son los dos casos conocidos', () => {
  // Un cambio de un solo dígito pasa desapercibido exactamente cuando:
  //   (a) el dígito está en una posición de peso 11 —aporta 0 al resto—, o
  //   (b) el cambio mueve el resto entre 0 y 1, que colapsan al mismo DV = 0.
  // El caso (b) es la consecuencia práctica de la rama sin documentar de P2.
  const azar = generador(7);
  let noDetectadas = 0;
  let totales = 0;

  for (let i = 0; i < 100; i++) {
    const cdc = generarCDC(datosCDCAleatorios(azar));
    const restoOriginal = restoDe(cdc.slice(0, 43));

    for (let posicion = 0; posicion < 44; posicion++) {
      const original = cdc.charAt(posicion);
      const nuevo = String((Number(original) + 1 + Math.floor(azar() * 9)) % 10);
      if (nuevo === original) continue;

      totales++;
      const mutado = cdc.slice(0, posicion) + nuevo + cdc.slice(posicion + 1);
      const detectado = !verificarCDC(mutado);
      if (detectado) continue;

      noDetectadas++;
      const pesoCiego = POSICIONES_CIEGAS.has(posicion);
      const colapsoDeRestos =
        posicion < 43 && restoOriginal <= 1 && restoDe(mutado.slice(0, 43)) <= 1;

      assert.ok(
        pesoCiego || colapsoDeRestos,
        `mutación no detectada por un motivo desconocido en la posición ${posicion}: ${mutado}`,
      );
    }
  }

  // Que la inmensa mayoría sí se detecte: si esto cayera, el algoritmo estaría roto.
  assert.ok(noDetectadas / totales < 0.12, `demasiadas no detectadas: ${noDetectadas}/${totales}`);
});

test('las posiciones ciegas son exactamente las de peso 11', () => {
  // Se derivan del algoritmo en vez de darse por sentadas.
  const ciegas = new Set<number>();
  for (let indiceDesdeLaDerecha = 0; indiceDesdeLaDerecha < 43; indiceDesdeLaDerecha++) {
    const peso = 2 + (indiceDesdeLaDerecha % 10);
    if (peso === 11) ciegas.add(42 - indiceDesdeLaDerecha);
  }
  assert.deepEqual([...ciegas].sort((a, b) => a - b), [...POSICIONES_CIEGAS].sort((a, b) => a - b));
});

test('propiedad: el desglose reconstruye el CDC entero', () => {
  const azar = generador(99);
  for (let i = 0; i < CASOS; i++) {
    const cdc = generarCDC(datosCDCAleatorios(azar));
    const partes = desglosarCDC(cdc);
    assert.equal(Object.values(partes).join(''), cdc);
  }
});

test('propiedad: el DV siempre está entre 0 y 9', () => {
  const azar = generador(31337);
  for (let i = 0; i < 2000; i++) {
    const base = Array.from({ length: 43 }, () => String(enteroEntre(azar, 0, 9))).join('');
    const dv = calcularDigitoVerificador(base);
    assert.ok(Number.isInteger(dv) && dv >= 0 && dv <= 9, `DV fuera de rango: ${dv} para ${base}`);
  }
});

test('propiedad: base gravada + IVA + base exenta reconstruyen el total del ítem', () => {
  const azar = generador(2024);
  for (let i = 0; i < CASOS; i++) {
    const gravadoParcial = azar() < 0.4;
    const tasa = azar() < 0.5 ? 5 : 10;
    const item: ItemFactura = {
      codigoInterno: 'X',
      descripcion: 'ítem',
      unidadMedida: 77,
      unidadMedidaDescripcion: 'UNI',
      cantidad: enteroEntre(azar, 1, 50),
      precioUnitario: enteroEntre(azar, 1, 5_000_000),
      afectacionIVA: gravadoParcial ? 4 : 1,
      tasaIVA: tasa,
      ...(gravadoParcial ? { proporcionIVA: enteroEntre(azar, 1, 99) } : {}),
    };

    const t = calcularItem(item);
    const reconstruido = t.baseGravada + t.liquidacionIVA + t.baseExenta;
    // Tolerancia del redondeo a 8 decimales de los tres sumandos.
    assert.ok(
      Math.abs(reconstruido - t.totalOperacion) < 1e-6,
      `no cierra: ${reconstruido} vs ${t.totalOperacion} con ${JSON.stringify(item)}`,
    );
  }
});

test('propiedad: los subtotales suman siempre el total de la operación', () => {
  const azar = generador(555);
  for (let i = 0; i < 200; i++) {
    const items: ItemFactura[] = Array.from({ length: enteroEntre(azar, 1, 8) }, () => {
      const clase = azar();
      const afectacion = clase < 0.6 ? 1 : clase < 0.8 ? 3 : 2;
      return {
        codigoInterno: 'X',
        descripcion: 'ítem',
        unidadMedida: 77,
        unidadMedidaDescripcion: 'UNI',
        cantidad: enteroEntre(azar, 1, 20),
        precioUnitario: enteroEntre(azar, 1, 2_000_000),
        afectacionIVA: afectacion as 1 | 2 | 3,
        tasaIVA: afectacion === 1 ? ((azar() < 0.5 ? 5 : 10) as 5 | 10) : 0,
      };
    });

    const t = calcularTotales(items);
    const suma = t.subtotalExento + t.subtotalExonerado + t.subtotal5 + t.subtotal10;
    assert.ok(Math.abs(suma - t.totalOperacion) < 1e-6);
    assert.ok(Math.abs(t.iva5 + t.iva10 - t.totalIVA) < 1e-6);
    // Ningún importe puede ser negativo: `tMontoBase` no lo admite.
    for (const [nombre, valor] of Object.entries(t)) {
      assert.ok((valor as number) >= 0, `${nombre} negativo: ${valor}`);
    }
  }
});
