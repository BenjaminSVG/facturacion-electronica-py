// Frontend de la aplicación. JavaScript plano: toda la lógica de SIFEN corre en
// el servidor, así que acá sólo hay formulario, fetch y pintado del resultado.

// --- Sesión ------------------------------------------------------------------

// El token se guarda sólo en memoria. En `localStorage` sobreviviría al cierre
// de la ventana y quedaría legible para cualquiera que abra la aplicación.
let token = '';

/** Toda llamada a la API pasa por acá, para no olvidarse el token en ninguna. */
async function api(ruta, opciones = {}) {
  const respuesta = await fetch(ruta, {
    ...opciones,
    headers: {
      'content-type': 'application/json',
      ...(token === '' ? {} : { 'x-token': token }),
      ...(opciones.headers ?? {}),
    },
  });

  // Si el servidor se reinició, el token viejo ya no vale: se vuelve a pedir la
  // contraseña en vez de dejar la pantalla a medio cargar.
  if (respuesta.status === 401 && token !== '') {
    token = '';
    mostrarAcceso('Se cerró la sesión. Ingresá la contraseña de nuevo.');
  }
  return respuesta;
}

/** Como `api`, pero devolviendo el JSON y lanzando con el mensaje del servidor. */
async function apiJson(ruta, opciones) {
  const respuesta = await api(ruta, opciones);
  const cuerpo = await respuesta.json();
  if (!respuesta.ok) throw new Error(cuerpo.error ?? 'La operación falló.');
  return cuerpo;
}

const ITEMS_INICIALES = [
  { descripcion: 'Desarrollo de software a medida', cantidad: 1, precioUnitario: 5500000, tasaIVA: 10 },
  { descripcion: 'Soporte técnico mensual', cantidad: 3, precioUnitario: 750000, tasaIVA: 10 },
];

const contenedorItems = document.getElementById('items');
const formulario = document.getElementById('formulario');
const botonEmitir = document.getElementById('emitir');

// La fecha de emisión arranca en ahora. Con una fecha fija en el HTML, toda
// factura nueva caía en el pasado y no aparecía al filtrar por el mes en curso.
{
  const ahora = new Date();
  const dosDigitos = (n) => String(n).padStart(2, '0');
  document.getElementById('fechaEmision').value =
    `${ahora.getFullYear()}-${dosDigitos(ahora.getMonth() + 1)}-${dosDigitos(ahora.getDate())}` +
    `T${dosDigitos(ahora.getHours())}:${dosDigitos(ahora.getMinutes())}:${dosDigitos(ahora.getSeconds())}`;
}

function crearFilaItem(item) {
  const fila = document.createElement('div');
  fila.className = 'fila-item';
  fila.innerHTML = `
    <label>Descripción<input name="descripcion" value="${item.descripcion}" required /></label>
    <label>Cant.<input name="cantidad" type="number" min="1" step="1" value="${item.cantidad}" required /></label>
    <label>Precio unitario<input name="precioUnitario" type="number" min="0" step="1" value="${item.precioUnitario}" required /></label>
    <label>IVA
      <select name="tasaIVA">
        <option value="10"${item.tasaIVA === 10 ? ' selected' : ''}>10%</option>
        <option value="5"${item.tasaIVA === 5 ? ' selected' : ''}>5%</option>
        <option value="0"${item.tasaIVA === 0 ? ' selected' : ''}>Exento</option>
      </select>
    </label>
    <button type="button" class="quitar secundario" aria-label="Quitar ítem">×</button>`;

  fila.querySelector('.quitar').addEventListener('click', () => {
    if (contenedorItems.children.length > 1) fila.remove();
  });
  return fila;
}

for (const item of ITEMS_INICIALES) contenedorItems.append(crearFilaItem(item));

document.getElementById('agregar-item').addEventListener('click', () => {
  contenedorItems.append(
    crearFilaItem({ descripcion: '', cantidad: 1, precioUnitario: 0, tasaIVA: 10 }),
  );
});

