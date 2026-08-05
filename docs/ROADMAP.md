# Roadmap

Estado: **ejecutado casi por completo.** Quedan pendientes sólo los ítems que
dependen de implementar otros tipos de documento electrónico, y el despliegue.

Lo que sigue es el plan original con el estado de cada ítem. Tamaños:
**S** medio día · **M** 1–2 días · **L** 3–5 días · **XL** más de una semana.

## Resumen de lo ejecutado

| Fase | Estado |
|---|---|
| 0 — Deuda de verificación | ✅ completa salvo P2, irrecuperable |
| 1 — Ciclo de vida | ✅ salvo 1.5 (nota de crédito) |
| 2 — Robustez | ✅ completa |
| 3 — Herramientas | ✅ completa salvo 3.6 (lint, requiere dependencia nueva) |
| 4 — Demo y vitrina | ✅ salvo 4.4 (despliegue) y 4.5 (README en inglés) |

**Hallazgos que cambiaron el código:** la NT 13 corrigió las fórmulas del IVA
(estaban mal para gravado parcial), la NT 2 la regla del documento de identidad
en B2F, y la NT 24 el umbral del receptor innominado. La tabla del CDC se
recuperó extrayendo la imagen del PDF y confirmó la deducción previa. Se
detectaron y arreglaron tres códigos de rechazo que estaban inventados en el
primer borrador del motor de reglas.

**Lo que quedó sin resolver:** el PDF oficial del dígito verificador está caído
y no aparece en Wayback. Las pruebas de propiedades midieron el costo: el
algoritmo tiene dos puntos ciegos documentados.

## Principio rector

El proyecto vale por su fidelidad al Manual Técnico, no por su cantidad de
funciones. **Una función más, mal verificada, resta.** Por eso el orden es:
primero cerrar la deuda de verificación, después completar el ciclo de vida del
documento, después robustez, y sólo al final herramientas y vitrina.

Regla que no se negocia en ninguna fase: si un campo, código o algoritmo no se
puede citar de fuente oficial, va a [PENDIENTE-VERIFICAR.md](PENDIENTE-VERIFICAR.md)
y no al código.

---

## Fase 0 — Deuda de verificación

Esto va primero porque **puede invalidar lo ya construido**. Construir encima de
una base sin verificar multiplica el trabajo de corregirla después.

| # | Qué | Por qué | Tamaño |
|---|---|---|---|
| 0.1 | **Leer las 27 Notas Técnicas y diffear contra lo implementado** | Modifican campos y validaciones de la v150 sin cambiar el número de versión. Es el riesgo más grande y el más barato de cerrar: es lectura. Salida: una tabla NT → campo afectado → estado en este repo | L |
| 0.2 | **OCR de la tabla de composición del CDC** (P1) | Hoy el desglose está *deducido* del ejemplo oficial. Que funcione no prueba que sea el correcto para todos los casos, sólo para ese. Requiere instalar `tesseract` (binario del sistema, no dependencia npm) y renderizar la página 57 | S |
| 0.3 | **Recuperar el PDF del dígito verificador** (P2) | El enlace del manual está caído. En Wayback hay capturas de la URL contenedora, pero devuelven 302 vacíos; queda intentar el repositorio de la DNIT y pedirlo por mesa de ayuda. Si no aparece, documentar el intento y cerrar el punto como irrecuperable | S |
| 0.4 | **Tabla completa de códigos de respuesta del capítulo 12** | Hoy el simulador conoce cinco códigos. Extraerlos todos (están en tablas del PDF) y volcarlos a un JSON versionado convierte al simulador en algo realmente parecido al SIFEN, y da mensajes de error útiles | M |
| 0.5 | **Implementar la "Guía de Pruebas para e-Kuatiá"** (DNIT, 13/12/2024) | Es el banco de pruebas que la propia administración publica. Pasar sus casos es la evidencia más fuerte disponible sin acceso al ambiente real | L |

**Criterio de salida de la fase:** ningún ítem de PENDIENTE-VERIFICAR sigue
abierto por falta de esfuerzo — sólo por falta de fuente.

---

## Fase 1 — Ciclo de vida del documento

Hoy el proyecto emite. Un facturador real también **cancela, inutiliza y
consulta**. Sin esto el sistema no es usable ni siquiera en teoría.

