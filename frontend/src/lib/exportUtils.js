/**
 * Piezas compartidas para exportar a Excel (archivo descargado), PDF (ventana con
 * HTML propio que se manda a imprimir) y JPG (el mismo HTML como imagen).
 */

import { formatHora12 } from './fecha';

const MESES_CORTOS = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];
const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

export const fmtMoneda = (n) =>
  new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(n ?? 0);


// "Lunes, 03 Ago 2026"
export const fechaLarga = (fecha) => {
  if (!fecha) return '—';
  const d = new Date(fecha);
  const dd = String(d.getDate()).padStart(2, '0');
  return `${DIAS[d.getDay()]}, ${dd} ${MESES_CORTOS[d.getMonth()]} ${d.getFullYear()}`;
};

// "2026-08-27" (para nombres de archivo y fechas del Excel).
export const fechaISO = (fecha) => {
  if (!fecha) return '';
  const d = new Date(fecha);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${mm}-${dd}`;
};

// Convierte un texto en algo apto para nombre de archivo.
export const slug = (s) =>
  (s || 'export')
    .toString()
    .normalize('NFD').replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '') || 'export';

// Descarga un archivo hecho en el navegador (Excel de los reportes).
export const descargarArchivo = (nombre, contenido, mime) => {
  const blob = new Blob([contenido], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = nombre;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
};

// ── PDF (impresión del navegador) ───────────────────────────
export const esc = (s) =>
  String(s ?? '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const formatFechaImpresion = () => `${fechaLarga(new Date())} a las ${formatHora12(new Date())}`;

// Hoja de estilos común para los documentos imprimibles (cortes, ventas e inventario).
const ESTILOS = `
  * { box-sizing: border-box; }
  body { font-family: -apple-system, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;
         color: #1a2230; margin: 0; padding: 32px; font-size: 14px; line-height: 1.45;
         font-variant-numeric: tabular-nums; }
  header { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px;
           border-bottom: 2px solid #1a2230; padding-bottom: 14px; margin-bottom: 24px; }
  header .marca { font-size: 14px; color: #1b3a5c; font-weight: 700; }
  header h1 { font-size: 24px; margin: 2px 0 0; letter-spacing: -0.01em; }
  header .sub { color: #4a5565; font-size: 13.5px; text-align: right; }
  h2 { font-size: 16px; margin: 0; }
  .seccion { font-size: 15px; font-weight: 700; margin: 28px 0 8px; }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  .r { text-align: right; }
  .ok { color: #2563eb; } .neg { color: #b42318; } .pos { color: #1f7a41; }
  /* Corte: cifras del cierre arriba, Ingresos | Egresos y movimientos, firmas */
  .corte { margin-bottom: 36px; font-variant-numeric: tabular-nums; }
  .corte-head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px;
                border-bottom: 1px solid #d9dee5; padding-bottom: 8px; margin-bottom: 16px; }
  .corte-head .hora { color: #4a5565; font-size: 13px; }
  .corte .seccion { font-size: 15px; margin: 0 0 6px; }
  .cifras { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); border: 1px solid #d9dee5;
            border-radius: 8px; margin-bottom: 24px; page-break-inside: avoid; }
  .cifras > div { padding: 11px 14px; border-left: 1px solid #d9dee5; }
  .cifras > div:first-child { border-left: 0; }
  .cifras p { margin: 0; }
  .cifras .k { font-size: 13px; color: #4a5565; }
  .cifras .v { font-size: 20px; font-weight: 700; margin-top: 2px; white-space: nowrap; }
  .cifras .s { font-size: 12.5px; color: #4a5565; margin-top: 1px; }
  .cifras .dif-cuadra, .cifras .dif-sobra { color: #1f7a41; font-weight: 600; }
  .cifras .dif-falta { color: #b42318; font-weight: 600; }
  .dos { display: grid; grid-template-columns: 1fr 1fr; gap: 28px; align-items: start; }
  .dos table + .seccion { margin-top: 24px; }
  .desglose td { padding: 7px 0; border-bottom: 1px solid #eceff3; vertical-align: baseline; }
  .desglose .tot td { font-weight: 700; font-size: 14px; border-top: 2px solid #1f2937; border-bottom: none; padding-top: 9px; }
  .desglose .subtot td { font-weight: 700; border-bottom: 1px solid #d9dee5; }
  .desglose .dif td { font-weight: 700; }
  /* Encabezado de subgrupo dentro de un desglose (p. ej. "Por concepto"). */
  .desglose .sub td { padding-top: 14px; font-weight: 600; color: #1b3a5c; border-bottom: 1px solid #d9dee5; }
  .desglose .nota { display: block; font-size: 12px; color: #4a5565; }
  .desglose .nota td { padding-top: 6px; font-size: 12px; color: #4a5565; border-bottom: none; }
  .movs th { text-align: left; font-size: 12.5px; font-weight: 600; color: #4a5565;
             border-bottom: 1px solid #1f2937; padding: 6px 0; }
  .movs th.r { text-align: right; }
  .movs td { padding: 7px 0; border-bottom: 1px solid #eceff3; vertical-align: baseline; }
  .movs td.hora { width: 76px; white-space: nowrap; padding-right: 8px; }
  .movs .quien { display: block; font-size: 12px; color: #4a5565; }
  .firmas { display: grid; grid-template-columns: 1fr 1fr; gap: 40px; margin-top: 32px; font-size: 13px;
            page-break-inside: avoid; }
  .firma .rayita { border-bottom: 1px solid #1f2937; height: 34px; }
  .firma p { margin: 6px 0 0; }
  .firma .rol { color: #4a5565; }
  .firma .obs { color: #4a5565; }
  .resumen th, .resumen td { padding: 7px 6px; border-bottom: 1px solid #eceff3; vertical-align: baseline; }
  .resumen th:first-child, .resumen td:first-child { padding-left: 0; }
  .resumen th:last-child, .resumen td:last-child { padding-right: 0; }
  .resumen thead th { text-align: left; border-bottom: 1px solid #1a2230; color: #4a5565;
                      font-size: 12.5px; font-weight: 600; }
  .resumen thead th.r { text-align: right; }
  .resumen tfoot td { font-weight: 700; border-top: 2px solid #1a2230; border-bottom: none; }
  .resumen tr.cancelada td { color: #6b7280; }
  .resumen tr.pendiente td { background: #fffbeb; }
  .resumen .tachado { text-decoration: line-through; }
  .resumen .chip { display: inline-block; margin-left: 6px; font-size: 10px; font-weight: 700;
                   color: #b45309; background: #fef3c7; border-radius: 9999px; padding: 1px 6px; }
  .aviso { font-size: 12.5px; color: #4a5565; margin: 0 0 10px; }
  footer { display: flex; justify-content: space-between; gap: 12px; margin-top: 32px; padding-top: 10px;
           border-top: 1px solid #d9dee5; color: #4a5565; font-size: 12px; }
  @media print { body { padding: 0; } @page { margin: 16mm; } }
`;

/** Cabecera, cuerpo y pie del documento (sin <html>): lo comparten la impresión y el JPG. */
const contenidoDocumento = ({ titulo, subtitulo, cuerpo }) => `
  <header>
    <div>
      <div class="marca">Lavandería El Sol</div>
      <h1>${esc(titulo)}</h1>
    </div>
    ${subtitulo ? `<div class="sub">${esc(subtitulo)}</div>` : ''}
  </header>
  ${cuerpo}
  <footer><span>Lavandería El Sol</span><span>Generado el ${esc(formatFechaImpresion())}</span></footer>`;

// Abre una ventana con el documento (cabecera + cuerpo HTML) y lanza la
// impresión (Guardar como PDF). `cuerpo` es HTML ya escapado por quien lo arma.
export function imprimirDocumento({ titulo, subtitulo, cuerpo }) {
  const win = window.open('', '_blank');
  if (!win) {
    alert('El navegador bloqueó la ventana de impresión. Habilita las ventanas emergentes para exportar a PDF.');
    return;
  }
  win.document.write(`<!DOCTYPE html>
<html lang="es"><head><meta charset="utf-8"><title>${esc(titulo)}</title>
<style>${ESTILOS}</style></head>
<body>${contenidoDocumento({ titulo, subtitulo, cuerpo })}
</body></html>`);
  win.document.close();
  win.focus();
  const lanzar = () => { try { win.print(); } catch { /* ventana cerrada */ } };
  if (win.document.readyState === 'complete') setTimeout(lanzar, 200);
  else win.onload = () => setTimeout(lanzar, 200);
}

// ── JPG (el mismo documento, como imagen) ───────────────────

/** ESTILOS limitados a `.doc-jpg` (body pasa a ser el contenedor; sin @media print). */
const estilosAcotados = () =>
  ESTILOS.replace(/\/\*[\s\S]*?\*\//g, '').replace(/@media print[^\n]*\n/, '')
    .replace(/(^|})\s*([^{}@]+){/g, (_, cierre, selectores) =>
      `${cierre}\n${selectores.split(',').map((sel) => {
        const t = sel.trim();
        return t === 'body' ? '.doc-jpg' : `.doc-jpg ${t === '*' ? '*' : t}`;
      }).join(', ')} {`);

/** Ajustes para la imagen vertical del celular: todo en una columna y cifras de dos en dos. */
const ESTILOS_VERTICAL = `
  .doc-jpg { padding: 28px; }
  .doc-jpg header { flex-direction: column; align-items: flex-start; gap: 6px; }
  .doc-jpg header .sub { text-align: left; }
  .doc-jpg .corte-head { flex-direction: column; align-items: flex-start; gap: 2px; }
  .doc-jpg .cifras { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .doc-jpg .cifras > div:nth-child(odd) { border-left: 0; }
  .doc-jpg .cifras > div:nth-child(n+3) { border-top: 1px solid #d9dee5; }
  .doc-jpg .dos { grid-template-columns: 1fr; gap: 0; }
  .doc-jpg .dos > div + div { margin-top: 40px; }
  .doc-jpg .dos table + .seccion { margin-top: 40px; }
  .doc-jpg .desglose .sub td { padding-top: 28px; }
  .doc-jpg .firmas { gap: 20px; }
  .doc-jpg footer { flex-direction: column; gap: 2px; }`;

/* La fecha y la hora del corte suben a la cabecera, debajo del título. */
const ESTILOS_HEAD_EN_CABECERA = `
  .doc-jpg header .corte-head { border-bottom: 0; padding-bottom: 0; margin: 10px 0 0; }
  .doc-jpg header > div > .sub { text-align: left; margin-top: 2px; }`;

/* Hay una imagen armándose (evita el doble toque). */
let generandoJpg = false;

/**
 * Guarda el documento (el mismo de imprimir) como JPG: en el celular abre la
 * hoja de compartir (Guardar imagen); en la computadora lo descarga.
 * @param {{ titulo: string, subtitulo?: string, cuerpo: string, nombre: string }} doc
 */
export async function guardarDocumentoJpg({ titulo, subtitulo, cuerpo, nombre }) {
  /* Doble toque: la segunda hoja de compartir fallaría con la primera abierta. */
  if (generandoJpg) return;
  generandoJpg = true;
  try {
    await armarYGuardarJpg({ titulo, subtitulo, cuerpo, nombre });
  } finally {
    generandoJpg = false;
  }
}

/**
 * Arma el documento como JPG fuera de la pantalla, sin compartirlo.
 * @returns {Promise<File>}
 */
export async function armarDocumentoJpg({ titulo, subtitulo, cuerpo, nombre }) {
  const { toBlob } = await import('html-to-image');
  const caja = document.createElement('div');
  /* En el celular sale vertical (angosta, una columna); en la computadora, ancho de hoja. */
  const vertical = window.matchMedia?.('(max-width: 767px)').matches;
  caja.style.cssText = `position:fixed;left:-10000px;top:0;width:${vertical ? 300 : 900}px;`;
  /* Tailwind (preflight) quita lo negrita de h1/h2; en la hoja impresa sí la tienen. */
  caja.innerHTML = `<style>${estilosAcotados()} .doc-jpg h1, .doc-jpg h2 { font-weight: 700; }
    ${vertical ? ESTILOS_VERTICAL : ''} ${ESTILOS_HEAD_EN_CABECERA}</style>
    <div class="doc-jpg" style="background:#fff">${contenidoDocumento({ titulo, subtitulo, cuerpo })}</div>`;
  /* Un solo corte: el subtítulo (de quién fue el turno) y luego la fecha y hora van bajo el título. */
  const head = caja.querySelector('.corte-head');
  if (head && caja.querySelectorAll('.corte-head').length === 1) {
    const izquierda = caja.querySelector('header > div');
    const sub = caja.querySelector('header > .sub');
    if (sub) izquierda.appendChild(sub);
    izquierda.appendChild(head);
  }
  document.body.appendChild(caja);
  try {
    const blob = await toBlob(caja.querySelector('.doc-jpg'), {
      type: 'image/jpeg', quality: 0.92, pixelRatio: 2,
      backgroundColor: '#ffffff', cacheBust: true, skipFonts: true,
    });
    if (!blob) throw new Error('sin imagen');
    return new File([blob], `${nombre}.jpg`, { type: 'image/jpeg' });
  } finally {
    caja.remove();
  }
}

/** Arma la imagen y la comparte o descarga. */
async function armarYGuardarJpg({ titulo, subtitulo, cuerpo, nombre }) {
  const archivo = await armarDocumentoJpg({ titulo, subtitulo, cuerpo, nombre });
  const esCelular = window.matchMedia?.('(pointer: coarse)').matches;
  if (esCelular && navigator.canShare?.({ files: [archivo] })) {
    try {
      await navigator.share({ files: [archivo], title: titulo });
      return;
    } catch (err) {
      /* Cancelar la hoja de compartir no es error. */
      if (err?.name === 'AbortError') return;
      /* Sin permiso (tardó en armarse la imagen): se descarga. */
      if (err?.name !== 'NotAllowedError') throw err;
    }
  }
  descargarArchivo(archivo.name, archivo, 'image/jpeg');
}

/**
 * Comparte un JPG ya armado (hoja de compartir del celular) o lo descarga en la
 * computadora. Debe llamarse directo desde el toque: si se arma antes de
 * compartir, el celular puede negar el permiso.
 * @returns {Promise<'compartido'|'descargado'|'cancelado'>}
 */
export async function compartirJpg(archivo, titulo) {
  const esCelular = window.matchMedia?.('(pointer: coarse)').matches;
  if (esCelular && navigator.canShare?.({ files: [archivo] })) {
    try {
      await navigator.share({ files: [archivo], title: titulo });
      return 'compartido';
    } catch (err) {
      if (err?.name === 'AbortError') return 'cancelado';
      throw err;
    }
  }
  descargarArchivo(archivo.name, archivo, 'image/jpeg');
  return 'descargado';
}