// Pestañas
for (const boton of document.querySelectorAll('.pestanas button')) {
  boton.addEventListener('click', () => {
    for (const otro of document.querySelectorAll('.pestanas button')) {
      otro.classList.remove('activa');
      otro.setAttribute('aria-selected', 'false');
    }
    for (const panel of document.querySelectorAll('.contenido-pestana')) panel.classList.add('oculto');
    boton.classList.add('activa');
    boton.setAttribute('aria-selected', 'true');
    document.getElementById(boton.dataset.panel).classList.remove('oculto');
  });
}

function marcarPaso(nombre, estado, detalle) {
  const elemento = document.querySelector(`[data-paso="${nombre}"]`);
  elemento.classList.remove('ok', 'error');
  if (estado) elemento.classList.add(estado);
  elemento.querySelector('small').textContent = detalle ? `— ${detalle}` : '';
}

function reiniciarPasos() {
  for (const nombre of ['generado', 'firmado', 'validado', 'enviado']) marcarPaso(nombre, null, '');
}

const guaranies = new Intl.NumberFormat('es-PY', { maximumFractionDigits: 0 });

/** Resaltado mínimo del XML: etiquetas, atributos y valores. */
function resaltarXML(xml) {
  const escapado = xml
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  // Se resalta etiqueta por etiqueta y, dentro de cada una, primero los
  // atributos y después el nombre. Al revés, el `class="etiqueta"` que inserta
  // el propio resaltador vuelve a caer en la expresión de atributos.
  return escapado.replace(/&lt;[\s\S]*?&gt;/g, (etiqueta) => {
    if (etiqueta.startsWith('&lt;?')) return `<span class="declaracion">${etiqueta}</span>`;
    return etiqueta
      .replace(/([\w:.-]+)="([^"]*)"/g, '<span class="atributo">$1</span>=<span class="valor">"$2"</span>')
      .replace(/^(&lt;\/?)([\w:.-]+)/, '$1<span class="etiqueta">$2</span>');
  });
}

/** Indenta el XML para que se pueda leer: el firmado viene en una sola línea. */
function formatearXML(xml) {
  const conSaltos = xml.replace(/></g, '>\n<');
  let sangria = 0;
  return conSaltos
    .split('\n')
    .map((linea) => {
      if (/^<\/[^>]+>/.test(linea)) sangria = Math.max(0, sangria - 1);
      const resultado = '  '.repeat(sangria) + linea;
      const abre = /^<[^/?!][^>]*[^/]>$/.test(linea);
      if (abre) sangria += 1;
      return resultado;
    })
    .join('\n');
}

// Etiquetas de los tramos del CDC, con el identificador de campo del manual.
const CAMPOS_CDC = {
  tipoDocumento: 'Tipo de documento (C002)',
  rucEmisor: 'RUC del emisor (D101)',
  dvRucEmisor: 'DV del emisor (D102)',
  establecimiento: 'Establecimiento (C005)',
  puntoExpedicion: 'Punto de expedición (C006)',
  numeroDocumento: 'Número de documento (C007)',
  tipoContribuyente: 'Tipo de contribuyente (D103)',
  fechaEmision: 'Fecha de emisión (D002)',
  tipoEmision: 'Tipo de emisión (B002)',
  codigoSeguridad: 'Código de seguridad (B004)',
  dv: 'Dígito verificador (A003)',
};

function pintarTramosCDC(desglose) {
  const contenedor = document.getElementById('cdc-tramos');
  contenedor.textContent = '';
  if (!desglose) return;

  for (const [campo, valor] of Object.entries(desglose)) {
    const span = document.createElement('span');
    span.className = 'tramo';
    span.dataset.campo = campo;
    span.tabIndex = 0;
    span.title = `${CAMPOS_CDC[campo] ?? campo}: ${valor}`;
    span.textContent = valor;
    contenedor.append(span);
  }
}

