# Notas Técnicas — análisis y estado

Las 27 Notas Técnicas (NT) modifican campos, fórmulas y validaciones del Manual
Técnico v150 **sin cambiar su número de versión**, y los XSD publicados no
siempre se republicaron. Un proyecto que sólo lea el manual queda desactualizado
sin enterarse.

Las 27 se descargaron de la página de Documentación Técnica de la DNIT y se
revisaron una por una contra los 113 campos y grupos que este proyecto emite.
Fecha del análisis: **2026-08-02**.

## Resultado en una línea

**Tres notas obligaron a corregir el código** (NT 13, NT 2 y NT 24), una
**abrió un conflicto con el XSD** (NT 10) y el resto no afecta al alcance actual.

---

## Notas que cambiaron el código

### NT 13 — fórmulas del IVA por ítem y subtotales

Vigente en producción desde el **17/06/2023**. Es la corrección más importante
de todas: **la implementación anterior estaba mal** para gravado parcial y para
la base exenta.

| Campo | Antes (manual v150) | Ahora (NT 13) |
|---|---|---|
| E735 `dBasGravIVA` | `[EA008 × (E733/100)] / 1,1` (o `/1,05`) | `[100 × EA008 × E733] / [10000 + (E734 × E733)]` |
| E737 `dBasExe` | *sin fórmula publicada* | `[100 × EA008 × (100 − E733)] / [10000 + (E734 × E733)]`, y **0 si E731 = 1, 2 o 3** |
| F002 `dSubExe` | Σ EA008 con E731=3 | …más Σ E737 con E731=4 |
| F004 `dSub5` | Σ EA008 a tasa 5 | Σ EA008 con E731=1, más Σ(E735+E736) con E731=4 |
| F005 `dSub10` | Σ EA008 a tasa 10 | ídem a tasa 10 |

Al 100 % de proporción las dos fórmulas de E735 coinciden, por eso el error no
se veía con facturas normales. Con gravado parcial **no** coinciden: la
proporción entra también en el denominador. Ejemplo con 210.000 Gs al 10 % y
proporción 50 %: la fórmula vieja daba 95.454,54 y la de la NT 13 da 100.000.

La base exenta se calculaba por resta, lo que devolvía el total del ítem para
los exentos; la NT 13 dice explícitamente que ahí vale 0.

Códigos de rechazo asociados: **1910** y **1911** (base gravada al 5 % y al
10 %), **1921** (base exenta), **2353**, **2357** y **2359** (subtotales).

**Estado: corregido**, con pruebas del gravado parcial y del aporte doble a los
subtotales. Cierra además el punto P6 de PENDIENTE-VERIFICAR.

### NT 2 — documento de identidad del receptor en operaciones B2F

`iTipIDRec` (D208) y `dNumIDRec` (D210) son obligatorios si `iNatRec = 2`
**y `iTiOpe ≠ 4`**, y no deben informarse si `iNatRec = 1` **o `iTiOpe = 4`**.
El manual v150 no mencionaba el caso B2F. La nota además **elimina** las
validaciones 1322 y 1323.

**Estado: corregido.** La comprobación anterior exigía el documento a todo
receptor no contribuyente, incluido el B2F.

### NT 24 — umbral del receptor innominado

Vigente desde el **01/01/2025**. El receptor innominado (`iTipIDRec = 5`) no se
admite cuando el total general alcanza **7.000.000 Gs**, salvo muestras médicas
(`iTipTra = 13`). Reemplaza el umbral de 35.000.000 que fijaba la **NT 21**
(01/01/2024). Código de rechazo **1321**.

**Estado: implementado** como comprobación previa, con el umbral en una
constante exportada.

---

## Conflicto abierto

### NT 10 — `dSisFact` eliminado, pero el XSD lo sigue exigiendo

La NT 10 (04/02/2022) dice, textualmente: *"En campos firmados del Documento
Electrónico (A001-A099) **se elimina el siguiente campo**"* — A005 `dSisFact`.