| # | Qué | Por qué | Depende de | Tamaño |
|---|---|---|---|---|
| 1.1 | **Evento de cancelación** (`EventoCanc_v141.xsd`, WS `siRecepEvento`) | Es la operación número uno después de emitir. Estructura ya verificada: `rEve/@Id`, `dTiGDE=1`, `gGroupTiEvt/rGeVeCan` con `Id` (CDC del DE) y `mOtEve` (motivo). Va firmado, igual que el DE | — | M |
| 1.2 | **Evento de inutilización** (`EventoInut_v141.xsd`) | Cubre el rango de numeración que se quemó y nunca se usó. `rGeVeInu`: `dNumTim`, `dEst`, `dPunExp`, `dNumIn`, `dNumFin`, `iTiDE`, `mOtEve` | 1.1 | S |
| 1.3 | **Consulta de DE por CDC** (`WS_SiConsDE_v141.xsd`) | Cierra el lazo: emitir y después preguntarle al SIFEN qué pasó con el documento. Códigos ya conocidos: `0420` CDC inexistente, `0422` CDC encontrado | — | M |
| 1.4 | **Envío por lote + consulta de resultado** (asíncrono) | La *Guía de Mejores Prácticas* de la DNIT (25/10/2024) recomienda el asíncrono para volumen. Verificado en el XSD: `rEnvioLote/xDE` es **base64 de un ZIP**, y la respuesta trae `dProtConsLote` y `dTpoProces`; después se consulta con ese número de lote | 1.3 | L |
| 1.5 | **Nota de crédito electrónica** | Es el segundo documento más usado. **Bloqueado por P3**: el mapeo `iTiDE` → tipo de documento no está confirmado en texto extraíble. No se implementa hasta resolver 0.1/0.2 | P3 | L |

---

## Fase 2 — Robustez

Lo que separa una demo de algo que podría facturar de verdad.

| # | Qué | Por qué | Tamaño |
|---|---|---|---|
| 2.1 | **Persistencia y máquina de estados** | Un DE tiene estados reales: borrador → firmado → enviado → aprobado / rechazado → cancelado. Sin persistirlos no hay reenvío, ni auditoría, ni saber qué pasó. Se puede hacer con **`node:sqlite`**, que viene en Node 22: cero dependencias nuevas | L |
| 2.2 | **Numeración secuencial segura** | `dNumDoc` debe ser secuencial por establecimiento y punto de expedición. Dos emisiones concurrentes con el contador en memoria producen números duplicados, y el SIFEN los rechaza. Se resuelve con una transacción y un `UNIQUE(establecimiento, punto, numero)` | M |
| 2.3 | **Reenvío idempotente por CDC** | El manual permite reutilizar el mismo CDC al corregir un DE rechazado **si la corrección no altera ninguno de los campos que lo componen**; si los altera, hay que generar uno nuevo. Es una regla de negocio concreta y verificada, y hoy no está codificada | M |
| 2.4 | **Cola de reintentos con backoff** | El manual define códigos para "servidor momentáneamente sin respuesta" (`0161`) y "paralizado" (`0162`). Son reintentables; un rechazo por esquema no lo es. Distinguirlos es el corazón de un cliente serio | M |
| 2.5 | **Modo contingencia** (`iTipEmi = 2`) | Emitir cuando el SIFEN no responde y transmitir después. Cambia el CDC (el tipo de emisión es uno de sus tramos), así que toca `cdc.ts` y la máquina de estados | 2.1 · M |
| 2.6 | **Certificados PKCS#12 (`.p12`)** | Es el formato en que los PSC paraguayos entregan el certificado real. Hoy sólo se leen PEM sueltos. `node-forge` ya está instalado y lo soporta: cero dependencias nuevas. La passphrase va por variable de entorno, nunca en disco ni en el repo | S |
| 2.7 | **Verificación de vigencia del certificado antes de firmar** | §7.8 exige comprobar el plazo de validez. Firmar con un certificado vencido produce un rechazo `0121`/`0122` que se puede evitar en el cliente | S |

---

## Fase 3 — Herramientas

| # | Qué | Por qué | Tamaño |
|---|---|---|---|
| 3.1 | **CLI** (`emitir`, `validar`, `cdc`, `kude`, `firmar`) | Convierte la librería en algo que alguien usa desde la terminal para inspeccionar un XML ajeno. Con **`node:util parseArgs`**: cero dependencias | M |
| 3.2 | **Motor de reglas del capítulo 12** | La joya del proyecto. Las validaciones del manual son declarativas por naturaleza (campo, condición, código de rechazo, mensaje). Un motor que las cargue desde un JSON versionado permite validar antes de enviar y explicar el rechazo en castellano. Es también lo que hace realista al simulador | XL |
| 3.3 | **Golden files del XML** | Un snapshot del XML de referencia detecta cualquier cambio no intencional en el orden o el formato de los campos — que es exactamente el tipo de regresión que rompe la firma en silencio | S |
| 3.4 | **Pruebas basadas en propiedades del CDC** | Invariante: `verificarCDC(generarCDC(x)) === true` para todo `x` válido, y falso ante cualquier mutación de un dígito. Requiere `fast-check` (dependencia nueva, a aprobar) o un generador propio de ~30 líneas | S |
| 3.5 | **Integración continua** | GitHub Actions con `npm test` + `typecheck` en Node 20 y 22. Un repo de portafolio sin CI verde llama la atención por lo que falta | S |
| 3.6 | **Formateo y lint** | Consistencia en un repo público. `biome` es un solo binario y reemplaza ESLint + Prettier (dependencia nueva, a aprobar) | S |