function pintarReglas(reglas) {
  const lista = document.getElementById('reglas');
  lista.textContent = '';

  if (!reglas || reglas.incumplimientos.length === 0) {
    const li = document.createElement('li');
    li.className = 'ok';
    li.textContent = 'No se incumple ninguna de las reglas implementadas.';
    lista.append(li);
    return;
  }

  for (const i of reglas.incumplimientos) {
    const li = document.createElement('li');
    li.className = 'fallo';
    li.innerHTML =
      `<span class="codigo">${i.id} · ${i.codigo ?? 'sin código'}</span> — ${escaparHTML(i.mensaje)}` +
      `<span class="detalle">${escaparHTML(i.detalle)}</span>` +
      `<span class="fuente">${escaparHTML(i.fuente)}</span>`;
    lista.append(li);
  }
}

function escaparHTML(texto) {
  return String(texto).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// --- Inspector ---------------------------------------------------------------

let ultimoXML = '';

document.getElementById('usar-emitido').addEventListener('click', () => {
  document.getElementById('xml-inspector').value = ultimoXML;
});

document.getElementById('inspeccionar').addEventListener('click', async () => {
  const destino = document.getElementById('resultado-inspector');
  const xml = document.getElementById('xml-inspector').value;
  const csc = document.getElementById('csc-inspector').value;

  destino.textContent = 'Inspeccionando…';
  try {
    const respuesta = await api('/api/inspeccionar', {
      method: 'POST',
      body: JSON.stringify({ xml, csc }),
    });
    const r = await respuesta.json();
    if (!respuesta.ok) {
      destino.textContent = r.error ?? 'No se pudo inspeccionar.';
      return;
    }

    const filas = [
      ['CDC', `${r.cdc || '(no encontrado)'} ${r.cdcValido ? '✓' : '✗'}`],
      ['XSD', r.validacion.valido ? '✓ válido' : `✗ ${r.validacion.errores.map((e) => e.mensaje).join(' · ')}`],
      ['Firma', r.firma.valida ? '✓ verifica' : `✗ ${r.firma.motivo ?? ''}`],
    ];

    if (r.desglose) {
      for (const [campo, valor] of Object.entries(r.desglose)) {
        filas.push([CAMPOS_CDC[campo] ?? campo, valor]);
      }
    }

    if (r.qr) {
      filas.push(['QR hash informado', r.qr.hashInformado]);
      filas.push(['QR hash recalculado', r.qr.hashRecalculado]);
      filas.push(['QR', r.qr.coincide ? '✓ cierra con el CSC dado' : '✗ no coincide']);
    } else {
      filas.push(['QR', 'el documento no trae dCarQR']);
    }

    destino.innerHTML =
      '<table class="tabla-inspector"><tbody>' +
      filas.map(([k, v]) => `<tr><th>${escaparHTML(k)}</th><td>${escaparHTML(v)}</td></tr>`).join('') +
      '</tbody></table>';
  } catch (error) {
    destino.textContent = error.message;
  }
});

formulario.addEventListener('submit', async (evento) => {
  evento.preventDefault();
  reiniciarPasos();
  botonEmitir.disabled = true;
  botonEmitir.textContent = 'Emitiendo…';

  const datos = Object.fromEntries(new FormData(formulario).entries());
  datos.items = [...contenedorItems.children].map((fila) => ({
    descripcion: fila.querySelector('[name="descripcion"]').value,
    cantidad: Number(fila.querySelector('[name="cantidad"]').value),
    precioUnitario: Number(fila.querySelector('[name="precioUnitario"]').value),
    tasaIVA: Number(fila.querySelector('[name="tasaIVA"]').value),
  }));

  datos.numeracionAutomatica = document.getElementById('numeracionAutomatica').checked;

  try {
    const respuesta = await api('/api/emitir', {
      method: 'POST',
      body: JSON.stringify(datos),
    });
    const resultado = await respuesta.json();

    if (!respuesta.ok) {
      marcarPaso('generado', 'error', resultado.error);
      return;
    }

    marcarPaso('generado', 'ok', `CDC ${resultado.cdc.slice(0, 8)}…`);
    marcarPaso(
      'firmado',
      resultado.firma.valida ? 'ok' : 'error',
      resultado.firma.valida ? 'firma verificada' : resultado.firma.motivo,
    );
    marcarPaso(
      'validado',
      resultado.validacion.valido ? 'ok' : 'error',
      resultado.validacion.valido
        ? 'siRecepDE_v150.xsd'
        : resultado.validacion.errores.map((e) => e.mensaje).join(' · '),
    );
    marcarPaso(
      'enviado',
      resultado.receptor.estado === 'Aprobado' ? 'ok' : 'error',
      `${resultado.receptor.codigo} ${resultado.receptor.mensaje} (${resultado.modo})`,
    );

    ultimoXML = resultado.xml;
    pintarTramosCDC(resultado.desglose);
    pintarReglas(resultado.reglas);

    document.getElementById('resumen').classList.remove('oculto');
    document.getElementById('cdc').textContent = resultado.cdc.replace(/(.{4})/g, '$1 ').trim();
    document.getElementById('total').textContent = `${guaranies.format(resultado.totales.totalGeneral)} Gs.`;
    document.getElementById('total-iva').textContent = `${guaranies.format(resultado.totales.totalIVA)} Gs.`;
    document.getElementById('protocolo').textContent = resultado.receptor.protocoloAutorizacion;

    document.getElementById('xml').innerHTML = resaltarXML(formatearXML(resultado.xml));
    document.getElementById('respuesta').innerHTML = resaltarXML(
      formatearXML(resultado.receptor.xmlRespuesta),
    );

    const pdf = `data:application/pdf;base64,${resultado.kudeBase64}`;
    const marco = document.getElementById('kude');
    marco.src = pdf;
    marco.classList.remove('oculto');
    document.getElementById('kude-vacio').classList.add('oculto');
    const enlace = document.getElementById('descargar-kude');
    enlace.href = pdf;
    enlace.classList.remove('oculto');
  } catch (error) {
    marcarPaso('generado', 'error', error.message);
  } finally {
    botonEmitir.disabled = false;
    botonEmitir.textContent = 'Emitir factura';
  }

  // Lo recién emitido tiene que aparecer en el historial sin recargar.
  if (token !== '') void cargarFacturas();
});

// --- Pantalla de acceso ------------------------------------------------------

const capaAcceso = document.getElementById('acceso');
const formAcceso = document.getElementById('acceso-form');
const textoAcceso = document.getElementById('acceso-texto');
const errorAcceso = document.getElementById('acceso-error');
const botonAcceso = document.getElementById('acceso-boton');
const campoContrasena = document.getElementById('acceso-contrasena');
const campoRepetir = document.getElementById('acceso-repetir');

/** `true` la primera vez: en vez de entrar, hay que definir la contraseña. */
let definiendo = false;

function mostrarAcceso(mensaje) {
  capaAcceso.classList.remove('oculto');
  document.body.classList.add('bloqueado');
  if (mensaje !== undefined) {
    errorAcceso.textContent = mensaje;
    errorAcceso.classList.remove('oculto');
  }
  campoContrasena.value = '';
  campoRepetir.value = '';
  campoContrasena.focus();
}

async function prepararAcceso() {
  try {
    const estado = await (await fetch('/api/acceso/estado')).json();
    definiendo = !estado.definida;

    document.getElementById('acceso-campo-actual').classList.remove('oculto');
    document.getElementById('acceso-campo-repetir').classList.toggle('oculto', !definiendo);

    textoAcceso.textContent = definiendo
      ? 'Es la primera vez que abrís la aplicación. Elegí una contraseña de al menos 8 caracteres para proteger tus facturas.'
      : 'Ingresá tu contraseña para continuar.';
    botonAcceso.textContent = definiendo ? 'Crear contraseña' : 'Entrar';
    botonAcceso.disabled = false;

    if (estado.bloqueado) {
      const segundos = Math.ceil(estado.esperaMs / 1000);
      errorAcceso.textContent = `Demasiados intentos fallidos. Esperá ${segundos} segundos.`;
      errorAcceso.classList.remove('oculto');
      botonAcceso.disabled = true;
      setTimeout(() => void prepararAcceso(), estado.esperaMs + 500);
    }

    campoContrasena.focus();
  } catch {
    textoAcceso.textContent = 'No se pudo contactar al servidor de la aplicación.';
  }
}

formAcceso.addEventListener('submit', async (evento) => {
  evento.preventDefault();
  errorAcceso.classList.add('oculto');

  if (definiendo && campoContrasena.value !== campoRepetir.value) {
    errorAcceso.textContent = 'Las dos contraseñas no coinciden.';
    errorAcceso.classList.remove('oculto');
    return;
  }

  botonAcceso.disabled = true;
  botonAcceso.textContent = 'Comprobando…';

  try {
    const respuesta = await fetch(definiendo ? '/api/acceso/definir' : '/api/acceso/entrar', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ contrasena: campoContrasena.value }),
    });
    const cuerpo = await respuesta.json();

    if (!respuesta.ok) {
      errorAcceso.textContent =
        cuerpo.intentosRestantes !== undefined && cuerpo.intentosRestantes > 0
          ? `${cuerpo.error} Quedan ${cuerpo.intentosRestantes} intentos.`
          : cuerpo.error;
      errorAcceso.classList.remove('oculto');
      campoContrasena.value = '';
      campoContrasena.focus();
      // Si el fallo agotó los intentos, `prepararAcceso` pinta el bloqueo.
      if (cuerpo.intentosRestantes === 0) void prepararAcceso();
      return;
    }

    token = cuerpo.token;
    capaAcceso.classList.add('oculto');
    document.body.classList.remove('bloqueado');
    void cargarFacturas();
  } catch (error) {
    errorAcceso.textContent = error.message;
    errorAcceso.classList.remove('oculto');
  } finally {
    botonAcceso.disabled = false;
    botonAcceso.textContent = definiendo ? 'Crear contraseña' : 'Entrar';
  }
});