Pero `DE_v150.xsd`, tal como está publicado hoy en
`ekuatia.set.gov.py/sifen/xsd/`, sigue declarando `dSisFact` dentro de `tDE`
**sin `minOccurs="0"`**, o sea obligatorio. Quitarlo hace fallar la validación
contra el esquema oficial.

**Decisión: se sigue emitiendo `dSisFact`**, porque el XSD publicado es el que
valida y no se puede comprobar cuál de los dos aplica el SIFEN real. Anotado
como P10 en [PENDIENTE-VERIFICAR.md](PENDIENTE-VERIFICAR.md).

---

## Notas revisadas sin impacto en el alcance actual

| NT | Fecha en producción | Qué cambia | Por qué no aplica |
|---|---|---|---|
| 1 | 14/10/2019 | Fórmula de `dDescGloItem`, totales de descuentos y anticipos | Descuentos y anticipos están fuera de alcance |
| 3, 4, 6 | 2020–2021 | Altas y bajas de validaciones puntuales | No tocan campos que se emiten |
| 5 | 09/02/2021 | Longitud de `dDesPaisRe` (4-50) | Ya se cumple: se emite "Paraguay" |
| 7 | 01/02/2022 | `dInfoFisc` para nota de remisión y factura de exportación | Otro tipo de documento |
| 8 | 21/09/2021 | `dCodInt` de póliza de seguros; fórmula de `dTotalGs` | Seguros y moneda extranjera fuera de alcance |
| 9 | 09/09/2021 | `dCodInt` 1-50, `dDesProSer` 1-2000, unicidad del código interno | Ya se cumple |
| 10 (resto) | 04/02/2022 | `dDesTipTra`, nota de remisión, rastreo, transportista | Fuera de alcance |
| 11 | 2022 | Nuevo WS de consulta masiva de RUC | Servicio no implementado |
| 12 | 2022 | Validación sobre operación comercial | No aplica a factura contado en PYG |
| 14, 19, 27 | 2023–2026 | **Evento de Nominación**, notificación, desconformidad y desconocimiento | Eventos no implementados todavía |
| 15 | 2023 | Documento asociado (H001-H049) | Fuera de alcance |
| 16 | 2023 | Altas y bajas de campos en otras tablas | No tocan lo emitido |
| 17 | 2023 | Mensajes de validación del receptor | Sólo texto de mensajes |
| 18, 22 | 08/01/2024 | Nuevo subgrupo `gOblAfe` (D030-D040), obligaciones afectadas, 0-11 | Opcional en el XSD; no se emite |
| 20 | 2023 | `dCodConDncp`, compras públicas | Fuera de alcance |
| 21 | 01/01/2024 | Umbral de innominado en 35.000.000 | **Reemplazada por la NT 24** |
| 23 | 27/09/2024 | `iTipIDRec` suma 5 (Innominado) y 9 (Otro); `dCantProSer` pasa a 1-10p(0-8); sector energía | Longitud de cantidad **implementada**; el resto es opcional |
| 25 | 2024 | Excluye una validación de cancelación | Eventos no implementados |
| 26 | 2024 | Ítems y compras públicas; bajas de validaciones | No tocan lo emitido |

---

## Cómo repetir este análisis

Las notas están publicadas en
`https://www.dnit.gov.py/web/e-kuatia/documentacion-tecnica` con URL de la forma
`/documents/20123/420595/NT_E_KUATIA_0NN_MT_V150.pdf/<uuid>`. El procedimiento
fue: descargarlas, extraer el texto con `pdftotext -layout`, cruzar los
identificadores de campo contra los que emite `src/core/xml.ts`, y leer entera
cada nota que diera positivo.

Conviene rehacerlo cada vez que la DNIT publique una nota nueva: la NT 27 es de
**marzo de 2026**, así que la serie sigue viva.