---

## Fase 4 — Demo y vitrina

| # | Qué | Por qué | Tamaño |
|---|---|---|---|
| 4.1 | **Inspector de XML ajeno** | Pegar o subir un `rDE` de cualquier origen y obtener: validación XSD, verificación de firma, desglose del CDC y recálculo del hash del QR. Es una herramienta genuinamente útil para cualquier desarrollador paraguayo, no un juguete | M |
| 4.2 | **Explicador visual del CDC** | Pasar el mouse por cada tramo de los 44 caracteres y ver qué campo es y de dónde salió. Enseña el concepto más difícil del sistema en diez segundos | S |
| 4.3 | **Verificador de QR** | Pegar la URL de un QR y comprobar si su `cHashQR` cierra con un CSC dado. Muestra, sin explicarlo, por qué el CSC nunca puede viajar en la URL | S |
| 4.4 | **Despliegue público** | Un enlace que funciona vale más que cualquier README. Cuidado: la validación XSD usa WASM y el PDF necesita Node, así que no es estático — va a un contenedor pequeño | M |
| 4.5 | **README en inglés** | Duplica el alcance del portafolio a costa de una traducción | S |

---

## Orden recomendado

```
0.1  Notas Técnicas          ← primero: puede invalidar lo hecho
0.2  OCR del CDC             ← cierra la deducción más riesgosa
3.5  CI                      ← barato, y protege todo lo que viene
0.4  Códigos del capítulo 12
2.6  PKCS#12  ·  2.7  Vigencia del certificado
1.1  Cancelación  ·  1.2  Inutilización
1.3  Consulta de DE
2.1  Persistencia  →  2.2  Numeración  →  2.3  Reenvío  →  2.4  Reintentos
3.1  CLI  ·  3.3  Golden files
4.1  Inspector  ·  4.2  Explicador del CDC
1.4  Lote asíncrono
3.2  Motor de reglas          ← el más grande; recién cuando el resto esté firme
1.5  Nota de crédito          ← sólo si 0.1/0.2 desbloquean P3
```

Racional del orden: **verificar antes que construir**, **proteger antes que
crecer** (CI temprano), **completar el ciclo antes que optimizarlo** (eventos
antes que lote), y **dejar lo caro para cuando la base no se mueva** (motor de
reglas al final).

## Dependencias nuevas — requieren aprobación

| Necesidad | Propuesta | Alternativa sin dependencia |
|---|---|---|
| CLI | — | **`node:util parseArgs`** (stdlib) ✅ |
| Persistencia | — | **`node:sqlite`**, incluido en Node 22 ✅ |
| PKCS#12 | — | `node-forge`, **ya instalado** ✅ |
| ZIP para el lote (1.4) | `fflate` | Un contenedor ZIP sin compresión son ~60 líneas. Decidir al llegar |
| Property-based (3.4) | `fast-check` | Generador propio de ~30 líneas |
| Lint y formato (3.6) | `biome` | Ninguna; es puro criterio de equipo |
| OCR (0.2) | — | `tesseract`, binario del sistema, no entra al `package.json` |

Tres de siete necesidades se resuelven con la librería estándar o con lo que ya
está instalado. Las otras cuatro se consultan antes de instalar nada.

## Qué NO se va a construir, y por qué

- **ORM.** El modelo son cinco tablas. Un ORM agrega más conceptos de los que quita.
- **Framework de frontend.** La demo es un formulario y un panel de resultado. React acá es peso muerto.
- **Multi-tenant, roles, usuarios.** Es una librería, no un SaaS. Quien la use pondrá su propio borde.
- **Módulo contable, stock o CRM.** Nada de eso es facturación electrónica; es el software que la consume.
- **Abstracción "multi-país".** Una interfaz con una sola implementación es una interfaz de más. Si algún día hay un segundo país, se extrae entonces, con dos casos reales a la vista.
- **Reintentos infinitos o "auto-corrección" de documentos rechazados.** Un rechazo fiscal es una decisión de negocio, no un error de red.