void prepararAcceso();

// --- Historial de facturas ---------------------------------------------------

const tipoPeriodo = document.getElementById('tipo-periodo');
const valorMes = document.getElementById('valor-mes');
const valorSemana = document.getElementById('valor-semana');
const valorAnio = document.getElementById('valor-anio');
const filtroEstado = document.getElementById('filtro-estado');
const filtroBuscar = document.getElementById('filtro-buscar');
const cuerpoTabla = document.getElementById('cuerpo-facturas');
const resumenFacturas = document.getElementById('resumen-facturas');
const indicadorPagina = document.getElementById('indicador-pagina');

const POR_PAGINA = 25;
let pagina = 1;

// El período arranca en el mes en curso, que es lo que uno quiere ver al abrir.
{
  const hoy = new Date();
  const mes = String(hoy.getMonth() + 1).padStart(2, '0');
  valorMes.value = `${hoy.getFullYear()}-${mes}`;
  valorAnio.value = String(hoy.getFullYear());
  // `input type="week"` quiere AAAA-Wnn; se calcula la semana ISO del día de hoy.
  valorSemana.value = semanaISOde(hoy);
}

/**
 * Semana ISO de una fecha, en el formato `AAAA-Wnn` que pide el campo.
 *
 * Mismo criterio que el servidor (`src/app/periodos.ts`): la semana 1 es la que
 * contiene el primer jueves. Se calcula corriendo la fecha al jueves de su
 * semana y mirando en qué año cae ese jueves.
 */
