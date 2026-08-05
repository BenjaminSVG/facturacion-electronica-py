# Pendiente de verificar

Cosas que no se pudieron confirmar en documentación oficial. Ninguna de estas
se da por cierta en el código sin dejar constancia acá.

---

### P1 — Tabla normativa de composición del CDC — ✅ RESUELTO

La tabla de la sección 10.1 está embebida como **imagen** en el PDF, así que
`pdftotext` no la recuperaba. Se extrajo el XObject de la página 57 directamente
del PDF y se leyó. La partición deducida era **exacta**:

| Campo | ID | Long. |
|---|---|---|
| Tipo de Documento (C002) | `iTiDE` | 2 |
| RUC del Emisor (D101) | `dRucEm` | 8 |
| DV del Emisor (D102) | `dDVEmi` | 1 |
| Establecimiento (C005) | `dEst` | 3 |
| Punto de Expedición (C006) | `dPunExp` | 3 |
| Número de Documento (C007) | `dNumDoc` | 7 |
| Tipo de Contribuyente (D103) | `iTipCont` | 1 |
| Fecha de Emisión (D002) | `dFeEmiDE` | 8 (AAAAMMDD) |
| Tipo de Emisión (B002) | `iTipEmi` | 1 |
| Código de Seguridad (B004) | `dCodSeg` | 9 |
| Dígito Verificador (A003) | `dDVId` | 1 |
| **Longitud del CDC** | | **44** |

La tabla aclara además que el RUC "si no es de longitud 8 se debe completar con
ceros a la izquierda", que es lo que hace `tramo()` en `cdc.ts`.

Queda descartada la lectura alternativa de 7+1 que sugería el patrón
`([0-9]{7}[0-9A-D])` del XSD: ese patrón es un validador laxo, no el desglose
semántico.

Evidencia extraída del PDF oficial:
[cdc-composicion.png](imagenes/cdc-composicion.png) ·
[cdc-ejemplo.png](imagenes/cdc-ejemplo.png) ·
[cdc-tramos.png](imagenes/cdc-tramos.png)

---

### P2 — Algoritmo exacto del dígito verificador módulo 11

El manual sólo dice "se debe utilizar el módulo 11" y remite a
`https://www.set.gov.py/portal/PARAGUAY-SET/…/digito-verificador.pdf`.
Ese enlace **está caído** (404 en `dnit.gov.py`, el host `set.gov.py` ya no sirve
el recurso).

**Qué se hizo:** se usa el módulo 11 clásico —pesos 2..11 cíclicos de derecha a
izquierda, `DV = 11 - (suma % 11)`, y `DV = 0` si el resto es 0 o 1— que
reproduce el `8` del ejemplo oficial.

**Se intentó recuperar el documento y no se pudo.** Se probó el repositorio de
la DNIT, la ruta vieja de `set.gov.py` y el índice CDX de Wayback: las capturas
que existen son redirecciones 302 con contenido vacío. Se da por irrecuperable.

**Preguntas concretas:**
1. ¿El peso máximo es 11 (2..11) o algún otro tope?
2. ¿Qué se hace cuando `suma % 11` es 0 o 1? El ejemplo oficial no cubre ese
   caso. Hay implementaciones que devuelven `0` y otras que devuelven `11 - resto`
   truncado de otra forma.
3. ¿La conversión de letras del RUC a ASCII se aplica antes de calcular el DV del
   CDC, sobre el CDC completo, o sólo sobre el bloque del RUC?

**Consecuencias medidas.** Las pruebas basadas en propiedades
(`test/propiedades.test.ts`) caracterizaron los dos puntos ciegos que tiene el
algoritmo tal como está implementado:

1. **Posiciones de peso 11.** Los pesos son 2..11 cíclicos, y un dígito
   multiplicado por 11 aporta 0 al resto módulo 11. Cambiar el carácter en las
   posiciones 3, 13, 23 o 33 del CDC **no altera el dígito verificador**.
2. **Colapso de los restos 0 y 1.** Ambos producen `DV = 0`, así que un cambio
   que mueva el resto entre esos dos valores tampoco se detecta. Es la rama sin
   documentar de la pregunta 2, con su costo medido.

Como corolario, `00000000000000000000000000000000000000000000` (44 ceros) es un
CDC formalmente válido. Todo esto está cubierto por pruebas: si algún día
aparece la especificación y define otros pesos u otra regla para el resto, esas
pruebas van a fallar y señalar exactamente qué cambió.

---

### P3 — Mapeo de `iTiDE` a tipo de documento — ✅ RESUELTO (parcial)

Reconstruido a partir de las observaciones de validación, que citan el código
junto al nombre del documento:

| `iTiDE` | Documento | Dónde se cita |
|---|---|---|
| 1 | Factura electrónica | MT150 §10.1 (tabla del ejemplo del CDC) y validación D011 |
| 2 | Factura electrónica de exportación | validación D011 ("C002 = 1, 2, 3 o 4") |
| 3 | Factura electrónica de importación | validación D011 |
| 4 | Autofactura electrónica | validación D011 y observaciones de `gTotSub` |
| 5 | Nota de crédito electrónica | **NT 10**: "Nota de Crédito (C002 = 5)" |
| 6 | Nota de débito electrónica | **NT 10**: "Nota de Débito (C002 = 6)" |
| 7 | Nota de remisión electrónica | validación D010a ("C002=7") |

