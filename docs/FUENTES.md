# Fuentes

Todo lo que este proyecto afirma sobre el esquema de SIFEN sale de acá.
Consultado el **2026-08-02**.

## Documentos oficiales

| # | Documento | Versión / fecha | URL |
|---|---|---|---|
| F1 | Manual Técnico SIFEN | Versión 150, 10/09/2019 (publicación vigente 13/06/2023) | https://www.dnit.gov.py/documents/20123/420592/Manual+T%C3%A9cnico+Versi%C3%B3n+150.pdf |
| F2 | Índice de XSD publicados | — | https://ekuatia.set.gov.py/sifen/xsd/ |
| F3 | `siRecepDE_v150.xsd` | v150 | https://ekuatia.set.gov.py/sifen/xsd/siRecepDE_v150.xsd |
| F4 | `DE_v150.xsd` | v150 | https://ekuatia.set.gov.py/sifen/xsd/DE_v150.xsd |
| F5 | `DE_Types_v150.xsd` | v150 | https://ekuatia.set.gov.py/sifen/xsd/DE_Types_v150.xsd |
| F6 | `protProcesDE_v150.xsd` | v150 | https://ekuatia.set.gov.py/sifen/xsd/protProcesDE_v150.xsd |
| F7 | `WS_SiRecepDE_v150.xsd` | v150 | https://ekuatia.set.gov.py/sifen/xsd/WS_SiRecepDE_v150.xsd |
| F8 | `xmldsig-core-schema.xsd` | — | https://ekuatia.set.gov.py/sifen/xsd/xmldsig-core-schema.xsd |
| F9 | Página de Documentación Técnica de e-Kuatiá (lista Manual v150 + Notas Técnicas 001–027) | consultada 2026-08-02 | https://www.dnit.gov.py/web/e-kuatia/documentacion-tecnica |
| F10 | Notas Técnicas NT_E_KUATIA_001 a 027 | 2019–2026 | `https://www.dnit.gov.py/documents/20123/420595/NT_E_KUATIA_0NN_MT_V150.pdf` — análisis en [NOTAS-TECNICAS.md](NOTAS-TECNICAS.md) |
| F11 | Manual Técnico versión 141 | 09/2018 | https://www.dnit.gov.py/documents/20123/420592/Manual+T%C3%A9cnico+Versi%C3%B3n+141.pdf |
| F12 | Guía de Pruebas para e-Kuatiá | 13/12/2024 | https://www.dnit.gov.py/documents/20123/424160/Guia+de+Pruebas+para+e-kuatia.pdf |

Los XSD descargados están versionados en [`../schemas/`](../schemas/) tal como
se bajaron, sin modificar.

## Decisión de esquema → fuente

