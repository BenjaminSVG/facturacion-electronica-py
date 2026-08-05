# Investigación — SIFEN / e-Kuatiá (Paraguay)

Resumen de lo verificado en documentación oficial antes de escribir código.
Cada afirmación acá tiene su fuente en [FUENTES.md](FUENTES.md). Lo que no se
pudo verificar está en [PENDIENTE-VERIFICAR.md](PENDIENTE-VERIFICAR.md).

Documento normativo vigente: **Manual Técnico versión 150** (publicado
10/09/2019, republicado 13/06/2023 en el portal de la DNIT), más las **Notas
Técnicas NT_E_KUATIA_001 … 027**, que ajustan campos y validaciones sin cambiar
el número de versión del manual. No existe un manual v160 al 2026-08.

Nota institucional: la SET pasó a ser **DNIT** (Dirección Nacional de Ingresos
Tributarios). El portal `set.gov.py` redirige a `dnit.gov.py`, pero los XSD y
las URL de servicios siguen publicados bajo el dominio `ekuatia.set.gov.py` /
`sifen.set.gov.py`.

---

## 1. Tipos de documento electrónico

El XSD `DE_Types_v150.xsd` define el tipo `tiTiDE` (campo `iTiDE`) con el
patrón `1|[4-7]|9|10`. La única descripción habilitada en `tdDesTiDE` es
`"Factura electrónica"`; las demás enumeraciones están **comentadas** en el XSD
publicado.

En términos prácticos: `iTiDE = 1` → Factura electrónica (FE). Los demás
valores del patrón corresponden a autofactura, nota de crédito, nota de débito,
nota de remisión y comprobante de retención, pero **el mapeo exacto
número → tipo no está en texto extraíble del manual**, así que no lo damos por
válido (ver PENDIENTE-VERIFICAR). Para este proyecto alcanza con `iTiDE = 1`.

## 2. Estructura general del XML

Namespace: `http://ekuatia.set.gov.py/sifen/xsd`.
Elemento raíz para el envío: **`rDE`** (definido en `siRecepDE_v150.xsd`, que
sólo hace `include` de `DE_v150.xsd`).

```
rDE
├── dVerFor            (entero, patrón fijo "150")
├── DE   Id="<CDC>"    ← todo este subárbol es lo que se firma
│   ├── dDVId          (dígito verificador del CDC, módulo 11)
│   ├── dFecFirma
│   ├── dSisFact       (1 = sistema de facturación del contribuyente)
│   ├── gOpeDE         (iTipEmi, dDesTipEmi, dCodSeg, …)
│   ├── gTimb          (datos del timbrado: tipo DE, establecimiento,
│   │                   punto de expedición, número, fecha de inicio)
│   ├── gDatGralOpe    (fecha de emisión, emisor, receptor)
│   ├── gDtipDE        (ítems, IVA, condición de venta…)
│   ├── gTotSub        (subtotales y totales)      [opcional]
│   ├── gCamGen        [opcional]
│   └── gCamDEAsoc     [opcional, 0..99]
├── ds:Signature       ← XMLDSig enveloped
└── gCamFuFD           ← campos fuera de la firma; acá va dCarQR
```

Los grupos de campos están organizados por letras (Tabla I del manual):
`AA` formato XML, `A` campos firmados, `B` operación, `C` timbrado,
`D` generales (D2 emisor, D3 receptor), `E` específicos por tipo,
`F` subtotales y totales, `G` complementarios, `H` documento asociado,
`I` firma digital, `J` campos fuera de la firma.

Cadena de XSD a resolver: `siRecepDE_v150.xsd` → `DE_v150.xsd` →
`Paises_v100.xsd`, `Departamentos_v141.xsd`, `Monedas_v150.xsd`,
`Unidades_Medida_v141.xsd`, `DE_Types_v150.xsd`, y `xmldsig-core-schema.xsd`
por `import`.

> Detalle de implementación: los `schemaLocation` de los XSD oficiales apuntan a
> URL absolutas (`https://ekuatia.set.gov.py/sifen/xsd/...`). Para validar
> offline hay que reescribirlos a rutas locales.

## 3. CDC — Código de Control

Identificador único de 44 caracteres. Va en el atributo `Id` del elemento `DE`
(campo A002) y es lo que referencia la firma (`Reference URI="#<CDC>"`). En el
KuDE se imprime en grupos de cuatro.

**Ejemplo oficial del manual** (sección 10.1, "Representación Gráfica"):

