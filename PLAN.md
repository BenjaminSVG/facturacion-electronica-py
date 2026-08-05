# PLAN — facturacion-electronica-py

Estado: **plan aprobado y ejecutado.** Los nueve módulos están construidos y
probados. Ver [README.md](README.md) para el estado real de lo implementado.

Base normativa: Manual Técnico SIFEN v150 + XSD publicados. Ver
[docs/INVESTIGACION.md](docs/INVESTIGACION.md), [docs/FUENTES.md](docs/FUENTES.md)
y [docs/PENDIENTE-VERIFICAR.md](docs/PENDIENTE-VERIFICAR.md).

---

## 1. Alcance de la primera versión

Un solo tipo de documento: **factura electrónica** (`iTiDE = 1`), un solo ítem
gravado o varios, en guaraníes, condición de venta contado.

De punta a punta: formulario → XML → validación XSD → firma → KuDE con QR →
envío al receptor simulado → respuesta mostrada.

## 2. Módulos y orden de construcción

El orden importa: el CDC alimenta la firma, la firma alimenta el QR, y el QR
alimenta el KuDE.

| # | Módulo | Qué hace | Depende de |
|---|---|---|---|
| 1 | `src/core/cdc.ts` | Compone el CDC de 44 caracteres y calcula/verifica el DV módulo 11 | — |
| 2 | `src/core/xml.ts` | Arma el `rDE` v150 a partir de un objeto `Factura` tipado | 1 |
| 3 | `src/core/validar.ts` | Valida el XML contra los XSD oficiales, offline | 2 |
| 4 | `src/firma/cert.ts` | Genera el certificado de prueba autofirmado (`npm run cert:demo`) | — |
| 5 | `src/firma/firmar.ts` | Firma XMLDSig enveloped sobre `DE`, y verifica la firma | 2, 4 |
| 6 | `src/kude/qr.ts` | Construye la URL del QR y el `cHashQR` (SHA-256) | 5 (necesita el `DigestValue`) |
| 7 | `src/kude/pdf.ts` | Genera el KuDE en PDF con el QR | 6 |
| 8 | `src/cliente/` | Cliente de recepción: modo simulado por defecto, real por env var | 5 |
| 9 | `demo/` | Página única, servidor Node que expone los pasos | todo |

Orden real de trabajo: 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8 → 9. Después de cada uno,
tests y salida real.

### Estructura de archivos prevista

```
facturacion-electronica-py/
├── PLAN.md
├── README.md
├── package.json
├── tsconfig.json
├── docs/            INVESTIGACION.md · FUENTES.md · PENDIENTE-VERIFICAR.md
├── schemas/         XSD oficiales tal cual se descargaron
├── src/
│   ├── core/        cdc.ts · xml.ts · validar.ts · tipos.ts
│   ├── firma/       cert.ts · firmar.ts
│   ├── kude/        qr.ts · pdf.ts
│   └── cliente/     receptor.ts · simulador.ts
├── demo/            index.html · demo.css · demo.ts · servidor.ts
└── test/            cdc.test.ts · xml.test.ts · firma.test.ts · qr.test.ts
```

## 3. Pruebas — qué se prueba y con qué

| Prueba | Vector |
|---|---|
| DV del CDC | Ejemplo oficial del manual §10.1: `…5873260988`, DV = `8` |
| Composición del CDC | Los datos del ejemplo oficial reconstruyen el CDC completo |
| `dCodSeg` | Cumple las reglas de §10.3 (9 dígitos, ≠ `dNumDoc`) |
| XML | Valida contra `siRecepDE_v150.xsd` |
| Firma | El XML firmado verifica con el certificado de prueba; alterar un byte del `DE` la invalida |
| QR | Vector oficial de §13.8.4 reproduce el hash `97ddbb3c1e7d…7374ed` |

Cada prueba no trivial se rompe a propósito una vez para confirmar que falla, y
se reporta la salida real.

## 4. Fuera de alcance (explícito)

- Nota de crédito, nota de débito, autofactura, nota de remisión, comprobante de
  retención. Sólo factura electrónica.
- Envío por lote y consulta de resultado de lote.
- Eventos (cancelación, inutilización, disconformidad).
- Consulta de RUC y consulta de DE.
- Modo contingencia (`iTipEmi = 2`).
- Series en la numeración (sección 10.5 del manual).
- Moneda extranjera y tipo de cambio.
- Persistencia. No hay base de datos: la demo es sin estado.
- Autenticación mutua TLS real contra SIFEN — imposible sin certificado de
  contribuyente. El modo real queda implementado y documentado, no probado.