| Decisión | Fuente |
|---|---|
| Versión del formato = `150`, elemento raíz `rDE`, namespace `http://ekuatia.set.gov.py/sifen/xsd` | F3, F4 (`complexType rDE`, `dVerFor` patrón `[1][5][0]`) |
| Orden y cardinalidad de los hijos de `DE` (`dDVId`, `dFecFirma`, `dSisFact`, `gOpeDE`, `gTimb`, `gDatGralOpe`, `gDtipDE`, `gTotSub`, `gCamGen`, `gCamDEAsoc`) | F4 (`complexType tDE`) |
| CDC como atributo `Id` de `DE`, tipo `tCDC`, 44 chars, patrón `[0-9]{2}([0-9]{7}[0-9A-D])[0-9]{34}` | F4 (`tDE/@Id`), F5 (`simpleType tCDC`) |
| CDC: ejemplo oficial `01444444017001001001452822017012515873260988` | F1 §10.1 |
| CDC: composición campo a campo (2-8-1-3-3-7-1-8-1-9-1) | F1 §10.1, tabla normativa. Está publicada como imagen dentro del PDF; se extrajo el XObject de la página 57 y se copió a [imagenes/cdc-composicion.png](imagenes/cdc-composicion.png) |
| DV del CDC por módulo 11 | F1 §10.2 y campo A003 `dDVId` ("Según algoritmo módulo 11") |
| Pesos y regla concreta del módulo 11 | **No documentados en F1**; el enlace oficial a `digito-verificador.pdf` está caído. Algoritmo clásico validado contra el ejemplo de F1 → ver PENDIENTE-VERIFICAR |
| RUC con letras → convertir a valor ASCII para el cálculo | F1, tabla de campos, observación del campo A002 |
| Reglas de `dCodSeg` (9 dígitos, aleatorio, no secuencial, ≠ `dNumDoc`) | F1 §10.3 |
| Firma XMLDSig enveloped sobre el elemento `DE`, `Reference URI="#<CDC>"` | F1 §7.6 |
| Algoritmos de firma (c14n, rsa-sha256, exc-c14n, sha256) | F1 §7.6 (ejemplo de XML firmado) y §7.7 |
| `KeyInfo` sólo con `X509Certificate`; elementos prohibidos | F1 §7.6 |
| RSA 2048, X.509 v3, Base64, SHA-2 | F1 §7.7 y Tabla E §7.9 |
| Contenido, orden y formato de los parámetros del QR | F1 §13.8.2 y §13.8.3 |
| QR: hex de `dFeEmiDE` y `DigestValue`; SHA-256 con CSC concatenado; `cHashQR` | F1 §13.8.3, §13.8.4 |
| QR: URL base producción/test; escape de `&` a `&amp;` en `dCarQR` | F1 §13.8.2, §13.8.4.4, §13.8.4.5 |
| QR: vector de prueba (datos + CSC `ABCD…` + hash `97ddbb3c…`) | F1 §13.8.4 |
| QR: ISO/IEC 18004, 25 mm mínimo, campo J002 | F1 §13.8.1 |
| Endpoints de los servicios web, producción y test | F1 §7.10 |
| SOAP 1.2, TLS 1.2 con autenticación mutua, Document/Literal | F1 §7.9 (Tabla E), §8 |
| Estructura del protocolo de respuesta de recepción | F6 |
| `iTiDE = 1` → Factura electrónica | F5 (`tdDesTiDE`, única enumeración habilitada) y F1 §10.1 (la tabla del ejemplo rotula el `01` como "Factura electrónica") |
| `dBasGravIVA` = [100 × EA008 × E733] / [10000 + (E734 × E733)] | **NT 13** (F10), reemplaza la fórmula de F1 |
| `dBasExe` = [100 × EA008 × (100 − E733)] / [10000 + (E734 × E733)] si E731=4; 0 en los demás casos | **NT 13** (F10) |
| `dSubExe` suma también E737 de los ítems gravados parciales; `dSub5`/`dSub10` suman (E735+E736) de los gravados parciales | **NT 13** (F10) |
| `iTipIDRec`/`dNumIDRec` no se informan si `iNatRec=1` **o** `iTiOpe=4` | **NT 2** (F10) |
| Umbral de 7.000.000 Gs para receptor innominado (rechazo 1321) | **NT 24** (F10), reemplaza el de 35.000.000 de la NT 21 |
| `dCantProSer` con hasta 10 dígitos enteros | **NT 23** (F10) |
| `dTotBruOpeItem` = precio unitario × cantidad | F1, tabla de campos, observación de E727 |
| `dTotOpeItem` = (precio − descuentos − anticipos) × cantidad | F1, observación de EA008/EA009 |
| `dLiqIVAItem` = E735 × (E734/100); 0 si exonerado o exento | F1, observación de E736 |
| `dSubExo` = suma de EA008 con `iAfecIVA=2` | F1, observación de F003 |
| `dTotOpe` = F002+F003+F004+F005 | F1, observación de F008 |
| `dTotGralOpe` = F008 − F013 + F025 | F1, observación de F014 |
| `dTotIVA` = F015 + F016 − F036 − F037 + F026 | F1, observación de F017 |
| `dBaseGrav5` / `dBaseGrav10` = sumas de E735 por tasa; `dTBasGraIVA` = su suma | F1, observaciones de F018–F020 |
| Orden de los campos de `gTotSub` | F4 (`complexType tgTotSub`) |
| Estructura del KuDE: encabezado, ítems, totales, consulta en SIFEN y QR | F1 §13.4 a §13.4.4 |
| CDC del KuDE en once grupos de cuatro | F1 §13.4.4 |
| Formato libre de papel para el KuDE | F1 §13.5 |
| SOAP `rEnviDe` con `dId` y `xDE`; respuesta `rRetEnviDe`/`rProtDe` | F7, y ejemplo SOAP de F1 §7.4 |
| `dEstRes` ∈ {Aprobado, Aprobado con observación, Rechazado} | F1, campo PP050 |
| Código `0260` "Autorización del DE satisfactoria" | F1 §12.3.1.3 (BC01) |
| Código `0100` "Fallo de schema XML del área de datos" | F1 §12.2.3 (AB01) |
| Código `0141` firma distinta de la calculada | F1 §12.2.5 (AD02) |
| Código `0160` "XML malformado" | F1 §12.2.6 (AE01) |
| Reutilización del CDC al reenviar un DE rechazado | F1 §6 |