function semanaISOde(fecha) {
  const jueves = new Date(Date.UTC(fecha.getFullYear(), fecha.getMonth(), fecha.getDate()));
  const diaISO = jueves.getUTCDay() === 0 ? 7 : jueves.getUTCDay();
  jueves.setUTCDate(jueves.getUTCDate() + 4 - diaISO);

  const anio = jueves.getUTCFullYear();
  const primeroDeEnero = new Date(Date.UTC(anio, 0, 1));
  const semana = Math.ceil(((jueves - primeroDeEnero) / 86400000 + 1) / 7);
  return `${anio}-W${String(semana).padStart(2, '0')}`;
}

/** El período elegido, en el formato que entiende el servidor. */
function periodoActual() {
  if (tipoPeriodo.value === 'mes') return valorMes.value;
  if (tipoPeriodo.value === 'semana') return valorSemana.value;
  if (tipoPeriodo.value === 'anio') return valorAnio.value;
  return '';
}

/** Los filtros de la pantalla como cadena de consulta. */
function consultaFiltros(extra = {}) {
  const parametros = new URLSearchParams();
  const periodo = periodoActual();
  if (periodo !== '') parametros.set('periodo', periodo);
  if (filtroEstado.value !== '') parametros.set('estado', filtroEstado.value);
  if (filtroBuscar.value.trim() !== '') parametros.set('buscar', filtroBuscar.value.trim());
  for (const [clave, valor] of Object.entries(extra)) parametros.set(clave, valor);
  return parametros;
}

