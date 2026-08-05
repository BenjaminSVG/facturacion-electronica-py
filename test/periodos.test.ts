import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  lunesDeSemanaISO,
  nombreDePeriodo,
  rangoDePeriodo,
  semanasDelAnio,
} from '../src/app/periodos.ts';

test('un año va del 1 de enero al 31 de diciembre', () => {
  const rango = rangoDePeriodo('2025');
  assert.equal(rango.desde, '20250101');
  assert.equal(rango.hasta, '20251231');
  assert.equal(rango.etiqueta, '2025');
});

test('un mes toma los días que realmente tiene', () => {
  assert.equal(rangoDePeriodo('2025-01').hasta, '20250131');
  assert.equal(rangoDePeriodo('2025-04').hasta, '20250430');

  // Febrero: 28 en año común, 29 en bisiesto. Es el caso que delata a quien
  // asume 30 días o se olvida de los bisiestos.
  assert.equal(rangoDePeriodo('2025-02').hasta, '20250228');
  assert.equal(rangoDePeriodo('2024-02').hasta, '20240229');

  // 1900 no fue bisiesto (divisible por 100 y no por 400); 2000 sí.
  assert.equal(rangoDePeriodo('1900-02').hasta, '19000228');
  assert.equal(rangoDePeriodo('2000-02').hasta, '20000229');
});

test('el mes arranca siempre el día 01 y se muestra con su nombre', () => {
  const marzo = rangoDePeriodo('2025-03');
  assert.equal(marzo.desde, '20250301');
  assert.equal(marzo.etiqueta, 'marzo de 2025');
  assert.equal(rangoDePeriodo('2025-12').etiqueta, 'diciembre de 2025');
});

test('una semana ISO va de lunes a domingo', () => {
  const semana = rangoDePeriodo('2025-W11');
  assert.equal(semana.desde, '20250310');
  assert.equal(semana.hasta, '20250316');

  // Comprobación independiente: el 10/03/2025 fue lunes y el 16 domingo.
  assert.equal(new Date(Date.UTC(2025, 2, 10)).getUTCDay(), 1);
  assert.equal(new Date(Date.UTC(2025, 2, 16)).getUTCDay(), 0);
});

test('la semana 1 puede empezar en diciembre del año anterior', () => {
  // 2025 empieza miércoles, así que su semana 1 arranca el lunes 30/12/2024.
  assert.equal(rangoDePeriodo('2025-W01').desde, '20241230');
  assert.equal(rangoDePeriodo('2025-W01').hasta, '20250105');

  // Y 2026 empieza jueves: su semana 1 arranca el 29/12/2025.
  assert.equal(rangoDePeriodo('2026-W01').desde, '20251229');
});

test('cuando el año empieza viernes, sábado o domingo, esos días son del año anterior', () => {
  // Éste es el caso que separa la regla ISO del atajo de "la semana del 1 de
  // enero": si el año empieza viernes, sábado o domingo, esos primeros días
  // pertenecen a la última semana del año anterior, y la semana 1 arranca el
  // lunes siguiente. Sin este caso, partir del 1 o del 4 de enero da lo mismo.
  //
  // 2027 empieza viernes, 2022 sábado, 2023 domingo.
  assert.equal(rangoDePeriodo('2027-W01').desde, '20270104');
  assert.equal(rangoDePeriodo('2022-W01').desde, '20220103');
  assert.equal(rangoDePeriodo('2023-W01').desde, '20230102');

  // Y el 1 de enero de esos años cae en la última semana del anterior.
  assert.equal(rangoDePeriodo('2021-W52').hasta, '20220102');
  assert.equal(rangoDePeriodo('2022-W52').hasta, '20230101');
});

test('la última semana puede terminar en enero del año siguiente', () => {
  // 2024 tiene 52 semanas; la 52 termina el 29/12/2024.
  assert.equal(rangoDePeriodo('2024-W52').hasta, '20241229');
  // 2020 tuvo 53: la última cruza al 03/01/2021.
  assert.equal(rangoDePeriodo('2020-W53').desde, '20201228');
  assert.equal(rangoDePeriodo('2020-W53').hasta, '20210103');
});

test('los años de 53 semanas son los que empiezan jueves, o bisiestos que empiezan miércoles', () => {
  // Años largos conocidos.
  for (const anio of [2004, 2009, 2015, 2020, 2026]) {
    assert.equal(semanasDelAnio(anio), 53, `${anio} tiene que tener 53 semanas`);
  }
  for (const anio of [2021, 2022, 2023, 2024, 2025]) {
    assert.equal(semanasDelAnio(anio), 52, `${anio} tiene que tener 52 semanas`);
  }
});

test('todo lunes ISO es efectivamente un lunes, año por año', () => {
  // Barrido: cada semana de cada año entre 1990 y 2050 tiene que empezar lunes.
  for (let anio = 1990; anio <= 2050; anio++) {
    for (let semana = 1; semana <= semanasDelAnio(anio); semana++) {
      const lunes = lunesDeSemanaISO(anio, semana);
      assert.equal(lunes.getUTCDay(), 1, `${anio}-W${semana} no empieza lunes`);
    }
  }
});

test('las semanas de un año cubren el año entero sin huecos ni solapes', () => {
  for (const anio of [2020, 2024, 2025, 2026]) {
    const total = semanasDelAnio(anio);
    for (let semana = 1; semana < total; semana++) {
      const fin = rangoDePeriodo(`${anio}-W${String(semana).padStart(2, '0')}`).hasta;
      const siguiente = rangoDePeriodo(`${anio}-W${String(semana + 1).padStart(2, '0')}`).desde;

      // El inicio de la siguiente es el día después del fin de la anterior.
      const dia = new Date(
        Date.UTC(Number(fin.slice(0, 4)), Number(fin.slice(4, 6)) - 1, Number(fin.slice(6, 8)) + 1),
      );
      const esperado = [
        String(dia.getUTCFullYear()).padStart(4, '0'),
        String(dia.getUTCMonth() + 1).padStart(2, '0'),
        String(dia.getUTCDate()).padStart(2, '0'),
      ].join('');
      assert.equal(siguiente, esperado, `hueco entre ${anio}-W${semana} y la siguiente`);
    }
  }
});

test('un período que no existe se rechaza en vez de devolver un rango raro', () => {
  assert.throws(() => rangoDePeriodo('2025-13'), /no existe/);
  assert.throws(() => rangoDePeriodo('2025-00'), /no existe/);
  // 2025 tiene 52 semanas: pedir la 53 tiene que fallar, no devolver enero.
  assert.throws(() => rangoDePeriodo('2025-W53'), /52 semanas/);
  assert.throws(() => rangoDePeriodo('2025-W00'), /no existe/);
  assert.throws(() => rangoDePeriodo('marzo'), /no reconocido/);
  assert.throws(() => rangoDePeriodo(''), /no reconocido/);
});

test('el desde nunca es posterior al hasta', () => {
  const periodos = ['2025', '2024-02', '2025-12', '2025-W01', '2020-W53', '2026-W01'];
  for (const periodo of periodos) {
    const { desde, hasta } = rangoDePeriodo(periodo);
    assert.ok(desde <= hasta, `${periodo} devolvió un rango invertido: ${desde} > ${hasta}`);
  }
});

test('el nombre de archivo no lleva espacios ni caracteres raros', () => {
  assert.equal(nombreDePeriodo('2025-03'), '2025-03');
  assert.equal(nombreDePeriodo('2025-W11'), '2025-w11');
  assert.equal(nombreDePeriodo(' 2025 '), '2025');
});
