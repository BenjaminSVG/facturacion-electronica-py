/**
 * Datos de ejemplo. Todo es inventado y está pensado para que se note: el RUC,
 * el timbrado y los nombres no corresponden a ningún contribuyente real.
 *
 * No usar como plantilla de producción sin reemplazar absolutamente todo.
 */

import type { Factura } from './core/tipos.ts';

export const FACTURA_EJEMPLO: Factura = {
  timbrado: {
    numero: '12345678',
    establecimiento: '001',
    puntoExpedicion: '001',
    numeroDocumento: '0000001',
    fechaInicioVigencia: '2024-01-01',
  },
  fechaEmision: '2025-03-14T10:30:00',
  tipoEmision: 1,
  indicadorPresencia: 1,
  condicionOperacion: 1,
  emisor: {
    ruc: '80000001',
    dv: 0,
    tipoContribuyente: 2,
    nombre: 'Empresa de Ejemplo S.A.',
    nombreFantasia: 'Ejemplo',
    direccion: 'Avenida Inventada 1234',
    numeroCasa: '1234',
    departamento: 1,
    departamentoDescripcion: 'CAPITAL',
    distrito: 1,
    distritoDescripcion: 'ASUNCION (DISTRITO)',
    ciudad: 1,
    ciudadDescripcion: 'ASUNCION (DISTRITO)',
    telefono: '021000000',
    email: 'facturacion@ejemplo.test',
    actividades: [{ codigo: '62010', descripcion: 'Actividades de programación informática' }],
  },
  receptor: {
    naturaleza: 1,
    tipoOperacion: 1,
    tipoContribuyente: 2,
    ruc: '80000002',
    dv: 1,
    nombre: 'Cliente de Ejemplo S.R.L.',
    direccion: 'Calle Ficticia 567',
    email: 'compras@cliente-ejemplo.test',
  },
  items: [
    {
      codigoInterno: 'SERV-001',
      descripcion: 'Desarrollo de software a medida',
      unidadMedida: 77,
      unidadMedidaDescripcion: 'UNI',
      cantidad: 1,
      precioUnitario: 5_500_000,
      afectacionIVA: 1,
      tasaIVA: 10,
    },
    {
      codigoInterno: 'SERV-002',
      descripcion: 'Soporte técnico mensual',
      unidadMedida: 77,
      unidadMedidaDescripcion: 'UNI',
      cantidad: 3,
      precioUnitario: 750_000,
      afectacionIVA: 1,
      tasaIVA: 10,
    },
  ],
  informacionAdicional: 'Documento de ejemplo generado por facturacion-electronica-py. Sin validez fiscal.',
};

/**
 * Código de Seguridad del Contribuyente de prueba. En producción lo entrega el
 * SIFEN al habilitar al facturador electrónico y NO se versiona nunca.
 * Este valor es el mismo que usa el ejemplo del Manual Técnico §13.8.4.
 */
export const CSC_DEMO = 'ABCD0000000000000000000000000000';

/** IdCSC de prueba. */
export const ID_CSC_DEMO = '0001';