const ETIQUETAS_ESTADO = {
  generado: 'Generado',
  firmado: 'Firmado',
  enviado: 'Enviado',
  aprobado: 'Aprobado',
  rechazado: 'Rechazado',
  cancelado: 'Cancelado',
};

/** AAAAMMDD a DD/MM/AAAA, que es como se lee una fecha en Paraguay. */
function fechaLegible(texto) {
  if (typeof texto !== 'string' || texto.length !== 8) return '—';
  return `${texto.slice(6, 8)}/${texto.slice(4, 6)}/${texto.slice(0, 4)}`;
}

async function cargarFacturas() {
  if (token === '') return;
  cuerpoTabla.innerHTML = '<tr><td colspan="6">Cargando…</td></tr>';

  try {
    const parametros = consultaFiltros({ pagina: String(pagina), porPagina: String(POR_PAGINA) });
    const datos = await apiJson(`/api/facturas?${parametros}`);

    if (datos.documentos.length === 0) {
      cuerpoTabla.innerHTML =
        '<tr><td colspan="6">No hay facturas emitidas en este período.</td></tr>';
      resumenFacturas.textContent = '';
      indicadorPagina.textContent = '';
      return;
    }

    cuerpoTabla.innerHTML = datos.documentos
      .map(
        (d) => `
        <tr>
          <td class="mono">${escaparHTML(`${d.establecimiento}-${d.puntoExpedicion}-${d.numeroDocumento}`)}</td>
          <td>${fechaLegible(d.fechaEmision)}</td>
          <td>
            ${escaparHTML(d.nombreReceptor ?? '—')}
            <small class="mono">${escaparHTML(d.rucReceptor ?? '')}</small>
          </td>
          <td class="numero">${d.total === null ? '—' : guaranies.format(d.total)}</td>
          <td><span class="marca-estado ${d.estado}">${ETIQUETAS_ESTADO[d.estado] ?? d.estado}</span></td>
          <td class="acciones">
            <a href="/api/facturas/${d.cdc}/xml?t=${encodeURIComponent(token)}" download>XML</a>
            <a href="/api/facturas/${d.cdc}/kude?t=${encodeURIComponent(token)}" target="_blank" rel="noopener">KuDE</a>
          </td>
        </tr>`,
      )
      .join('');

    const total = datos.total;
    const paginas = Math.max(1, Math.ceil(total / POR_PAGINA));
    const monto = datos.estadisticas.montoTotal;
    resumenFacturas.textContent =
      `${total} factura${total === 1 ? '' : 's'} en el período · ` +
      `${guaranies.format(monto)} Gs. aprobados en total`;
    indicadorPagina.textContent = `Página ${datos.pagina} de ${paginas}`;

    document.getElementById('pagina-anterior').disabled = datos.pagina <= 1;
    document.getElementById('pagina-siguiente').disabled = datos.pagina >= paginas;
  } catch (error) {
    cuerpoTabla.innerHTML = `<tr><td colspan="6">${escaparHTML(error.message)}</td></tr>`;
    resumenFacturas.textContent = '';
  }
}