`tiTiDE` sólo admite `1|4|5|6|7|9|10`, así que el 2 y el 3 están deshabilitados
hoy (coherente con que la factura de exportación e importación estén comentadas
en el XSD).

**Queda abierto:** qué son el `9` y el `10`. No aparecen citados en ningún lado.

**Consecuencia:** queda desbloqueada la nota de crédito (`iTiDE = 5`) para una
próxima etapa.

---

### P4 — URL de test del servicio de recepción síncrona

La tabla de la sección 7.10 lista
`https://sifen-test.set.gov.py/de/ws/sync/recibe.wsd?wsdl` (sin la `l` de
`.wsdl`), mientras que todas las demás filas usan `.wsdl?wsdl`.

**Presunción:** errata del manual; lo correcto sería `recibe.wsdl?wsdl`.
No se puede comprobar sin acceso al ambiente de pruebas.

**Impacto:** el modo real del cliente queda detrás de una variable de entorno y
sin probar. El modo simulado es el que se usa por defecto.

---

### P5 — Códigos de respuesta del servicio de recepción — ✅ RESUELTO

Se extrajeron **367 códigos** del capítulo 12 del manual y de las 27 Notas
Técnicas a [`src/cliente/codigos-respuesta.json`](../src/cliente/codigos-respuesta.json),
cada uno con su identificador de validación, su efecto (R/A/N) y el documento de
origen. El simulador ahora **falla si intenta emitir un código que no esté en el
catálogo**, con una prueba que lo comprueba.

**Limitación conocida, anotada en el propio JSON:** las tablas del PDF parten las
celdas en varias líneas, así que el campo `mensaje` puede quedar truncado. El
código, el identificador y el efecto son fiables; el texto es orientativo. Nueve
filas que el extractor no pudo armar se transcribieron a mano y están marcadas
con su sección de origen.

---

### P6 — Fórmula de `dBasExe` (E737) — ✅ RESUELTO

Resuelto por la **Nota Técnica 13**, que publica la fórmula y aclara que el
campo vale 0 salvo en gravado parcial:

    E737 = [100 × EA008 × (100 − E733)] / [10000 + (E734 × E733)]   si E731 = 4
    E737 = 0                                                        si E731 = 1, 2 o 3

La NT 13 además corrigió la fórmula de `dBasGravIVA`. Detalle en
[NOTAS-TECNICAS.md](NOTAS-TECNICAS.md).

---

### P7 — Grupo de pago para operaciones al contado

`gPaConEIni` figura como `minOccurs="0"` en `tgCamCond`, así que el XSD acepta
una factura contado sin detalle de pago. Este proyecto igual lo informa
(efectivo, por el total), porque parece lo esperado en una operación real.

**Pregunta concreta:** ¿el SIFEN valida que exista `gPaConEIni` cuando
`iCondOpe = 1`, o lo acepta vacío como el esquema sugiere?

---

### P8 — Reglas de negocio que el simulador no aplica

El receptor simulado sólo comprueba lo que se puede comprobar sin acceso a los
sistemas de la SET: esquema XSD y firma. El SIFEN real valida además el timbrado
contra el padrón, la vigencia y titularidad del certificado, la cadena de
confianza y la LCR, la secuencialidad de la numeración y las reglas del capítulo
12 del manual.

**Consecuencia:** que la demo diga "Aprobado" no significa que el SIFEN lo
aprobaría.

---

### P9 — Notas Técnicas 001 a 027 — ✅ RESUELTO

Las 27 se descargaron, se extrajo su texto y se cruzaron contra los 113 campos
que emite este proyecto. Tres obligaron a corregir el código (NT 13, NT 2 y
NT 24) y una abrió el conflicto P10. El análisis completo, nota por nota, está
en [NOTAS-TECNICAS.md](NOTAS-TECNICAS.md).

**Queda vivo:** la NT 27 es de marzo de 2026, así que la serie sigue. Hay que
repetir el cruce cuando la DNIT publique una nota nueva.

---

### P10 — `dSisFact` eliminado por la NT 10 pero obligatorio en el XSD

La NT 10 (04/02/2022) dice que el campo A005 `dSisFact` **se elimina** de los
campos firmados del DE. Pero `DE_v150.xsd`, tal como sigue publicado, lo declara
dentro de `tDE` sin `minOccurs="0"`: es obligatorio, y quitarlo rompe la
validación contra el esquema oficial.

**Qué se hizo:** se sigue emitiendo, porque el XSD publicado es el que valida.

**Pregunta concreta:** ¿el SIFEN en producción rechaza un DE que traiga
`dSisFact`, lo ignora, o el XSD simplemente no se republicó tras la NT 10?
Sin acceso al ambiente de pruebas no hay forma de comprobarlo.