```
0144 4444 0170 0100 1001 4528 2201 7012 5158 7326 0988
```

es decir `01444444017001001001452822017012515873260988`.

Composición (44 = 2+8+1+3+3+7+1+8+1+9+1), aplicada al ejemplo:

| Campo                        | Long | Valor en el ejemplo |
|------------------------------|------|---------------------|
| Tipo de documento electrónico| 2    | `01`                |
| RUC del emisor               | 8    | `44444401`          |
| DV del RUC                   | 1    | `7`                 |
| Establecimiento              | 3    | `001`               |
| Punto de expedición          | 3    | `001`               |
| Número de documento          | 7    | `0014528`           |
| Tipo de contribuyente        | 1    | `2` (persona jurídica) |
| Fecha de emisión AAAAMMDD    | 8    | `20170125`          |
| Tipo de emisión              | 1    | `1` (normal)        |
| Código de seguridad          | 9    | `587326098`         |
| Dígito verificador del CDC   | 1    | `8`                 |

⚠️ **Cómo se obtuvo esta tabla.** La tabla normativa de composición del CDC está
en el manual como **imagen**, no como texto, y no se pudo extraer. El desglose
de arriba es la **única partición de 44 caracteres compatible con el ejemplo
oficial** que produce simultáneamente: una fecha válida (`20170125`), un tipo de
contribuyente válido según `tiTipCont` = 1|2, un tipo de emisión válido según
`tiTipEmi` = 1|2, y un dígito verificador módulo 11 correcto. Queda igualmente
anotada en PENDIENTE-VERIFICAR hasta confirmarla contra la imagen o una Nota
Técnica.

Datos oficiales que sí están en texto y sustentan lo anterior:
- `tCDC` en el XSD: longitud 44, patrón `[0-9]{2}([0-9]{7}[0-9A-D])[0-9]{34}`.
- Campo A003 `dDVId`: "Según algoritmo módulo 11", longitud 1.
- Campo A002: "cuando un RUC contenga letras, para efectos del cálculo del
  dígito verificador y la generación del CDC se realizará la conversión de dicha
  letra por su valor en código ASCII".
- Cambio introducido en v150: "Se modifica la estructura del CDC, ahora se
  diferencian el RUC del DV".

### Dígito verificador (módulo 11)

El manual dice sólo "se debe utilizar el módulo 11" y remite a un PDF externo
(`digito-verificador.pdf`) cuyo enlace **está caído** (404 en dnit.gov.py).

El algoritmo módulo 11 clásico —pesos 2,3,…,11 cíclicos de derecha a izquierda,
`resto = suma % 11`, `DV = 11 - resto` salvo `resto <= 1` → `DV = 0`— reproduce
el `8` final del ejemplo oficial. Se toma ese algoritmo, con el ejemplo oficial
como caso de test. La rama `resto <= 1 → 0` no tiene ejemplo oficial que la
cubra: anotado en PENDIENTE-VERIFICAR.

### Código de seguridad (`dCodSeg`)

Reglas explícitas del manual (10.3): número positivo de 9 dígitos, aleatorio,
distinto para cada DE, rango no secuencial entre `000000001` y `999999999`, sin
relación con ningún dato del DE ni del emisor, distinto de `dNumDoc`, rellenado
con ceros a la izquierda.

## 4. Firma digital

- Estándar: **XML Digital Signature (XMLDSig), formato enveloped**, W3C.
- Se firma el grupo `A001` completo, o sea el elemento `DE`, identificado por su
  atributo `Id` = CDC. El `Reference URI` es `#<CDC>`.
- Algoritmos, tal como aparecen en el ejemplo del manual:
  - Canonicalization: `http://www.w3.org/TR/2001/REC-xml-c14n-20010315`
  - SignatureMethod: `http://www.w3.org/2001/04/xmldsig-more#rsa-sha256`
  - Transforms: `…#enveloped-signature` y `http://www.w3.org/2001/10/xml-exc-c14n#`
  - DigestMethod: `http://www.w3.org/2001/04/xmlenc#sha256`
- `KeyInfo` debe llevar **sólo** `X509Data/X509Certificate`. El manual prohíbe
  expresamente `X509SubjectName`, `X509IssuerSerial`, `X509IssuerName`, `X509SKI`,
  y pide evitar `KeyValue`, `RSAKeyValue`, `Modulus`, `Exponent`.
