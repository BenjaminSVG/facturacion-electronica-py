import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  calcularDigitoVerificador,
  desglosarCDC,
  generarCDC,
  generarCodigoSeguridad,
  verificarCDC,
  type DatosCDC,
} from '../src/core/cdc.ts';

/**
 * Caso tomado de la documentación oficial: Manual Técnico SIFEN v150, sección
 * 10.1, "Representación Gráfica", donde el CDC aparece en grupos de cuatro:
 *
 *   0144 4444 0170 0100 1001 4528 2201 7012 5158 7326 0988
 *
 * El mismo CDC se repite en la sección 13.8.4 como parámetro `Id` del ejemplo
 * de generación del código QR.
 */
const CDC_OFICIAL = '01444444017001001001452822017012515873260988';

/** Los datos que, según el desglose deducido, producen el CDC oficial. */
const DATOS_OFICIALES: DatosCDC = {
  tipoDocumento: 1,
  rucEmisor: '44444401',
  dvRucEmisor: 7,
  establecimiento: '001',
  puntoExpedicion: '001',
  numeroDocumento: '0014528',
  tipoContribuyente: 2,
  fechaEmision: '2017-01-25',
  tipoEmision: 1,
  codigoSeguridad: '587326098',
};

test('el dígito verificador del CDC oficial es 8', () => {
  assert.equal(calcularDigitoVerificador(CDC_OFICIAL.slice(0, 43)), 8);
});

test('generarCDC reconstruye el CDC del ejemplo oficial', () => {
  assert.equal(generarCDC(DATOS_OFICIALES), CDC_OFICIAL);
});

test('verificarCDC acepta el CDC oficial', () => {
  assert.equal(verificarCDC(CDC_OFICIAL), true);
});

test('verificarCDC rechaza un CDC con un dígito alterado', () => {
  // Cambiar el número de documento sin recalcular el DV debe romper la validación.
  const alterado = CDC_OFICIAL.slice(0, 20) + '9' + CDC_OFICIAL.slice(21);
  assert.notEqual(alterado, CDC_OFICIAL);
  assert.equal(verificarCDC(alterado), false);
});

test('verificarCDC rechaza longitudes distintas de 44', () => {
  assert.equal(verificarCDC(CDC_OFICIAL.slice(0, 43)), false);
  assert.equal(verificarCDC(CDC_OFICIAL + '0'), false);
});

test('el desglose del CDC oficial devuelve los campos esperados', () => {
  assert.deepEqual(desglosarCDC(CDC_OFICIAL), {
    tipoDocumento: '01',
    rucEmisor: '44444401',
    dvRucEmisor: '7',
    establecimiento: '001',
    puntoExpedicion: '001',
    numeroDocumento: '0014528',
    tipoContribuyente: '2',
    fechaEmision: '20170125',
    tipoEmision: '1',
    codigoSeguridad: '587326098',
    dv: '8',
  });
});

test('el desglose del CDC oficial es internamente coherente con el XSD', () => {
  // Comprobaciones que sustentan la deducción del desglose (ver P1):
  // la fecha es válida, y tipoContribuyente y tipoEmision caen en el dominio
  // que los tipos tiTipCont y tiTipEmi del XSD permiten.
  const partes = desglosarCDC(CDC_OFICIAL);
  assert.match(partes.fechaEmision, /^(19|20)\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])$/);
  assert.match(partes.tipoContribuyente, /^[12]$/);
  assert.match(partes.tipoEmision, /^[12]$/);
});

test('generarCDC rellena con ceros a la izquierda', () => {
  const cdc = generarCDC({ ...DATOS_OFICIALES, establecimiento: '1', numeroDocumento: '14528' });
  assert.equal(cdc, CDC_OFICIAL);
});

test('generarCDC rechaza campos que no entran en su tramo', () => {
  assert.throws(
    () => generarCDC({ ...DATOS_OFICIALES, numeroDocumento: '12345678' }),
    /numeroDocumento.*excede 7/,
  );
});

test('un CDC de 44 ceros pasa el módulo 11: es la rama sin verificar (P2)', () => {
  // La suma ponderada de 43 ceros es 0, el resto es 0 y la regla clásica
  // devuelve DV = 0. O sea que `00…0` es formalmente válido.
  //
  // No es un defecto de esta implementación: es exactamente la rama
  // `resto <= 1 → 0` que el manual no documenta y que no tiene ejemplo oficial
  // (P2 en docs/PENDIENTE-VERIFICAR.md). Queda anotado acá para que, si algún
  // día aparece la especificación y dice otra cosa, esta prueba lo delate.
  assert.equal(calcularDigitoVerificador('0'.repeat(43)), 0);
  assert.equal(verificarCDC('0'.repeat(44)), true);
});

test('calcularDigitoVerificador rechaza bases no numéricas', () => {
  assert.throws(() => calcularDigitoVerificador('01A'), /no numéricos/);
});

test('generarCodigoSeguridad cumple las reglas de la sección 10.3', () => {
  for (let i = 0; i < 200; i++) {
    const codigo = generarCodigoSeguridad('0014528');
    assert.match(codigo, /^[0-9]{9}$/);
    assert.notEqual(codigo, '000000000');
    assert.notEqual(codigo, '000014528');
  }
});
