# facturacion-electronica-py

Genera, firma y valida **facturas electrónicas de Paraguay** según el sistema
SIFEN / e-Kuatiá. El motor está en TypeScript; se usa como aplicación de
escritorio para Windows, como librería o desde la línea de comandos.

Cada factura recorre cinco pasos —CDC → XML → firma → QR → validación contra el
XSD oficial— y queda guardada en una base de datos local.

> **Proyecto de demostración.** El certificado es autofirmado y el receptor es un
> simulador que corre en tu computadora. Los documentos que genera **no tienen
> validez fiscal** y la DNIT no los reconoce. Más abajo está el detalle de qué
> falta para que sirvan de verdad.

---

## Contenido

- [La aplicación de escritorio](#la-aplicación-de-escritorio)
- [Tutorial: de cero a tu primera factura](#tutorial-de-cero-a-tu-primera-factura)
- [Guía de la aplicación](#guía-de-la-aplicación)
- [Dónde quedan tus datos](#dónde-quedan-tus-datos)
- [Por qué esto no es trivial](#por-qué-esto-no-es-trivial)
- [Desde el código](#desde-el-código)
- [Cómo probarlo](#cómo-probarlo)
- [Arquitectura](#arquitectura)
- [Qué está implementado](#qué-está-implementado)
- [Qué NO está implementado](#qué-no-está-implementado)
- [Las limitaciones que importan](#las-limitaciones-que-importan)
- [Seguridad](#seguridad)
- [Dependencias](#dependencias)

---

## La aplicación de escritorio

### Requisitos

| | |
|---|---|
| Sistema | Windows 10 versión 1809 o superior, 64 bits |
| Espacio | ~250 MB |
| Permisos | **No hace falta ser administrador** |
| Otras instalaciones | Ninguna. Node y .NET vienen adentro |

WebView2 hace falta y **ya viene en Windows 11 y en Windows 10 actualizado**. Si
faltara, la aplicación lo detecta al arrancar y te da el enlace de descarga en
vez de fallar sin explicación.

### Instalar

1. Descargá **[FacturacionPy-Setup-0.1.0.exe](https://github.com/BenjaminSVG/facturacion-electronica-py/releases/latest)**
   (66,9 MB) desde la última publicación.
2. Ejecutalo.
3. Windows va a mostrar **"Windows protegió tu PC"**. Es esperable: el
   instalador no está firmado con un certificado de firma de código, que se paga.
   Elegí **Más información → Ejecutar de todas formas**.
4. Aceptá los pasos del asistente. La casilla del acceso directo en el
   escritorio viene marcada.

También se puede armar desde el código: ver
[Compilar la aplicación de escritorio](#compilar-la-aplicación-de-escritorio).

Queda instalado en `%LOCALAPPDATA%\Programs\FacturacionPy`, con su entrada en
**Agregar o quitar programas**.

### Desinstalar

Desde *Agregar o quitar programas*, como cualquier programa.

**El desinstalador nunca borra tus facturas.** Te dice dónde quedaron. Si
reinstalás, vas a encontrar todo como estaba. Borrarlas es una decisión tuya y
hay que hacerla a mano.

---

## Tutorial: de cero a tu primera factura

### 1 · Crear la contraseña

La primera vez que abrís la aplicación te pide crear una contraseña, mínimo 8
caracteres.

Se guarda como **hash con sal (scrypt)**, nunca en claro, y **no se puede
recuperar**. Si la perdés hay que borrar `acceso.json` de la carpeta de datos,
lo que no toca las facturas.

Tras 5 intentos fallidos el acceso se bloquea 30 segundos, y el bloqueo se
duplica con cada fallo posterior hasta un tope de 15 minutos.

### 2 · Cargar la factura

El panel izquierdo trae la factura de ejemplo ya cargada. Podés cambiar lo que
quieras:

- **Timbrado** — número, fecha de emisión, establecimiento, punto de expedición.
- **Numeración automática** — viene marcada. El número lo reserva la base de
  datos dentro de una transacción inmediata, así dos emisiones seguidas no
  pueden repetirlo. Si la destildás, el número lo ponés vos.
- **Emisor** y **Receptor** — RUC, dígito verificador y razón social.
- **Ítems** — descripción, cantidad, precio unitario y tasa de IVA (10 %, 5 % o
  exento). *Agregar ítem* suma filas.

### 3 · Emitir

Botón **Emitir factura**. Vas a ver los cuatro pasos marcarse en verde:

```
● Generado    — CDC 01800000…
● Firmado     — firma verificada
● Validado    — siRecepDE_v150.xsd
● Enviado     — 0260 Autorización del DE satisfactoria (simulado)
```

Si algo falla, el paso queda en rojo **con el motivo concreto**, no con un
"error genérico".

Debajo aparece el CDC partido en sus **once tramos**. Pasá el mouse por cada uno
para ver qué campo es y su identificador del manual (`iTiDE`, `dRucEm`,
`dDVEmi`, …).

### 4 · Mirar el resultado

Cinco pestañas a la derecha:

| Pestaña | Qué muestra |
|---|---|
| **XML** | El `rDE` firmado, formateado y con resaltado de sintaxis |
| **KuDE** | El PDF con el código QR, embebido y descargable |
| **Respuesta** | El SOAP crudo que devolvió el receptor |
| **Reglas** | Qué reglas del capítulo 12 se comprobaron, con su código oficial |
| **Inspector** | Analiza cualquier `rDE`, venga de donde venga |
| **Facturas** | El historial completo, con filtros y descargas |

### 5 · Ver el historial

En la pestaña **Facturas** está todo lo emitido. Por defecto muestra el mes en
curso.

```
┌──────────────────────────────────────────────────────────┐
│ Período [Mes ▾] [2026-08]  Estado [Todos ▾]              │
│ Buscar [CDC, RUC, razón social o nº de documento       ] │
├──────────────────────────────────────────────────────────┤
│ 3 facturas en el período · 23.250.000 Gs. aprobados      │
├──────────────────────────────────────────────────────────┤
│ Nº              Fecha       Receptor          Total      │
│ 001-001-0000003 04/08/2026  Cliente S.R.L.  7.750.000    │
│                             Aprobado        XML  KuDE    │
└──────────────────────────────────────────────────────────┘
```

El buscador filtra por CDC, RUC, razón social o número de documento, y espera a
que dejes de escribir antes de consultar.

### 6 · Descargar un período

El selector de **Período** acepta tres formas:

| Forma | Ejemplo | Qué toma |
|---|---|---|
| **Mes** | `2026-08` | Del 1 al último día real del mes (28, 29, 30 o 31) |
| **Semana** | `2026-W32` | Lunes a domingo, semana **ISO 8601** |
| **Año** | `2026` | Del 1 de enero al 31 de diciembre |

También podés elegir **Todo** y filtrar sólo por estado o texto.

Dos botones:

- **Descargar ZIP del período** — trae el XML firmado y el KuDE en PDF de cada
  factura, más un índice en CSV.

  ```
  facturas-2026-08.zip
  ├── indice.csv
  ├── xml/001-001-0000001_018000000100010010000001…xml
  ├── xml/001-001-0000002_018000000100010010000002…xml
  └── kude/001-001-0000001_018000000100010010000001…pdf
  ```

  Los nombres empiezan por el número de documento, así el ZIP queda ordenado
  como el talonario y no por CDC.

- **Descargar CSV** — sólo el listado, con BOM para que Excel en Windows no
  rompa los acentos.

> **Sobre las semanas.** Se usa ISO 8601: la semana 1 de un año es la que
> contiene su primer jueves. Por eso la semana 1 de 2026 arranca el **29 de
> diciembre de 2025**, y algunos años tienen 53 semanas. Pedir `2026-W54` da
> error en vez de devolver un rango inventado.

Si el período no tiene facturas, te avisa con el nombre del período
("No hay facturas emitidas en enero de 2019") en vez de bajar un archivo vacío.

El tope por descarga es de **5.000 facturas**; más que eso hay que bajarlo por
partes, y te lo dice.

### 7 · Respaldar

**Archivo → Respaldar base de datos…** abre el diálogo de Windows para elegir
dónde guardar. También está el botón *Respaldar base* en la pestaña Facturas,
que guarda en la carpeta de datos con la fecha en el nombre.

La copia se hace con `VACUUM INTO`, que es parte de SQLite: produce una copia
consistente y compactada **con la base abierta**, sin cerrar la aplicación.

---

## Guía de la aplicación

### El Inspector

Es la parte que sirve para algo más que mirar. Pegá un `rDE` **de cualquier
origen** —el tuyo, el de otro sistema, uno que te pasaron— y obtenés:

- validación contra el XSD oficial, sin conexión;
- verificación de la firma;
- el CDC desglosado en sus once tramos;
- el hash del QR recalculado con el CSC que le indiques.

Probá cambiar el CSC: el hash deja de cerrar. O cambiá un dígito del
`dTotGralOpe` dentro del XML: el XSD sigue en verde y la firma se cae. Son dos
comprobaciones independientes y el Inspector lo muestra.

### Menús

| Menú | Opciones |
|---|---|
| **Archivo** | Respaldar base de datos · Abrir carpeta de datos · Salir |
| **Ver** | Recargar (F5) · Acercar (Ctrl +) · Alejar (Ctrl −) · Tamaño normal (Ctrl 0) |
| **Ayuda** | Acerca de · Licencias de terceros |

### Detalles de comportamiento

- **Una sola instancia.** Abrirla dos veces trae la ventana existente al frente
  en vez de abrir una segunda copia, que competiría por la misma base.
- **Sin procesos huérfanos.** El motor corre como proceso hijo atado a un *Job
  Object* de Windows: aunque cierres la aplicación a la fuerza desde el
  Administrador de tareas, no queda un `node.exe` con la base abierta.
- **Se adapta a tu pantalla.** Mide el área útil antes de abrir; en pantallas
  chicas arranca maximizada.
- **No es un navegador.** No abre ventanas nuevas ni navega fuera del servidor
  local, aunque el contenido lo intente.

---

## Dónde quedan tus datos

```
%LOCALAPPDATA%\FacturacionPy\
├── facturas.db      Todas las facturas: XML firmado, KuDE en PDF y estado
├── acceso.json      Hash de la contraseña con su sal. Nunca la contraseña
├── certs\           Certificado de demostración de esta instalación
└── navegador\       Caché del WebView2 (se borra al desinstalar)
```

Esa carpeta **no** está dentro del programa a propósito: sobrevive a desinstalar
y a actualizar. Se llega rápido desde *Archivo → Abrir carpeta de datos*.

La base es **SQLite estándar**: se puede abrir con cualquier herramienta y los
datos son tuyos, no quedan atrapados en un formato propio.

El KuDE se guarda **tal como se emitió** en vez de regenerarse al reimprimir. Es
la representación gráfica de *ese* documento: si mañana cambia el generador, una
reimpresión no puede salir distinta del papel que se entregó.

---

## Por qué esto no es trivial

Emitir una factura electrónica en Paraguay no es "armar un XML". Hay cuatro
cosas que tienen que salir bien y en orden, y cada una depende de la anterior:

1. **El CDC.** Un identificador de 44 caracteres con un dígito verificador
   módulo 11. Si un solo campo está mal armado, el documento entero es inválido
   y además cambia la firma, porque el CDC es el `Id` que la firma referencia.
2. **La firma.** XMLDSig *enveloped* sobre el elemento `DE`, con canonicalización
   exclusiva. Cualquier diferencia de un byte en la canonicalización produce un
   `DigestValue` distinto y el SIFEN rechaza el documento sin decir por qué.
3. **El QR.** Su hash se calcula sobre nueve parámetros concatenados en un orden
   exacto, con dos de ellos convertidos a hexadecimal, más un código secreto que
   nunca puede viajar en la URL. Y necesita el `DigestValue`, o sea que sólo se
   puede armar **después** de firmar.
4. **La validación.** El XSD oficial exige `Signature` y `gCamFuFD` dentro de
   `rDE`, así que un documento sin firmar y sin QR no valida nunca: la validación
   va al final, sobre el documento completo.

Ese encadenamiento —CDC → XML → firma → QR → validación— es el diseño de este
proyecto, no un detalle de implementación.

Y la norma se mueve: el Manual Técnico v150 es de 2019, pero **27 Notas Técnicas**
lo modifican sin cambiar su número de versión. Tres de ellas obligaron a corregir
código de este proyecto; una de esas correcciones cambiaba importes.

---

## Desde el código

```bash
npm install
npm run demo     # http://localhost:3000
```

Sin pasos manuales, sin credenciales y sin conexión al SIFEN. El certificado de
prueba se genera solo la primera vez.

> Requiere **Node 22 o superior**: la persistencia usa `node:sqlite`, que viene
> incluido a partir de esa versión.

`npm run demo` levanta exactamente la misma aplicación que la versión de
escritorio —incluida la contraseña y el historial—, sólo que en el navegador y
en el puerto 3000. No hay dos implementaciones: `demo/servidor.ts` es un
envoltorio de [`src/app/servidor.ts`](src/app/servidor.ts).

### Compilar la aplicación de escritorio

Hace falta el **SDK de .NET 10** y, para el instalador,
[Inno Setup 6](https://jrsoftware.org/isinfo.php).

```powershell
# Arma la carga en instalador\etapa\ (app + node.exe + motor)
powershell -ExecutionPolicy Bypass -File instalador\empaquetar.ps1

# Genera instalador\salida\FacturacionPy-Setup-0.1.0.exe
& "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe" instalador\facturacionpy.iss
```

`empaquetar.ps1` descarga el `node.exe` de la versión fijada, **verifica que sea
la que se pidió**, instala sólo las dependencias de producción y **arranca el
motor desde la etapa** antes de dar por buena la carga. Si no levanta, falla ahí
y no genera un instalador roto.

Lo mismo corre en GitHub Actions al empujar una etiqueta `v*`
([release.yml](.github/workflows/release.yml)): compila, corre las pruebas, arma
el instalador y lo adjunta a la publicación. Un instalador con las pruebas en
rojo no se publica.

La aplicación de escritorio no reimplementa nada: es una cáscara en C# que lanza
el motor TypeScript como proceso hijo y lo muestra en un WebView2. Portar el
CDC, la firma o las fórmulas de IVA a otro lenguaje habría significado
re-derivar algoritmos que ya están verificados contra el manual.

---

## Cómo probarlo

```bash
npm install
npm test           # 184 pruebas
npm run humo       # emisión de punta a punta, con salida legible
npm run demo       # http://localhost:3000
npm run typecheck  # tsc --noEmit en modo strict
```

### Desde la línea de comandos

```bash
# Desglosar un CDC y verificar su dígito verificador
npm run cli -- cdc 01444444017001001001452822017012515873260988

# Emitir la factura de ejemplo, guardar el XML y el KuDE
npm run cli -- emitir --salida factura.xml --kude factura.pdf

# Validar un rDE de cualquier origen: XSD + firma + CDC
npm run cli -- validar factura.xml

# Correr el motor de reglas del capítulo 12 sobre una factura JSON
npm run cli -- reglas mi-factura.json

# Comprobar si el hash de un QR cierra con un CSC dado
npm run cli -- qr "https://ekuatia.set.gov.py/consultas/qr?nVersion=150&..."
```

Todos aceptan `--json` para salida procesable.

### Probar que las pruebas sirven

Cada prueba no trivial de este repo se rompió a propósito al menos una vez para
confirmar que falla. Se puede repetir:

- Cambiá `peso === 11` por `peso === 10` en [`src/core/cdc.ts`](src/core/cdc.ts):
  caen cuatro pruebas, incluida la del caso oficial del manual.
- Cambiá `VERSION_ESQUEMA` de `2` a `1` en
  [`src/almacen/almacen.ts`](src/almacen/almacen.ts): caen 19.
- En [`src/app/periodos.ts`](src/app/periodos.ts), cambiá el 4 de enero por el 1
  en `lunesDeSemanaISO`: cae la prueba de los años que empiezan viernes, sábado
  o domingo.

Ese último caso es instructivo. La primera versión de esa prueba **no** detectaba
el sabotaje: partir del 1 o del 4 de enero da lo mismo salvo en años que empiezan
viernes, sábado o domingo, y no había ninguno entre los casos probados. El
sabotaje encontró el agujero en la prueba, no en el código.

---

## Arquitectura

```
src/
├── core/
│   ├── cdc.ts        Composición del CDC y dígito verificador módulo 11
│   ├── tipos.ts      Tipos de entrada de una factura
│   ├── xml.ts        Armado del rDE v150 y cálculo de IVA, subtotales y totales
│   └── validar.ts    Validación contra los XSD oficiales, offline
├── firma/
│   ├── cert.ts       Certificado de prueba, PKCS#12 y vigencia
│   └── firmar.ts     Firma y verificación XMLDSig
├── kude/
│   ├── qr.ts         Parámetros, hash SHA-256 y URL del QR
│   └── pdf.ts        Representación gráfica en PDF
├── eventos/
│   └── eventos.ts    Cancelación e inutilización, firmadas
├── cliente/
│   ├── simulador.ts  Servidor que imita los WS síncronos del SIFEN
│   ├── receptor.ts   Cliente SOAP: recepción, eventos y consulta
│   ├── lote.ts       Envío asíncrono por lote y consulta de resultado
│   ├── zip.ts        Contenedor ZIP mínimo (el lote viaja comprimido)
│   └── codigos.ts    Catálogo de 367 códigos del capítulo 12
├── almacen/
│   ├── almacen.ts    Persistencia, migraciones, numeración y máquina de estados
│   └── envio.ts      Reintentos con backoff, sólo para lo reintentable
├── app/
│   ├── servidor.ts   Servidor HTTP de la aplicación y su API
│   ├── acceso.ts     Contraseña maestra: scrypt, sal y bloqueo por intentos
│   ├── periodos.ts   Año, mes y semana ISO 8601 a rangos de fecha
│   └── rutas.ts      Carpeta de datos según el sistema operativo
├── reglas/
│   └── motor.ts      Motor de reglas de validación del capítulo 12
├── cli.ts            Línea de comandos (node:util parseArgs)
├── emitir.ts         Orquestación de los cinco pasos
└── ejemplo.ts        Datos de ejemplo, todos inventados

escritorio/FacturacionPy/   Cáscara de escritorio (C# / WPF / WebView2)
├── MainWindow.xaml(.cs)    Ventana, menús y arranque
├── ProcesoMotor.cs         Lanza el motor y lo ata a un Job Object
├── Rutas.cs                Ubicación del node empaquetado y de los datos
└── App.xaml(.cs)           Instancia única

instalador/
├── empaquetar.ps1          Arma la carga y comprueba que arranca
├── facturacionpy.iss       Instalador Inno Setup
└── aviso.txt               Lo que se lee antes de instalar

schemas/             XSD oficiales, tal como se descargaron
demo/                Interfaz: HTML, CSS y JavaScript a mano, sin bundler
docs/                Investigación, fuentes, notas técnicas y pendientes
test/                184 pruebas, todo verificable sin servicios externos
```

### La API del servidor

Todo pasa por HTTP en `127.0.0.1`, con un token de sesión que se entrega recién
al acertar la contraseña.

| Ruta | Qué hace |
|---|---|
| `GET /api/acceso/estado` | Si ya hay contraseña definida y si está bloqueado |
| `POST /api/acceso/definir` | Define la contraseña la primera vez → token |
| `POST /api/acceso/entrar` | Valida la contraseña → token |
| `POST /api/acceso/cambiar` | Cambia la contraseña (exige la actual) |
| `POST /api/emitir` | Emite, guarda y envía |
| `POST /api/inspeccionar` | Analiza un `rDE` de cualquier origen |
| `GET /api/facturas` | Historial con filtros y paginado |
| `GET /api/facturas/:cdc/xml` | El XML firmado guardado |
| `GET /api/facturas/:cdc/kude` | El KuDE tal como se emitió |
| `GET /api/facturas.csv` | Listado del período en CSV |
| `GET /api/facturas.zip` | XML + KuDE + índice del período |
| `POST /api/respaldo` | Copia la base con `VACUUM INTO` |
| `GET /api/salud` | Para que la cáscara sepa que arrancó |

---

## Comandos

| Comando | Qué hace |
|---|---|
| `npm run demo` | Levanta la aplicación y el receptor simulado |
| `npm test` | Corre las 184 pruebas |
| `npm run humo` | Prueba de humo de punta a punta (la que corre CI) |
| `npm run cli -- <comando>` | Línea de comandos (ver arriba) |
| `npm run cert:demo` | Regenera el certificado de prueba |
| `npm run typecheck` | `tsc --noEmit` en modo `strict` |

Variables de entorno:

| Variable | Para qué |
|---|---|
| `SIFEN_MODO` | `simulado` (por defecto) o `real` |
| `SIFEN_AMBIENTE` | Con `real`: `produccion` cambia el endpoint de test |
| `FACTURAPY_DATOS` | Sobreescribe la carpeta de datos |
| `FACTURAPY_CERTS` | Sobreescribe la carpeta del certificado |
| `PORT` | Puerto del servidor (`0` toma uno libre) |

---

## Qué está implementado

**Documento**

- **Factura electrónica** (`iTiDE = 1`), en guaraníes, condición contado, ítems
  gravados al 10 %, al 5 %, exentos o **gravados parcialmente**.
- **CDC** y su dígito verificador, con el caso del Manual Técnico como prueba.
- **XML `rDE` versión 150** completo, que valida contra `siRecepDE_v150.xsd`.
- Cálculo de IVA, subtotales y totales **según la Nota Técnica 13**, que
  reemplazó las fórmulas del manual en junio de 2023.
- **Modo contingencia** (`iTipEmi = 2`).

**Firma**

- **XMLDSig** con los algoritmos que exige el manual y `KeyInfo` limitado a
  `X509Certificate`.
- **Certificados PKCS#12** (`.p12`/`.pfx`), que es como los entregan los PSC.
- Comprobación de **vigencia del certificado** antes de firmar (§7.8 b).
- La verificación no se conforma con que el criptograma cierre: comprueba que lo
  firmado sea **el** `DE` que cuelga del `rDE`. Sin eso, un documento con el `DE`
  original escondido en otra rama y uno falsificado en su lugar pasaría como
  válido — es la envoltura de firma XML, y hay una prueba que la reproduce.

**Servicios**

- **Recepción síncrona** de DE.
- **Envío por lote asíncrono** y consulta de resultado. El `xDE` es base64 de un
  ZIP, armado con `node:zlib` sin dependencias.
- **Eventos**: cancelación e inutilización, firmados y validados contra
  `siRecepEvento_v150.xsd`.
- **Consulta de DE por CDC**.
- **Receptor simulado** que responde con las estructuras de los XSD oficiales y
  **no puede emitir un código que no esté en el catálogo**.

**Operación**

- **Persistencia y máquina de estados** con `node:sqlite`: generado → firmado →
  enviado → aprobado/rechazado → cancelado, con transiciones comprobadas.
- **Migraciones versionadas** con `PRAGMA user_version`: una base vieja se pone
  al día sola al abrirla, sin perder lo que tiene, y cada migración va en su
  propia transacción.
- **Numeración secuencial segura** por punto de expedición, con transacción
  inmediata e índice único: dos emisiones concurrentes no pueden duplicar.
- **Historial** con búsqueda por CDC, RUC, razón social o número, filtros por
  estado y por período, y paginado.
- **Descargas por año, mes o semana ISO 8601**, en ZIP (XML + KuDE + índice) o
  CSV.
- **Respaldo en caliente** con `VACUUM INTO`.
- **Reenvío idempotente**: decide si se puede reutilizar el CDC según §6.
- **Reintentos con backoff** sólo para lo que es reintentable (`0161`, `0162` y
  fallos de red). Un rechazo de esquema no se reintenta.
- **Motor de reglas** del capítulo 12, declarativo, con el código oficial de cada
  regla y la lista explícita de las que **no** se pueden comprobar sin el padrón.

**Aplicación de escritorio**

- Instalador para Windows sin permisos de administrador, con acceso directo en
  el escritorio y entrada en Agregar o quitar programas.
- **Contraseña maestra** con scrypt, sal por instalación y bloqueo progresivo
  por intentos fallidos.
- Instancia única, sin procesos huérfanos, y ventana que se adapta a la pantalla.
- El desinstalador **nunca borra las facturas**.

**KuDE**

- PDF con el QR, el CDC en once grupos de cuatro y los totales, guardado tal
  como se emitió para poder reimprimirlo idéntico.

---

## Qué NO está implementado

- Otros tipos de documento: nota de crédito (`iTiDE = 5`), nota de débito (`6`),
  autofactura (`4`), nota de remisión (`7`). El mapeo ya está confirmado, así que
  es trabajo pendiente, no un bloqueo.
- Eventos del receptor: conformidad, disconformidad, desconocimiento,
  notificación, nominación.
- Consulta de RUC y consulta masiva de RUC.
- Ficheros de clientes y de productos: hoy cada factura se carga a mano.
- Series en la numeración, moneda extranjera, descuentos, anticipos, comisiones
  y redondeo.
- **Conexión real al SIFEN.** El modo real está escrito y documentado pero
  **nunca fue probado**: hace falta un certificado de contribuyente para el TLS
  con autenticación mutua.
- Versiones para macOS y Linux. El motor es multiplataforma —la carpeta de datos
  ya contempla los tres sistemas—, pero la cáscara y el instalador son de
  Windows.

---

## Las limitaciones que importan

**El certificado es autofirmado.** La firma es criptográficamente válida y
verifica, pero el SIFEN la rechazaría porque valida la cadena de confianza contra
los PSC habilitados en Paraguay. En producción va el certificado del
contribuyente; sólo cambia de dónde salen la clave y el certificado.

**El simulador no es el SIFEN.** Comprueba esquema y firma. El SIFEN real valida
además el timbrado contra el padrón, la titularidad y la cadena del certificado,
la LCR, la secuencialidad y cientos de reglas más. Que la aplicación diga
"Aprobado" no significa que el SIFEN lo aprobaría.

**La contraseña no cifra la base.** Impide que otra persona abra la aplicación,
que es lo que protege. Pero `facturas.db` sigue siendo un SQLite legible con
cualquier herramienta: quien tenga acceso al disco puede leerlo sin pasar por la
contraseña. Cifrar la base entera se evaluó y se descartó — `node:sqlite` no
soporta SQLCipher, y descifrar a un archivo temporal deja los datos en claro en
disco y expuestos a un corte de luz.

**El instalador no está firmado.** SmartScreen va a advertir. Firmar requiere un
certificado de firma de código, que se paga.

**El módulo 11 tiene dos puntos ciegos.** Un cambio de un solo dígito pasa
desapercibido si cae en una posición de peso 11 (las posiciones 3, 13, 23 y 33) o
si mueve el resto entre 0 y 1, que colapsan al mismo dígito verificador. No es un
defecto de esta implementación —reproduce el ejemplo oficial— sino del algoritmo,
y hay una prueba que caracteriza exactamente los dos casos.

**Las 27 Notas Técnicas ya se leyeron**, pero la serie sigue viva: la NT 27 es de
marzo de 2026. Hay que repetir el cruce cuando la DNIT publique una nueva.

**No se probó en una máquina limpia.** El instalador se armó para ser
autosuficiente y se probó instalando, usando y desinstalando, pero siempre en una
máquina que ya tenía .NET, Node y WebView2. Que no dependa de ellos es por
diseño, no por comprobación.

---

## Documentación

- [docs/INVESTIGACION.md](docs/INVESTIGACION.md) — qué es el CDC, cómo se firma,
  qué lleva el QR, cómo es el ciclo de envío.
- [docs/FUENTES.md](docs/FUENTES.md) — la fuente oficial de cada decisión de esquema.
- [docs/NOTAS-TECNICAS.md](docs/NOTAS-TECNICAS.md) — las 27 notas, una por una,
  y qué cambió en el código por cada una.
- [docs/PENDIENTE-VERIFICAR.md](docs/PENDIENTE-VERIFICAR.md) — lo que no se pudo
  confirmar y por qué.
- [docs/ROADMAP.md](docs/ROADMAP.md) — mejoras planificadas y qué se decidió no
  construir.
- [PLAN.md](PLAN.md) — alcance, orden de construcción y riesgos.

---

## Seguridad

No hay ninguna credencial, certificado real ni RUC real en el repositorio. El
RUC de ejemplo es `80000001-0` y el timbrado `12345678`: inventados y con pinta
de inventados. El directorio `certs/` está en `.gitignore`.

El CSC de la demostración es el que aparece en el ejemplo del propio Manual
Técnico (`ABCD0000…`). En producción lo entrega el SIFEN y **no se versiona
nunca**: si se filtra, cualquiera puede falsificar el QR de un documento.

**El servidor escucha sólo en `127.0.0.1`**, nunca en la red. Toda la API exige
un token de sesión de 32 bytes aleatorios que se genera en cada arranque y se
entrega únicamente a quien acierta la contraseña. No se inyecta en la página ni
se escribe en el registro de salida: hacerlo sería una puerta de atrás al
control de acceso.

---

## Dependencias

Cinco en tiempo de ejecución, todas porque la librería estándar no llega:

| Paquete | Para qué |
|---|---|
| `xmllint-wasm` | Validar contra XSD. Node no valida XSD; esto es libxml2 en WASM, sin compilación nativa ni Java |
| `xml-crypto` | Canonicalización exclusiva y armado del `SignedInfo` de XMLDSig |
| `node-forge` | Certificados X.509 y PKCS#12 (`node:crypto` genera claves, no certificados) |
| `qrcode` | Codificación ISO/IEC 18004 |
| `pdfkit` | Generación del PDF |

Más `typescript` y `tsx` en desarrollo. **No se distribuyen**: la aplicación
instalada ejecuta los `.ts` directamente con el quitado de tipos que trae Node,
sin paso de compilación.

Del lado de la cáscara, sólo `Microsoft.Web.WebView2`.

Se resolvieron **con la librería estándar** cosas que suelen traer dependencia:
persistencia y migraciones (`node:sqlite`), contraseña (`node:crypto`), CLI
(`node:util`), los contenedores ZIP (`node:zlib`), las pruebas (`node:test`), el
servidor (`node:http`) y las pruebas basadas en propiedades (generador propio de
25 líneas). El frontend es HTML, CSS y JavaScript a mano, sin bundler.

---

## Licencia

MIT — ver [LICENSE](LICENSE).

**Qué no cubre.** La licencia se aplica al código de este proyecto. No alcanza a:

- El Manual Técnico del SIFEN, sus Notas Técnicas ni los esquemas XSD publicados
  por la Dirección Nacional de Ingresos Tributarios (DNIT, antes SET) de la
  República del Paraguay. Esos documentos son de su autoría y se rigen por sus
  propias condiciones. Los XSD de [`schemas/`](schemas/) se incluyen **sin
  modificación alguna**, para poder validar sin conexión.
- Las bibliotecas de terceros que se distribuyen con la aplicación. Sus licencias
  están en [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).

Este software **no está habilitado por la DNIT** y los documentos que genera no
tienen validez fiscal.