// Cambiar de tipo de período muestra el campo que corresponde.
tipoPeriodo.addEventListener('change', () => {
  document.getElementById('campo-mes').classList.toggle('oculto', tipoPeriodo.value !== 'mes');
  document
    .getElementById('campo-semana')
    .classList.toggle('oculto', tipoPeriodo.value !== 'semana');
  document.getElementById('campo-anio').classList.toggle('oculto', tipoPeriodo.value !== 'anio');
  pagina = 1;
  void cargarFacturas();
});

for (const control of [valorMes, valorSemana, valorAnio, filtroEstado]) {
  control.addEventListener('change', () => {
    pagina = 1;
    void cargarFacturas();
  });
}

// El buscador espera a que dejes de escribir: una consulta por tecla es ruido.
let esperaBusqueda;
filtroBuscar.addEventListener('input', () => {
  clearTimeout(esperaBusqueda);
  esperaBusqueda = setTimeout(() => {
    pagina = 1;
    void cargarFacturas();
  }, 250);
});

document.getElementById('pagina-anterior').addEventListener('click', () => {
  if (pagina > 1) {
    pagina -= 1;
    void cargarFacturas();
  }
});

document.getElementById('pagina-siguiente').addEventListener('click', () => {
  pagina += 1;
  void cargarFacturas();
});

/**
 * Descarga un archivo del servidor.
 *
 * El token va en la URL porque una descarga la hace el navegador, no `fetch`, y
 * no hay forma de ponerle cabeceras. Es aceptable acá: el servidor escucha sólo
 * en el loopback y la URL nunca sale de esta máquina.
 */
async function descargar(ruta, boton) {
  const original = boton.textContent;
  boton.disabled = true;
  boton.textContent = 'Preparando…';

  try {
    // Se pide primero por `fetch` para poder mostrar el error del servidor en
    // vez de abrir una pestaña con un JSON de error.
    const respuesta = await api(ruta);
    if (!respuesta.ok) {
      const cuerpo = await respuesta.json();
      alert(cuerpo.error ?? 'No se pudo preparar la descarga.');
      return;
    }

    const blob = await respuesta.blob();
    const nombre = /filename="([^"]+)"/.exec(
      respuesta.headers.get('content-disposition') ?? '',
    )?.[1];

    const url = URL.createObjectURL(blob);
    const enlace = document.createElement('a');
    enlace.href = url;
    enlace.download = nombre ?? 'facturas';
    enlace.click();
    URL.revokeObjectURL(url);
  } catch (error) {
    alert(error.message);
  } finally {
    boton.disabled = false;
    boton.textContent = original;
  }
}

document.getElementById('descargar-zip').addEventListener('click', (evento) => {
  void descargar(`/api/facturas.zip?${consultaFiltros()}`, evento.currentTarget);
});

document.getElementById('descargar-csv').addEventListener('click', (evento) => {
  void descargar(`/api/facturas.csv?${consultaFiltros()}`, evento.currentTarget);
});

document.getElementById('respaldar').addEventListener('click', async (evento) => {
  const boton = evento.currentTarget;
  boton.disabled = true;
  try {
    const { archivo } = await apiJson('/api/respaldo', { method: 'POST', body: '{}' });
    alert(`Respaldo guardado en:\n${archivo}`);
  } catch (error) {
    alert(error.message);
  } finally {
    boton.disabled = false;
  }
});

/**
 * Respalda en una ruta elegida con el diálogo nativo de Windows.
 *
 * La llama el menú «Archivo → Respaldar» de la aplicación de escritorio: C#
 * pone el diálogo de archivo, que el navegador no puede dar, y la página pone
 * el token de sesión, que C# no tiene.
 */
window.respaldarEn = async (destino) => {
  if (token === '') {
    alert('Ingresá la contraseña antes de respaldar.');
    return;
  }
  try {
    const { archivo } = await apiJson('/api/respaldo', {
      method: 'POST',
      body: JSON.stringify({ destino }),
    });
    alert(`Respaldo guardado en:\n${archivo}`);
  } catch (error) {
    alert(`No se pudo respaldar:\n${error.message}`);
  }
};