## 5. Riesgos

| Riesgo | Mitigación |
|---|---|
| **La composición del CDC está deducida, no leída** (P1) | Se valida contra el ejemplo oficial y queda documentado. Si aparece la tabla real y difiere, cambia un solo archivo (`cdc.ts`). |
| **El PDF oficial del DV está caído** (P2) | Test contra el ejemplo oficial. La rama `resto ≤ 1` queda marcada en el código como no verificada. |
| **No se leyeron las 27 Notas Técnicas** (P6) | Antes de dar por buena la lista de campos de la factura, contrastarlas. Es trabajo pendiente real, no un detalle. |
| **Validación XSD en Node no es trivial** | No hay validador XSD puro JS mantenido. Ver dependencias abajo. |
| **Los XSD oficiales usan `schemaLocation` con URL absolutas** | Se reescriben a rutas locales en un paso de preparación, dejando los originales intactos en `schemas/`. |
| **El QR necesita el `DigestValue` de la firma** | Obliga a: firmar primero, después construir el QR e insertarlo en `gCamFuFD` (que está fuera de la firma, así que no la invalida). Está previsto en el orden de módulos. |
| **Certificado autofirmado ≠ certificado de PSC** | La firma es criptográficamente válida y verificable; SIFEN la rechazaría por cadena de confianza. Se dice claramente en el README. |

## 6. Dependencias que voy a necesitar — necesito tu OK

Ninguna se instala hasta que apruebes. Todas son de las que no se pueden
reemplazar con la librería estándar sin escribir cientos de líneas frágiles.

| Paquete | Para qué | Por qué no alcanza la stdlib |
|---|---|---|
| `typescript` | compilar | — (pedido en el brief) |
| `tsx` | correr TS en dev sin paso de build | Node 20 no ejecuta TS directamente |
| `xmllint-wasm` | validar contra XSD | Node no valida XSD. Es libxml2 compilado a WASM: sin `node-gyp`, sin Java, sin binarios del sistema. La alternativa `libxmljs2` requiere compilación nativa (dolorosa en Windows) y `xsd-schema-validator` requiere Java. |
| `xml-crypto` | firmar y verificar XMLDSig | `node:crypto` firma bytes, pero XMLDSig necesita canonicalización exclusiva C14N, transform enveloped y armado del `SignedInfo`. Implementar c14n a mano es exactamente el tipo de cosa que sale mal en silencio. Arrastra `@xmldom/xmldom` y `xpath`. |
| `node-forge` | generar el certificado de prueba autofirmado | `node:crypto` genera el par RSA pero no emite un X.509. La alternativa sería depender del binario `openssl`, que no está garantizado en Windows. |
| `qrcode` | generar el QR | Codificar ISO/IEC 18004 a mano (máscaras, Reed-Solomon) es un proyecto en sí mismo. |
| `pdfkit` | generar el KuDE en PDF | Escribir PDF a mano con fuentes e imágenes no es razonable. |

**Cero dependencias** para: tests (`node:test`), servidor de la demo
(`node:http`), y el frontend de la demo (HTML + CSS + JS a mano, sin bundler —
la lógica corre en el servidor y el navegador sólo hace `fetch`).

Si querés recortar: se puede empezar sin `pdfkit` (KuDE en HTML imprimible) y
sin `xmllint-wasm` (validación estructural propia), pero las dos cosas
debilitan criterios de aceptación del brief. Mi recomendación es aprobarlas.

## 7. Decisiones tomadas al ejecutar

- El PDF del Manual Técnico se sacó del repo; queda sólo el enlace en FUENTES.md.
- Las siete dependencias del punto 6 se aprobaron y se instalaron todas.
- Se agregaron dos archivos que no estaban en el plan original:
  `src/emitir.ts`, que encadena los cinco pasos en un solo lugar para que la
  demo y las pruebas no lo dupliquen, y `src/ejemplo.ts` con los datos de
  ejemplo.
- La validación XSD quedó **al final** de la cadena, no después de generar:
  `siRecepDE_v150.xsd` exige `Signature` y `gCamFuFD`, así que un documento sin
  firmar y sin QR no puede validar. La demo muestra los pasos en el orden real.