- Certificado: X.509 v3 emitido por un PSC habilitado en Paraguay, RSA 2048
  (4096 admitido en hardware), digest SHA-256, codificación Base64.
- El SIFEN consulta la LCR por su cuenta; no hay que adjuntarla.
- `dFecFirma` debe ser anterior a la fecha/hora de transmisión al SIFEN.

## 5. KuDE y código QR

El KuDE es la representación gráfica del DE. El QR sigue ISO/IEC 18004, mínimo
25 mm de ancho (22 mm de contenido + 3 mm de *quiet zone*), y su contenido se
guarda en el campo **J002 `dCarQR`**.

Generación (sección 13.8.3/13.8.4):

1. Concatenar, en este orden y con este formato exacto de parámetros:
   `nVersion`, `Id` (CDC), `dFeEmiDE`, `dRucRec` o `dNumIDRec`, `dTotGralOpe`,
   `dTotIVA`, `cItems`, `DigestValue`, `IdCSC`.
   - `dFeEmiDE` y `DigestValue` se convierten a **hexadecimal** (hex de sus bytes ASCII).
   - Si `dTotGralOpe` o `dTotIVA` no tienen valor, se completa con `0`.
   - `cItems` = cantidad de ocurrencias del campo `E701`.
2. Concatenar al final el **CSC** (Código de Seguridad del Contribuyente, 32
   alfanuméricos, entregado por el SIFEN). El CSC **nunca** se incluye en la URL.
3. `SHA-256` de todo eso, en hexadecimal → `cHashQR`.
4. URL = base + datos del paso 1 + `&cHashQR=<hash>`
   - Producción: `https://ekuatia.set.gov.py/consultas/qr?`
   - Test: `https://ekuatia.set.gov.py/consultas-test/qr?`
5. Al insertar en el XML, escapar `&` como `&amp;`.

Ejemplo oficial completo (sirve de test vector):

```
nVersion=150&Id=01444444017001001001452822017012515873260988
&dFeEmiDE=323031372d30312d32355430393a33353a3137&dRucRec=88899990
&dTotGralOpe=300000&dTotIVA=27272&cItems=2
&DigestValue=797a4759685578312f5859597a6b7357422b6650523351633530633d&IdCSC=0001
CSC = ABCD0000000000000000000000000000
SHA-256 = 97ddbb3c1e7d65af03a70ffe21f2b34846ab1c89e0566c35222086766b7374ed
```

## 6. Ciclo de envío y respuesta

- Transporte: **SOAP 1.2**, WS-I Basic Profile 1.1, style/encoding
  Document/Literal, sobre **TLS 1.2 con autenticación mutua** usando el
  certificado digital del contribuyente.
- Servicios síncronos: Recepción DE, Recepción evento, Consulta DE, Consulta RUC.
- Servicios asíncronos: Recepción lote DE, Consulta resultado lote.
- Endpoints (sección 7.10):

  | Servicio | Producción | Test |
  |---|---|---|
  | Recepción DE (sync) | `https://sifen.set.gov.py/de/ws/sync/recibe.wsdl?wsdl` | `https://sifen-test.set.gov.py/de/ws/sync/recibe.wsd?wsdl` |
  | Recepción lote | `…/de/ws/async/recibe-lote.wsdl?wsdl` | ídem en `sifen-test` |
  | Eventos | `…/de/ws/eventos/evento.wsdl?wsdl` | ídem |
  | Consulta lote | `…/de/ws/consultas/consulta-lote.wsdl?wsdl` | ídem |
  | Consulta RUC | `…/de/ws/consultas/consulta-ruc.wsdl?wsdl` | ídem |
  | Consulta DE | `…/de/ws/consultas/consulta.wsdl?wsdl` | ídem |

  (La URL de test de recepción síncrona figura como `recibe.wsd?wsdl` en el
  manual — sin la `l`. Probablemente errata; anotado en PENDIENTE-VERIFICAR.)

- Sincronización horaria: NTP en `aravo1.set.gov.py` y `aravo2.set.gov.py`.
- Respuesta de recepción: `protProcesDE_v150.xsd`, con estado y códigos de
  respuesta. Códigos vistos en el manual, a modo de ejemplo:
  `0420 = CDC inexistente`, `0422 = CDC encontrado`.
- Un DE rechazado puede reenviarse **reutilizando el mismo CDC** si la
  corrección no altera ninguno de los campos que lo componen; si los altera, hay
  que generar un CDC nuevo.
