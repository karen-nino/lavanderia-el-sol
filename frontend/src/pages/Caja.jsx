import { useState, useEffect, useCallback, useRef } from 'react';
import { useSearchParams } from 'react-router-dom';
import { createPortal } from 'react-dom';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { esAdmin as esAdminFn, esAdminMain as esAdminMainFn } from '../lib/roles';
import FondoApertura from '../components/FondoApertura';
import ConPesos from '../components/ConPesos';
import { ES_DEMO } from '../lib/entorno';
import RecuadrosCaja from '../components/RecuadrosCaja';
import FichasCorte from '../components/FichasCorte';
import { desgloseCaja } from '../lib/desgloseCaja';
import MenuExportar from '../components/MenuExportar';
import { formatHora12 } from '../lib/fecha';
import { imprimirCortes, descargarCortesExcel, guardarCorteJpg } from '../lib/exportCorte';
import { slug } from '../lib/exportUtils';

/** Nombre del JPG de un corte: fecha y, si lo hay, quién abrió el turno. */
const nombreJpgCorte = (c, fecha) =>
  ['corte', slug(fecha), c.usuario_apertura && slug(c.usuario_apertura)].filter(Boolean).join('-');
import SucursalBar from '../components/SucursalBar';
import EnviarCorteModal from '../components/EnviarCorteModal';

const fmt = (n) =>
  new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'MXN' }).format(n ?? 0);

// Ej.: 12 de Agosto, 6:57 p.m.
const fmtHora = (fecha) => {
  if (!fecha) return '—';
  return formatHora12(fecha);
};

// Ej.: Lunes, 03 Ago 26
const fmtFechaCorta = (fecha) => {
  if (!fecha) return '—';
  const d = new Date(fecha);
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const diaSem = cap(d.toLocaleDateString('es-MX', { weekday: 'long' }));
  const dd = String(d.getDate()).padStart(2, '0');
  const mes = cap(d.toLocaleDateString('es-MX', { month: 'short' }).replace('.', ''));
  const yy = String(d.getFullYear()).slice(-2);
  return `${diaSem}, ${dd} ${mes} ${yy}`;
};

/** Lunes de la semana de una fecha (clave para agrupar por semana). */
const inicioSemana = (fecha) => {
  const d = new Date(fecha);
  d.setHours(0, 0, 0, 0);
  const dow = (d.getDay() + 6) % 7; // 0 = lunes
  d.setDate(d.getDate() - dow);
  return d;
};

// ¿Dos fechas caen en el mismo día calendario?
const mismoDia = (a, b) => {
  const x = new Date(a), y = new Date(b);
  return x.getFullYear() === y.getFullYear()
    && x.getMonth() === y.getMonth()
    && x.getDate() === y.getDate();
};
// Nombre del día de la semana capitalizado (Lunes, Martes, …).
const nombreDia = (d) => {
  const s = d.toLocaleDateString('es-MX', { weekday: 'long' });
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/**
 * Encabezado de semana, lunes a domingo: "Semana del 05 - 11 de Enero 2026";
 * con el mes o el año que cruza cuando cambia.
 */
const fmtSemanaHeader = (fecha) => {
  const lunes = inicioSemana(fecha);
  const domingo = new Date(lunes);
  domingo.setDate(domingo.getDate() + 6);
  const dd = (d) => String(d.getDate()).padStart(2, '0');
  const mes = (d) => {
    const m = d.toLocaleDateString('es-MX', { month: 'long' });
    return m.charAt(0).toUpperCase() + m.slice(1);
  };
  if (lunes.getFullYear() !== domingo.getFullYear()) {
    return `Semana del ${dd(lunes)} de ${mes(lunes)} ${lunes.getFullYear()} - ${dd(domingo)} de ${mes(domingo)} ${domingo.getFullYear()}`;
  }
  const anio = domingo.getFullYear();
  return lunes.getMonth() === domingo.getMonth()
    ? `Semana del ${dd(lunes)} - ${dd(domingo)} de ${mes(domingo)} ${anio}`
    : `Semana del ${dd(lunes)} de ${mes(lunes)} - ${dd(domingo)} de ${mes(domingo)} ${anio}`;
};

/** Filtros del historial (como en Ventas). Abre en "Hoy"; el mes se elige de un desplegable. */
const PERIODOS = [
  { id: 'hoy',    label: 'Hoy' },
  { id: 'ayer',   label: 'Ayer' },
  { id: 'semana', label: 'Esta semana' },
  { id: 'semana_pasada', label: 'Semana pasada' },
  { id: 'mes',    label: 'Mes' },
  { id: 'anio',   label: 'Este año' },
  { id: 'custom', label: 'Personalizado' },
];

// Nombres de meses capitalizados (Enero … Diciembre).
const MESES = Array.from({ length: 12 }, (_, i) => {
  const m = new Date(2020, i, 1).toLocaleDateString('es-MX', { month: 'long' });
  return m.charAt(0).toUpperCase() + m.slice(1);
});

/** Rango [desde, hasta) del periodo; null = sin filtro (personalizado sin fechas). */
const rangoDePeriodo = (periodo, anio, mes, desde, hasta) => {
  const ahora = new Date();
  const hoy0 = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
  switch (periodo) {
    case 'hoy':
      return { desde: hoy0, hasta: new Date(hoy0.getTime() + 86400000) };
    case 'ayer':
      return { desde: new Date(hoy0.getFullYear(), hoy0.getMonth(), hoy0.getDate() - 1), hasta: hoy0 };
    case 'semana':
    case 'semana_pasada': {
      // La pasada: el lunes de 7 días antes.
      const l = inicioSemana(ahora);
      if (periodo === 'semana_pasada') l.setDate(l.getDate() - 7);
      const f = new Date(l); f.setDate(f.getDate() + 7);
      return { desde: l, hasta: f };
    }
    case 'mes':
      return { desde: new Date(anio, mes, 1), hasta: new Date(anio, mes + 1, 1) };
    case 'anio':
      return { desde: new Date(anio, 0, 1), hasta: new Date(anio + 1, 0, 1) };
    case 'custom': {
      if (!desde || !hasta) return null;
      const d = new Date(`${desde}T00:00:00`);
      const h = new Date(`${hasta}T00:00:00`); h.setDate(h.getDate() + 1);
      return { desde: d, hasta: h };
    }
    default:
      return null;
  }
};

/** Pestañas. "Corte" abre la caja si está cerrada y hace el corte si está abierta. */
const TABS = [
  { id: 'movimientos', label: 'Movimientos' },
  { id: 'corte',       label: 'Corte' },
  { id: 'historial',   label: 'Historial' },
];

/** Íconos de los botones de la cabecera (como los de Notas). */
const ICONO_TAB = {
  historial:   'M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z',
  movimientos: 'M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4',
  corte:       'M9 6a3 3 0 11-6 0 3 3 0 016 0zm0 12a3 3 0 11-6 0 3 3 0 016 0zM20 4L8.12 15.88M14.47 14.48L20 20M8.12 8.12L12 12',
};

function Spinner() {
  return (
    <div className="flex justify-center py-12">
      <div className="w-8 h-8 border-4 border-blue border-t-transparent rounded-full animate-spin" />
    </div>
  );
}

function ErrorBox({ message }) {
  if (!message) return null;
  return (
    <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg px-4 py-3 text-sm">
      {message}
    </div>
  );
}

function EmptyState({ children }) {
  return <p className="text-sm text-gray-400 text-center py-10">{children}</p>;
}

// ── Apertura (se ve dentro de Corte con la caja cerrada) ───────
function Apertura({ data, onAbrir }) {
  const { usuario } = useAuth();
  // En la demo cualquiera captura el fondo, como un admin.
  const admin = esAdminFn(usuario?.rol) || ES_DEMO;
  const sugerida = data?.apertura_sugerida ?? null;
  const [monto, setMonto] = useState('');
  const [notas, setNotas] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  // La caja inicial viene del corte anterior. Se ajusta durante el render (no en
  // un efecto) cuando cambia ese corte; la clave evita repetirlo y respeta lo que
  // se escriba.
  const claveSugerida = sugerida ? `${sugerida.corte?.id ?? ''}:${sugerida.monto}` : null;
  const [claveAplicada, setClaveAplicada] = useState(null);
  if (claveSugerida && claveSugerida !== claveAplicada) {
    setClaveAplicada(claveSugerida);
    setMonto(String(sugerida.monto));
  }

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api.post('/caja/abrir', { monto_inicial: Number(monto), notas });
      setNotas('');
      onAbrir();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  return (
    // Formulario corto: desde tablet va centrado en una tarjeta, no estirado.
    <form onSubmit={submit} className="space-y-4 md:max-w-xl md:mx-auto md:rounded-2xl md:border md:border-gray-200 md:bg-white md:p-8 md:space-y-5">
      <p className="text-sm text-gray-500 md:text-base md:text-gray-600">No hay una caja abierta.</p>
      <ErrorBox message={error} />
      <FondoApertura sugerida={sugerida} admin={admin} monto={monto} onMonto={setMonto} />
      <div>
        <label className="block text-sm font-medium text-gray-700 mb-1">Nota (opcional)</label>
        <textarea
          rows={4} value={notas} onChange={(e) => setNotas(e.target.value)}
          className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-base resize-y min-h-[6rem]"
        />
      </div>
      <button
        type="submit" disabled={saving || (!sugerida && !admin)}
        className="w-full bg-blue hover:bg-blue/90 text-white font-medium py-3.5 rounded-lg text-base transition-colors disabled:opacity-60"
      >
        {saving ? 'Abriendo…' : 'Abrir caja'}
      </button>
    </form>
  );
}

// ── Movimientos ─────────────────────────────────────────────
function Movimientos({ data, onChange }) {
  const { usuario } = useAuth();
  // El empleado solo registra gastos; las entradas son de admin (el servidor
  // también lo exige).
  const puedeEntrada = esAdminFn(usuario?.rol);
  const [tipo, setTipo] = useState('salida');
  const [concepto, setConcepto] = useState('');
  const [monto, setMonto] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);

  if (!data?.abierta) {
    return <EmptyState>Abre la caja en Corte para registrar movimientos.</EmptyState>;
  }

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      await api.post('/caja/movimientos', { tipo, concepto, monto: Number(monto) });
      setConcepto('');
      setMonto('');
      onChange();
    } catch (err) {
      setError(err.message);
    } finally {
      setSaving(false);
    }
  };

  const movimientos = data.movimientos ?? [];
  // Totales del turno, para el encabezado de la lista.
  const sumaTipo = (t) => movimientos.filter((m) => m.tipo === t).reduce((a, m) => a + (Number(m.monto) || 0), 0);
  const totalEntradas = sumaTipo('entrada');
  const totalGastos = sumaTipo('salida');

  return (
    // Celular: uno debajo del otro. Tablet: formulario arriba y lista a lo ancho.
    // Desktop: formulario fijo a la izquierda y la lista a la derecha.
    <div className="space-y-12 md:space-y-10 lg:space-y-0 lg:grid lg:grid-cols-[24rem_1fr] lg:gap-10 lg:items-start">
      <form onSubmit={submit} className="space-y-8 md:space-y-6 md:rounded-2xl md:border md:border-gray-200 md:bg-white md:p-6 lg:sticky lg:top-6">
        <h2 className="hidden md:block text-base font-semibold text-gray-900">Registrar movimiento</h2>
        <ErrorBox message={error} />
        <div className="flex gap-2">
          {[
            { id: 'salida',  label: 'Gasto' },   // en la base sigue siendo 'salida'
            ...(puedeEntrada ? [{ id: 'entrada', label: 'Entrada' }] : []),
          ].map((t) => (
            <button
              key={t.id} type="button" onClick={() => setTipo(t.id)}
              className={`flex-1 px-4 py-3.5 rounded-lg text-sm font-medium transition-colors ${
                tipo === t.id
                  ? (t.id === 'salida' ? 'bg-red-600 text-white' : 'bg-green-600 text-white')
                  : 'bg-white text-gray-600 border border-gray-300 hover:bg-gray-50'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {/* Tablet: Concepto y Monto lado a lado; celular y la columna de desktop, uno bajo otro. */}
        <div className="space-y-8 md:space-y-0 md:grid md:grid-cols-[1fr_12rem] md:gap-4 lg:block lg:space-y-6">
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Concepto</label>
          <input
            type="text" required value={concepto} onChange={(e) => setConcepto(e.target.value)}
            placeholder="Ej. Compra de detergente"
            className="w-full border border-gray-300 rounded-lg px-3 py-3.5 text-base"
          />
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Monto</label>
          <ConPesos valor={monto}>
            <input
              type="number" inputMode="decimal" min="0.01" step="0.01" required value={monto} onChange={(e) => setMonto(e.target.value)}
              placeholder="$ 0.00"
              className="w-full border border-gray-300 rounded-lg px-3 py-3.5 text-base"
            />
          </ConPesos>
        </div>
        </div>
        <button
          type="submit" disabled={saving}
          className="w-full bg-blue hover:bg-blue/90 text-white font-medium py-3.5 rounded-lg text-base transition-colors disabled:opacity-60"
        >
          {saving ? 'Guardando…' : 'Registrar movimiento'}
        </button>
      </form>

      <div className="bg-white rounded-xl md:rounded-2xl border border-gray-200 overflow-hidden">
        {/* Encabezado: título y, desde tablet, lo que suman entradas y gastos del turno. */}
        <div className="px-4 py-3 md:px-6 md:py-5 border-b border-gray-200 md:flex md:items-center md:justify-between md:gap-6">
          <h2 className="text-sm md:text-base font-semibold text-gray-700 md:text-gray-900">
            Movimientos<span className="hidden md:inline"> del turno</span>
          </h2>
          {movimientos.length > 0 && (
            <p className="hidden md:flex items-center gap-6 text-sm text-gray-600">
              {puedeEntrada && (
                <span>Entradas <span className="ml-1 text-base font-semibold text-green-700 tabular-nums">+{fmt(totalEntradas)}</span></span>
              )}
              <span>Gastos <span className="ml-1 text-base font-semibold text-red-600 tabular-nums">−{fmt(totalGastos)}</span></span>
            </p>
          )}
        </div>
        {movimientos.length === 0 ? (
          <EmptyState>Sin movimientos registrados.</EmptyState>
        ) : (
          <div className="divide-y divide-gray-100">
            {movimientos.map((m) => (
              <div key={m.id} className="flex items-center justify-between gap-3 px-4 py-3 md:gap-6 md:px-6 md:py-4">
                <div className="min-w-0">
                  <p className="text-base font-medium text-gray-800 truncate md:whitespace-normal md:break-words">{m.concepto}</p>
                  <p className="text-sm text-gray-500 md:mt-1 md:flex md:items-center md:gap-2">
                    {/* Desde tablet, qué fue (Gasto o Entrada) en su pastilla. */}
                    <span className={`hidden md:inline-block text-xs font-semibold px-2 py-0.5 rounded-full ${
                      m.tipo === 'salida' ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'
                    }`}>
                      {m.tipo === 'salida' ? 'Gasto' : 'Entrada'}
                    </span>
                    <span>{m.usuario} · {fmtHora(m.created_at)}</span>
                  </p>
                </div>
                <span className={`flex-shrink-0 whitespace-nowrap text-sm md:text-base font-semibold tabular-nums ${m.tipo === 'salida' ? 'text-red-600' : 'text-green-600'}`}>
                  {m.tipo === 'salida' ? '−' : '+'}{fmt(m.monto)}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ── Corte ───────────────────────────────────────────────────
function Corte({ data, onCerrar, onAbrir }) {
  const { usuario } = useAuth();
  const [contado, setContado] = useState('');
  // Reparto de lo contado: caja final (se queda y abre el siguiente turno) y sobre.
  const [cajaFinal, setCajaFinal] = useState('');
  const [sobre, setSobre] = useState('');
  const [notas, setNotas] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState(null);
  const [exito, setExito] = useState(false); // animación de "caja cerrada"
  // Con teléfono de corte en la sucursal (mig. 186): la ventana para mandarlo por WhatsApp.
  const [envioCorte, setEnvioCorte] = useState(null);

  // Con la caja cerrada, la pestaña sirve para abrirla.
  if (!data?.abierta) {
    return <Apertura data={data} onAbrir={onAbrir} />;
  }

  const { caja, totales } = data;
  const contadoNum = Number(contado);
  const diferencia = contado === '' ? null : contadoNum - totales.esperado;

  // Caja final y sobre suman lo contado: al escribir uno se calcula el otro. Si
  // cambia lo contado, se respeta la caja final y se ajusta el sobre.
  const centavos = (n) => Math.round(n * 100) / 100;
  const resto = (total, parte) => (
    total === '' || parte === '' ? '' : String(centavos(Number(total) - Number(parte)))
  );
  const cambiarContado = (v) => {
    setContado(v);
    if (cajaFinal !== '') setSobre(resto(v, cajaFinal));
  };
  const cambiarCajaFinal = (v) => { setCajaFinal(v); setSobre(resto(contado, v)); };
  const cambiarSobre     = (v) => { setSobre(v); setCajaFinal(resto(contado, v)); };
  const repartoFalta = contado !== '' && (cajaFinal === '' || sobre === '');
  const repartoMal = contado !== '' && !repartoFalta && (
    Number(cajaFinal) < 0 || Number(sobre) < 0
    || Math.abs(Number(cajaFinal) + Number(sobre) - contadoNum) >= 0.005
  );

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    setError(null);
    try {
      const r = await api.post('/caja/cerrar', {
        monto_contado: contadoNum, notas_cierre: notas,
        monto_caja_final: Number(cajaFinal), monto_sobre: Number(sobre),
      });
      setContado('');
      setCajaFinal('');
      setSobre('');
      setNotas('');
      if (r?.telefono_corte && r?.corte) {
        /* Se queda abierta hasta que cierren sesión o la cierren con la X. */
        setEnvioCorte({ corte: r.corte, telefono: r.telefono_corte, sucursal: r.sucursal_nombre });
        return;
      }
      // La animación de éxito, un momento antes de salir.
      setExito(true);
      setTimeout(() => onCerrar(), 1800);
    } catch (err) {
      setError(err.message);
      setSaving(false);
    }
  };

  // Solo el efectivo entra al cajón; transferencia y tarjeta se informan en
  // "Cómo se cobró".
  const desglose = totales.ventas_desglose ?? {
    total: totales.ventas, efectivo: totales.ventas, transferencia: 0, tarjeta: 0,
  };

  // Ingresos, Egresos y Desglose: las mismas líneas que Ventas y las
  // exportaciones (lib/desgloseCaja.js).
  const turno = {
    monto_inicial:   caja.monto_inicial,
    entradas:        totales.entradas,
    salidas:         totales.salidas,
    ventas_desglose: desglose,
    ingresos:        totales.ingresos ?? null,
    spe_debe:        totales.egresos?.por_encargo_pendiente ?? null,
  };
  // El turno abierto con la forma del historial, para exportarlo (sin conteo).
  const turnoExportable = {
    ...turno,
    id:               caja.id,
    en_curso:         true,
    abierta_at:       caja.abierta_at,
    usuario_apertura: caja.usuario_apertura,
    notas_apertura:   caja.notas_apertura,
    ventas:           totales.ventas,
    esperado:         totales.esperado,
    contado:          null,
    diferencia:       null,
    // /actual las trae de la más nueva a la más vieja; el archivo, en orden.
    movimientos:      [...(data.movimientos ?? [])].reverse(),
  };

  // El corte lo hace quien abrió el turno o un admin; el que abrió un admin lo
  // cierra cualquiera (también lo exige el servidor).
  const esMiTurno = String(caja.usuario_apertura_id) === String(usuario?.id);
  const puedeCerrar = esMiTurno || esAdminFn(usuario?.rol) || esAdminFn(caja.usuario_apertura_rol);
  // El empleado escribe lo contado y la caja final; el sobre se calcula (solo un
  // admin lo escribe).
  const sobreEditable = esAdminFn(usuario?.rol);

  return (
    <div className="space-y-6">
      {/* De quién es el turno y Exportar: en celular, Exportar arriba; desde tablet, en el mismo renglón. */}
      <div className="flex flex-col-reverse gap-6 md:flex-row md:items-start md:gap-4">
      <div className="rounded-xl bg-light-blue/60 border border-blue-100 px-4 py-3 md:flex-1 md:px-5 md:py-4">
        <p className="text-sm font-semibold text-dark-blue">
          {esMiTurno ? 'Tu turno' : `Turno de ${caja.usuario_apertura || '—'}`}
        </p>
        <p className="text-sm text-gray-500 mt-0.5">Abierto desde las {fmtHora(caja.abierta_at)}</p>
        {/* La nota que se dejó al abrir. */}
        {caja.notas_apertura && (
          <p className="text-sm text-gray-600 mt-1.5">Nota de apertura: {caja.notas_apertura}</p>
        )}
      </div>
        <div className="flex justify-end flex-shrink-0">
          <MenuExportar
            onJpg={() => guardarCorteJpg(turnoExportable, {
              titulo: 'Corte de caja', subtitulo: `Turno en curso · ${caja.usuario_apertura || ''}`,
              nombre: nombreJpgCorte(turnoExportable, fmtFechaCorta(caja.abierta_at)),
            }).catch(() => alert('No se pudo guardar la imagen del corte. Intenta de nuevo.'))}
            onImprimir={() => imprimirCortes(turnoExportable, { titulo: 'Corte de caja', subtitulo: `Turno en curso · ${caja.usuario_apertura || ''}` })}
          />
        </div>
      </div>

      {/* Desktop: las cuentas a la izquierda y el corte fijo a la derecha. */}
      <div className="space-y-6 lg:space-y-0 lg:grid lg:grid-cols-[1fr_26rem] lg:gap-8 lg:items-start">
      <div className="space-y-6">
        {/* Desde tablet, en 2 columnas: Ingresos a la izquierda; Egresos y Desglose, juntos a la derecha. */}
        <RecuadrosCaja turno={turno} dosColumnas />

        {/* Fichas del turno, para los empleados. */}
        {!esAdminFn(usuario?.rol) && <FichasCorte caja={caja} />}
      </div>

      <div className="lg:sticky lg:top-6">

      {!puedeCerrar ? (
        <div className="rounded-lg bg-amber-50 border border-amber-200 px-4 py-3">
          <p className="text-sm font-semibold text-amber-900">Este turno no es tuyo</p>
          <p className="mt-0.5 text-sm text-amber-800">
            Lo abrió {caja.usuario_apertura || 'otra persona'}: solo esa persona o un administrador puede hacer el corte.
          </p>
        </div>
      ) : (
      <form onSubmit={submit} className="space-y-4 md:rounded-2xl md:border md:border-gray-200 md:bg-white md:p-6 md:space-y-5">
        <h2 className="hidden md:block text-base font-semibold text-gray-900">Hacer el corte</h2>
        <ErrorBox message={error} />
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Efectivo contado</label>
          <ConPesos valor={contado}>
            <input
              type="number" inputMode="decimal" min="0" step="0.01" required value={contado} onChange={(e) => cambiarContado(e.target.value)}
              placeholder="$ 0.00"
              className={`w-full border border-gray-300 rounded-lg px-3 py-3.5 text-base font-medium ${
                diferencia === null ? 'text-gray-900'
                  : Math.abs(diferencia) < 0.005 ? 'text-blue-600'
                  : diferencia < 0 ? 'text-red-600' : 'text-green-600'
              }`}
            />
          </ConPesos>
        </div>
        {diferencia !== null && (
          <div className={`rounded-lg px-4 py-3 text-sm font-medium ${
            Math.abs(diferencia) < 0.005
              ? 'bg-blue-50 text-blue-700'
              : diferencia < 0
              ? 'bg-red-50 text-red-700'
              : 'bg-green-50 text-green-700'
          }`}>
            Diferencia: {diferencia > 0 ? '+' : ''}{fmt(diferencia)}
            {Math.abs(diferencia) < 0.005 ? ' (cuadra)' : (diferencia > 0 ? ' (sobrante)' : ' (faltante)')}
          </div>
        )}
        {/* Reparto de lo contado. */}
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="caja-final" className="block text-sm font-medium text-gray-700 mb-1">Caja final</label>
            <ConPesos valor={cajaFinal}>
              <input
                id="caja-final"
                type="number" inputMode="decimal" min="0" step="0.01" required value={cajaFinal}
                onChange={(e) => cambiarCajaFinal(e.target.value)}
                placeholder="$ 0.00"
                className="w-full border border-gray-300 rounded-lg px-3 py-3.5 text-base font-medium"
              />
            </ConPesos>
          </div>
          <div>
            <label htmlFor="sobre" className="block text-sm font-medium text-gray-700 mb-1">Sobre</label>
            <ConPesos valor={sobre}>
              <input
                id="sobre"
                type="number" inputMode="decimal" min="0" step="0.01" required value={sobre}
                onChange={(e) => cambiarSobre(e.target.value)}
                disabled={!sobreEditable}
                placeholder="$ 0.00"
                className="w-full border border-gray-300 rounded-lg px-3 py-3.5 text-base font-medium disabled:bg-gray-100 disabled:text-gray-500 disabled:cursor-not-allowed"
              />
            </ConPesos>
          </div>
          <p className={`col-span-2 -mt-1 text-sm ${repartoMal ? 'text-red-600 font-medium' : 'text-gray-500'}`}>
            {repartoMal
              ? `La caja final y el sobre tienen que sumar lo contado (${fmt(contadoNum)}), sin números negativos.`
              : sobreEditable
                ? 'Reparte lo contado: la caja final se queda en el cajón y con ella abre el siguiente turno; el sobre se aparta.'
                : 'Con la caja final se abre el siguiente turno.'}
          </p>
        </div>
        <div>
          <label className="block text-sm font-medium text-gray-700 mb-1">Nota de cierre (opcional)</label>
          <textarea
            rows={4} value={notas} onChange={(e) => setNotas(e.target.value)}
            className="w-full border border-gray-300 rounded-lg px-3 py-2.5 text-base resize-y min-h-[8rem]"
          />
        </div>
        <button
          type="submit" disabled={saving || repartoFalta || repartoMal}
          className="w-full bg-red-600 hover:bg-red-700 text-white font-medium py-3.5 rounded-lg text-base transition-colors disabled:opacity-60"
        >
          {saving ? 'Cerrando…' : 'Cerrar caja'}
        </button>
      </form>
      )}
      </div>
      </div>

      {/* Mandar el corte por WhatsApp; en el body, para que la capa oscura cubra toda la pantalla. */}
      {envioCorte && createPortal(<EnviarCorteModal {...envioCorte} onCerrar={onCerrar} />, document.body)}

      {/* Animación de éxito al cerrar la caja */}
      {exito && createPortal(
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/55 backdrop-blur-sm p-4">
          <div className="bg-white rounded-2xl shadow-2xl px-8 py-10 flex flex-col items-center gap-4 text-center animate-pop-in">
            <span className="w-20 h-20 rounded-full bg-green-100 flex items-center justify-center">
              <svg className="w-11 h-11 text-green-600" fill="none" stroke="currentColor" strokeWidth={2.5} viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
              </svg>
            </span>
            <div>
              <p className="text-lg font-bold text-gray-900">Caja cerrada</p>
              <p className="text-sm text-gray-500 mt-0.5">El corte se guardó correctamente.</p>
            </div>
          </div>
        </div>,
        document.body
      )}
    </div>
  );
}

// ── Historial ───────────────────────────────────────────────
function Historial() {
  // Solo el Admin Main puede eliminar cortes.
  const { usuario } = useAuth();
  const esAdminMain = esAdminMainFn(usuario?.rol);

  const [cortes, setCortes] = useState([]);
  // El turno abierto: se ve en su día, "En curso", con lo que lleva. No es un
  // corte: sin conteo ni menú.
  const [enCurso, setEnCurso] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  // Filtro de período (con mes y año en dropdown). Abre en "Hoy".
  const [periodo, setPeriodo] = useState('hoy');
  const [anioSel, setAnioSel] = useState(() => new Date().getFullYear());
  const [mesSel, setMesSel] = useState(() => new Date().getMonth());
  const [desde, setDesde] = useState('');
  const [hasta, setHasta] = useState('');
  // Panel del período (como el de Ventas); Mes y Año despliegan su rejilla en él.
  const [mostrarPeriodo, setMostrarPeriodo] = useState(false);
  const [subFiltro, setSubFiltro] = useState(null); // null | 'mes' | 'anio'
  const periodoRef = useRef(null);
  const elegirPeriodo = (id) => { setPeriodo(id); setMostrarPeriodo(false); setSubFiltro(null); };

  // Filtro desde el resumen (null = todos los días): 'cajas' (solo días con cajas) |
  // 'cuadran' | 'faltan' | 'sobran' | 'sin'.
  // Se guarda con el período en que se eligió: al cambiar de período deja de aplicar.
  const clavePeriodo = `${periodo}|${anioSel}|${mesSel}|${desde}|${hasta}`;
  const [filtroGuardado, setFiltroGuardado] = useState({ clave: '', valor: null });
  const filtroResultado = filtroGuardado.clave === clavePeriodo ? filtroGuardado.valor : null;
  const setFiltroResultado = (valor) => setFiltroGuardado({ clave: clavePeriodo, valor });

  // Menú de opciones (⋮) por corte y confirmación de borrado.
  const [menuCorte, setMenuCorte] = useState(null);       // id del corte con el menú abierto
  const [confirmEliminar, setConfirmEliminar] = useState(null); // corte a eliminar
  const [eliminando, setEliminando] = useState(false);
  // Corte abierto "a detalle" en un modal (desde el ⋮).
  const [corteModal, setCorteModal] = useState(null);
  // Menú de opciones (⋮) dentro del modal.
  const [menuModal, setMenuModal] = useState(false);
  const menuModalRef = useRef(null);
  useEffect(() => {
    if (!menuModal) return;
    const onDown = (e) => {
      if (menuModalRef.current && !menuModalRef.current.contains(e.target)) setMenuModal(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuModal]);
  useEffect(() => {
    if (!corteModal) return;
    const onKey = (e) => {
      if (e.key !== 'Escape') return;
      setMenuModal((abierto) => { if (!abierto) setCorteModal(null); return false; });
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [corteModal]);
  const menuRef = useRef(null);

  // Tablet y desktop (md+) usan la vista ancha: días en renglones y turnos en rejilla.
  const [ancho, setAncho] = useState(() => typeof window !== 'undefined' && window.matchMedia('(min-width: 768px)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const onChange = (e) => setAncho(e.matches);
    mq.addEventListener?.('change', onChange);
    return () => mq.removeEventListener?.('change', onChange);
  }, []);

  useEffect(() => {
    let activo = true;
    api.get('/caja/historial')
      .then((data) => { if (activo) setCortes(data ?? []); })
      .catch((e) => { if (activo) setError(e.message); })
      .finally(() => { if (activo) setLoading(false); });
    // Si falla, el historial se ve igual, solo sin el turno abierto.
    api.get('/caja/actual')
      .then((d) => {
        if (!activo || !d?.abierta) return;
        const { caja, totales } = d;
        setEnCurso({
          id: `en-curso-${caja.id}`,
          en_curso: true,
          abierta_at: caja.abierta_at,
          usuario_apertura: caja.usuario_apertura,
          notas_apertura: caja.notas_apertura,
          monto_inicial: caja.monto_inicial,
          ventas: totales.ventas,
          ventas_desglose: totales.ventas_desglose,
          entradas: totales.entradas,
          salidas: totales.salidas,
          // /actual las trae de la más nueva a la más vieja; aquí van en orden.
          movimientos: [...(d.movimientos ?? [])].reverse(),
          esperado: totales.esperado,
          contado: null,
          diferencia: null,
          // Ingresos por concepto y SPE Debe, para exportar.
          ingresos: totales.ingresos ?? null,
          spe_debe: totales.egresos?.por_encargo_pendiente ?? null,
        });
      })
      .catch(() => {});
    return () => { activo = false; };
  }, []);

  // Cierra el panel del período al hacer clic fuera.
  useEffect(() => {
    if (!mostrarPeriodo) return;
    const onDown = (e) => {
      if (periodoRef.current && !periodoRef.current.contains(e.target)) { setMostrarPeriodo(false); setSubFiltro(null); }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [mostrarPeriodo]);

  // Cierra el menú de opciones de un corte al hacer clic fuera.
  useEffect(() => {
    if (menuCorte == null) return;
    const onDown = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuCorte(null);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuCorte]);


  // Elimina el corte confirmado (y sus movimientos, en cascada en el backend).
  const eliminarCorte = async () => {
    if (!confirmEliminar) return;
    setEliminando(true);
    try {
      await api.delete(`/caja/historial/${confirmEliminar.id}`);
      setCortes((prev) => prev.filter((c) => c.id !== confirmEliminar.id));
      setConfirmEliminar(null);
    } catch (e) {
      setError(e.message);
      setConfirmEliminar(null);
    } finally {
      setEliminando(false);
    }
  };

  // Etiqueta del filtro activo para el subtítulo (como en Ventas).
  const filtroLabel = (() => {
    const hoyD = new Date();
    switch (periodo) {
      case 'hoy':
        return `Hoy, ${nombreDia(hoyD)} ${hoyD.getDate()} de ${MESES[hoyD.getMonth()]}`;
      case 'ayer': {
        const ay = new Date(hoyD.getFullYear(), hoyD.getMonth(), hoyD.getDate() - 1);
        return `Ayer, ${nombreDia(ay)} ${ay.getDate()} de ${MESES[ay.getMonth()]}`;
      }
      case 'semana':
      case 'semana_pasada': {
        const lunes = inicioSemana(hoyD);
        if (periodo === 'semana_pasada') lunes.setDate(lunes.getDate() - 7);
        const domingo = new Date(lunes); domingo.setDate(lunes.getDate() + 6);
        const mesL = MESES[lunes.getMonth()];
        const mesD = MESES[domingo.getMonth()];
        return lunes.getMonth() === domingo.getMonth()
          ? `Del ${lunes.getDate()} - ${domingo.getDate()} de ${mesL}`
          : `Del ${lunes.getDate()} de ${mesL} - ${domingo.getDate()} de ${mesD}`;
      }
      case 'mes':    return `${MESES[mesSel]} ${anioSel}`;
      case 'anio':   return `${anioSel}`;
      case 'custom': {
        if (!desde || !hasta) return 'Personalizado';
        const d1 = new Date(`${desde}T00:00:00`);
        const d2 = new Date(`${hasta}T00:00:00`);
        const mismoAnio = d1.getFullYear() === d2.getFullYear();
        const p1 = `${d1.getDate()} de ${MESES[d1.getMonth()]}${mismoAnio ? '' : ` ${d1.getFullYear()}`}`;
        const p2 = `${d2.getDate()} de ${MESES[d2.getMonth()]} ${d2.getFullYear()}`;
        return `Del ${p1} al ${p2}`;
      }
      default:       return '';
    }
  })();

  if (loading) return <Spinner />;
  if (error) return <ErrorBox message={error} />;
  if (cortes.length === 0 && !enCurso) return <EmptyState>Aún no hay cortes registrados.</EmptyState>;

  // Años disponibles a partir de los cortes (más el actual), de mayor a menor.
  const anios = [...new Set([new Date().getFullYear(), ...cortes.map((c) => new Date(c.cerrada_at).getFullYear())])]
    .sort((a, b) => b - a);

  const rango = rangoDePeriodo(periodo, anioSel, mesSel, desde, hasta);
  const visibles = rango
    // Cada turno es del día en que se abrió.
    ? cortes.filter((c) => {
        const f = new Date(c.abierta_at);
        return f >= rango.desde && f < rango.hasta;
      })
    : cortes;

  // ¿El turno abierto cae en el período? (para el resumen).
  const enCursoVisible = enCurso && (!rango || (
    new Date(enCurso.abierta_at) >= rango.desde && new Date(enCurso.abierta_at) < rango.hasta));

  // "Esta semana" o "Semana pasada": los 7 días (lunes → domingo), para ver qué días faltan.
  const lunesSemana = inicioSemana(new Date());
  if (periodo === 'semana_pasada') lunesSemana.setDate(lunesSemana.getDate() - 7);
  const diasSemana = Array.from({ length: 7 }, (_, i) => {
    const d = new Date(lunesSemana);
    d.setDate(lunesSemana.getDate() + i);
    return d;
  });
  const hoy0 = new Date(); hoy0.setHours(0, 0, 0, 0);
  const ayer0 = new Date(hoy0.getFullYear(), hoy0.getMonth(), hoy0.getDate() - 1);


  /** Resultado del turno: En curso, Sin conteo, Cuadra o la diferencia. */
  const pastillaTurno = (c) => {
    if (c.en_curso) {
      return (
        <span className="inline-block flex-shrink-0 text-sm font-semibold px-2.5 py-1 rounded-full bg-green-50 text-green-700">
          En curso
        </span>
      );
    }
    if (c.cierre_automatico) {
      return (
        <span className="inline-block text-sm font-semibold px-2.5 py-1 rounded-full bg-amber-50 text-amber-700">
          Sin conteo
        </span>
      );
    }
    if (c.diferencia == null) return null;
    const cuadra = Math.abs(c.diferencia) < 0.005;
    return (
      <span className={`inline-block text-sm font-semibold px-2.5 py-1 rounded-full ${
        cuadra ? 'bg-blue-50 text-blue-700'
          : c.diferencia < 0 ? 'bg-red-50 text-red-700' : 'bg-green-50 text-green-700'
      }`}>
        {cuadra ? 'Cuadra' : `${c.diferencia > 0 ? '+' : ''}${fmt(c.diferencia)}`}
      </span>
    );
  };

  /** Botón ⋮ de un corte cerrado (imprimir, JPG y, para el Admin Main, eliminar). */
  const botonOpciones = (c) => {
    if (c.en_curso) return null;
    return (
        <div className="relative z-10 flex-shrink-0" ref={menuCorte === c.id ? menuRef : null}>
          <button
            type="button"
            onClick={() => setMenuCorte((prev) => (prev === c.id ? null : c.id))}
            aria-haspopup="menu"
            aria-expanded={menuCorte === c.id}
            aria-label="Opciones"
            className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors"
          >
            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
              <circle cx="12" cy="5" r="1.8" />
              <circle cx="12" cy="12" r="1.8" />
              <circle cx="12" cy="19" r="1.8" />
            </svg>
          </button>
          {menuCorte === c.id && (
            <div className="absolute right-0 mt-1 z-10 w-52 bg-white border border-gray-200 rounded-lg shadow-lg overflow-hidden">
              <button
                type="button"
                onClick={() => { setMenuCorte(null); setCorteModal(c); }}
                className="w-full flex items-center gap-2 px-3 py-3.5 text-left text-sm font-medium text-gray-700 hover:bg-gray-50 border-b border-gray-100"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15M20.25 3.75h-4.5m4.5 0v4.5m0-4.5L15 9m5.25 11.25h-4.5m4.5 0v-4.5m0 4.5L15 15" />
                </svg>
                Ver corte completo
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuCorte(null);
                  imprimirCortes([c], { titulo: `Corte del ${fmtFechaCorta(c.cerrada_at)}` });
                }}
                className="w-full flex items-center gap-2 px-3 py-3.5 text-left text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6.72 13.829c-.24.03-.48.062-.72.096m.72-.096a42.415 42.415 0 0 1 10.56 0m-10.56 0L6.34 18m10.94-4.171c.24.03.48.062.72.096m-.72-.096L17.66 18m0 0 .229 2.523a1.125 1.125 0 0 1-1.12 1.227H7.231c-.662 0-1.18-.568-1.12-1.227L6.34 18m11.318 0h1.091A2.25 2.25 0 0 0 21 15.75V9.456c0-1.081-.768-2.015-1.837-2.175a48.055 48.055 0 0 0-1.913-.247M6.34 18H5.25A2.25 2.25 0 0 1 3 15.75V9.456c0-1.081.768-2.015 1.837-2.175a48.041 48.041 0 0 1 1.913-.247m10.5 0a48.536 48.536 0 0 0-10.5 0m10.5 0V3.375c0-.621-.504-1.125-1.125-1.125h-8.25c-.621 0-1.125.504-1.125 1.125v3.659" />
                </svg>
                Imprimir
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenuCorte(null);
                  guardarCorteJpg(c, {
                    titulo: 'Corte del día',
                    subtitulo: c.usuario_apertura ? `Turno de ${c.usuario_apertura}` : undefined,
                    nombre: nombreJpgCorte(c, fmtFechaCorta(c.cerrada_at)),
                  }).catch(() => alert('No se pudo guardar la imagen del corte. Intenta de nuevo.'));
                }}
                className="w-full flex items-center gap-2 px-3 py-3.5 text-left text-sm font-medium text-gray-700 hover:bg-gray-50"
              >
                <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="m2.25 15.75 5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0 0 22.5 18.75V5.25A2.25 2.25 0 0 0 20.25 3H3.75A2.25 2.25 0 0 0 1.5 5.25v13.5A2.25 2.25 0 0 0 3.75 21Zm10.5-11.25h.008v.008h-.008V9.75Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z" />
                </svg>
                Guardar JPG
              </button>
              {esAdminMain && (
                <button
                  type="button"
                  onClick={() => { setMenuCorte(null); setConfirmEliminar(c); }}
                  className="w-full flex items-center gap-2 px-3 py-2 text-left text-sm font-medium text-red-600 hover:bg-red-50 border-t border-gray-100"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6M1 7h22M9 7V4a1 1 0 011-1h4a1 1 0 011 1v3" />
                  </svg>
                  Eliminar
                </button>
              )}
            </div>
          )}
        </div>
    );
  };

  // Renglones { label, value, sign, nota } de la rejilla.
  const filasRejilla = (filas) => filas.map((r) => r.titulo ? (
    <p key={r.label} className="col-span-2 pt-1 md:pt-2 text-sm font-medium uppercase tracking-wide text-gray-400">{r.label}</p>
  ) : r.subtotal ? (
    <div key={r.label} className="contents">{totalRejilla(r.label, fmt(r.value))}</div>
  ) : (
    <div key={r.label} className="contents">
      <span className="text-gray-600">
        {r.label}
        {r.nota && <span className="block text-sm text-gray-500 md:mt-0.5">{r.nota}</span>}
      </span>
      <span className="text-right text-gray-800">{r.sign}{fmt(r.value)}</span>
    </div>
  ));
  const totalRejilla = (label, valor) => (
    <>
      <span className="font-semibold text-gray-800">{label}</span>
      <span className="text-right font-semibold text-gray-900">{valor}</span>
    </>
  );



  // Tarjeta de un día (un día puede tener varios turnos):
  // - un turno: la tarjeta es ese turno, con su horario;
  // - varios: el resumen del día y cada turno en su tarjeta;
  // - ninguno: vacía ("Sin corte" / "Pendiente").
  /**
   * El corte completo en un modal: cifras del cierre, ingresos y egresos lado a
   * lado (en tablet/desktop), movimientos y notas, todo desplegado.
   */
  const modalCorte = (c) => {
    const d = desgloseCaja(c);
    // Renglones de Ingresos que el modal acomoda aparte (o que repiten a "Cómo se cobró").
    // Lo de "Cómo se cobró" solo se repite cuando hubo transferencias (va dentro del reparto).
    const QUITAR_MODAL = ['Caja inicial', 'Entradas', ...(d.comoSeCobroDentro
      ? ['En el cajón', 'Cómo se cobró', 'Efectivo', 'Transferencia', 'Tarjeta', 'Ventas en efectivo']
      : [])];
    // Todos los ingresos: con transferencias, caja inicial + entradas + total vendido;
    // sin ellas, todo es efectivo y coincide con el total de siempre.
    const vendido = d.ingresos.find((r) => r.subtotal)?.value;
    const totalIngresosTodo = d.comoSeCobroDentro && vendido != null
      ? (d.cajaAparte ? 0 : d.cajaInicial) + (Number(c.entradas) || 0) + vendido
      : d.totalIngresos;
    // El mismo documento que "Imprimir" del ⋮ de la tarjeta.
    const imprimirModal = () => (c.en_curso
      ? imprimirCortes(c, { titulo: 'Corte de caja', subtitulo: `Turno en curso · ${c.usuario_apertura || ''}` })
      : imprimirCortes([c], { titulo: `Corte del ${fmtFechaCorta(c.cerrada_at)}` }));
    // La misma hoja, como imagen.
    const guardarJpgModal = () => {
      const fecha = fmtFechaCorta(c.en_curso ? c.abierta_at : c.cerrada_at);
      return guardarCorteJpg(c, c.en_curso
        ? { titulo: 'Corte de caja', subtitulo: `Turno en curso · ${c.usuario_apertura || ''}`,
            nombre: nombreJpgCorte(c, fecha) }
        : { titulo: 'Corte del día',
            subtitulo: c.usuario_apertura ? `Turno de ${c.usuario_apertura}` : undefined,
            nombre: nombreJpgCorte(c, fecha) })
        .catch(() => alert('No se pudo guardar la imagen del corte. Intenta de nuevo.'));
    };
    // Notas y avisos del turno para "Detalles".
    const cerroOtro = !c.en_curso && !c.cierre_automatico && c.usuario_cierre && c.usuario_cierre !== c.usuario_apertura;
    const notasModal = [
      c.cierre_automatico && { key: 'auto', label: 'Cierre', texto: 'Lo cerró el sistema al terminar el día, sin conteo.', clase: 'text-amber-700' },
      cerroOtro && { key: 'cerro', label: 'Cerró la caja', texto: c.usuario_cierre },
      c.notas_apertura && { key: 'na', label: 'Nota de apertura', texto: c.notas_apertura },
      c.notas_cierre && { key: 'nc', label: 'Nota de cierre', texto: c.notas_cierre },
    ].filter(Boolean);
    /** Total con fondo, para distinguirlo de los renglones (el texto queda alineado con ellos). */
    const totalFondo = (label, valor, color = 'text-gray-900') => (
      <div className="col-span-2 -mx-4 mt-2 flex items-center justify-between gap-4 rounded-lg bg-slate-100 px-4 py-3">
        <span className="font-semibold text-gray-900">{label}</span>
        <span className={`font-semibold tabular-nums ${color}`}>{valor}</span>
      </div>
    );
    const columna = (titulo, filas, total) => (
      <section>
        <h3 className="text-base font-semibold text-gray-900 pb-3 border-b border-gray-200">{titulo}</h3>
        <div className="mt-5 grid grid-cols-2 gap-x-6 gap-y-5 md:gap-y-6 text-base">
          {filas}
          {total}
        </div>
      </section>
    );
    return (
      <div
        className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/55 p-4 md:p-8"
        onMouseDown={(e) => { if (e.target === e.currentTarget) { setMenuModal(false); setCorteModal(null); } }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="corte-modal-titulo"
          className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-modal flex flex-col overflow-hidden animate-pop-in"
        >
          {/* Encabezado fijo: de quién y cuándo, el resultado y cerrar. */}
          <div className="flex items-start justify-between gap-4 px-6 md:px-10 pt-6 pb-6 md:pt-8 border-b border-gray-200 flex-shrink-0">
            <div className="min-w-0 flex-1 space-y-1">
              <h2 id="corte-modal-titulo" className="text-lg font-bold text-gray-900">
                Corte del {fmtFechaCorta(c.abierta_at)}
              </h2>
              <p className="text-base text-gray-800 break-words">{c.usuario_apertura || '—'}</p>
              <p className="text-sm text-gray-600 tabular-nums">
                {fmtHora(c.abierta_at)} – {c.en_curso ? 'en curso' : fmtHora(c.cerrada_at)}
              </p>
              {pastillaTurno(c) && <div className="pt-3">{pastillaTurno(c)}</div>}
            </div>
            {/* Opciones (⋮: imprimir, JPG, PDF, Excel) y cerrar. */}
            <div className="flex items-center gap-1 flex-shrink-0 -mt-1.5">
              <div className="relative" ref={menuModalRef}>
                <button
                  type="button"
                  onClick={() => setMenuModal((v) => !v)}
                  aria-haspopup="menu"
                  aria-expanded={menuModal}
                  aria-label="Opciones"
                  className="p-2 rounded-lg text-gray-500 hover:bg-gray-100 hover:text-gray-700 transition-colors"
                >
                  <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="12" cy="5" r="1.8" />
                    <circle cx="12" cy="12" r="1.8" />
                    <circle cx="12" cy="19" r="1.8" />
                  </svg>
                </button>
                {menuModal && (
                  <div role="menu" className="absolute right-0 mt-1 z-10 w-56 bg-white border border-gray-200 rounded-lg shadow-lg overflow-hidden">
                    {[
                      ['Imprimir', 'M6.72 13.829c-.24.03-.48.062-.72.096m.72-.096a42.415 42.415 0 0 1 10.56 0m-10.56 0L6.34 18m10.94-4.171c.24.03.48.062.72.096m-.72-.096L17.66 18m0 0 .229 2.523a1.125 1.125 0 0 1-1.12 1.227H7.231c-.662 0-1.18-.568-1.12-1.227L6.34 18m11.318 0h1.091A2.25 2.25 0 0 0 21 15.75V9.456c0-1.081-.768-2.015-1.837-2.175a48.055 48.055 0 0 0-1.913-.247M6.34 18H5.25A2.25 2.25 0 0 1 3 15.75V9.456c0-1.081.768-2.015 1.837-2.175a48.041 48.041 0 0 1 1.913-.247m10.5 0a48.536 48.536 0 0 0-10.5 0m10.5 0V3.375c0-.621-.504-1.125-1.125-1.125h-8.25c-.621 0-1.125.504-1.125 1.125v3.659', imprimirModal],
                      ['Guardar JPG', 'm2.25 15.75 5.159-5.159a2.25 2.25 0 0 1 3.182 0l5.159 5.159m-1.5-1.5 1.409-1.409a2.25 2.25 0 0 1 3.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0 0 22.5 18.75V5.25A2.25 2.25 0 0 0 20.25 3H3.75A2.25 2.25 0 0 0 1.5 5.25v13.5A2.25 2.25 0 0 0 3.75 21Zm10.5-11.25h.008v.008h-.008V9.75Zm.375 0a.375.375 0 1 1-.75 0 .375.375 0 0 1 .75 0Z', guardarJpgModal],
                      ['Exportar PDF', 'M19.5 14.25v-2.625a3.375 3.375 0 0 0-3.375-3.375h-1.5A1.125 1.125 0 0 1 13.5 7.125v-1.5a3.375 3.375 0 0 0-3.375-3.375H8.25m.75 12 3 3m0 0 3-3m-3 3v-6m-1.5-9H5.625c-.621 0-1.125.504-1.125 1.125v17.25c0 .621.504 1.125 1.125 1.125h12.75c.621 0 1.125-.504 1.125-1.125V11.25a9 9 0 0 0-9-9Z', imprimirModal],
                      ['Descargar Excel', 'M3 16.5v2.25A2.25 2.25 0 0 0 5.25 21h13.5A2.25 2.25 0 0 0 21 18.75V16.5M16.5 12 12 16.5m0 0L7.5 12m4.5 4.5V3', () => descargarCortesExcel([c], fmtFechaCorta(c.en_curso ? c.abierta_at : c.cerrada_at))],
                    ].map(([texto, icono, accion]) => (
                      <button
                        key={texto}
                        type="button"
                        role="menuitem"
                        onClick={() => { setMenuModal(false); accion(); }}
                        className="w-full flex items-center gap-3 px-4 py-3.5 text-left text-base font-medium text-gray-700 hover:bg-gray-50"
                      >
                        <svg className="w-5 h-5 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" aria-hidden="true">
                          <path strokeLinecap="round" strokeLinejoin="round" d={icono} />
                        </svg>
                        {texto}
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                onClick={() => { setMenuModal(false); setCorteModal(null); }}
                aria-label="Cerrar"
                autoFocus
                className="p-2 -mr-2 rounded-lg text-gray-500 hover:bg-gray-100 hover:text-gray-700 transition-colors"
              >
                <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
          </div>

          <div className="overflow-y-auto">
          <div className="px-6 md:px-10 pt-8 pb-16 md:pt-10 md:pb-24 space-y-10">
            {/* De dónde salió: ingresos y egresos lado a lado. */}
            <div className="grid gap-12 md:grid-cols-2 md:gap-x-16 lg:gap-x-24">
              {columna(
                'Ingresos',
                <>
                  {d.cajaAparte && totalRejilla('Caja inicial', fmt(d.cajaInicial))}
                  {/* Caja inicial y Entradas primero, luego lo vendido. Los totales y
                      Cómo se cobró van abajo. */}
                  {filasRejilla([
                    ...d.ingresos.filter((r) => r.label === 'Caja inicial'),
                    ...d.ingresos.filter((r) => r.label === 'Entradas'),
                    ...d.ingresos.filter((r) => !QUITAR_MODAL.includes(r.label) && !r.subtotal),
                  ])}
                </>,
                <>
                  {/* Total ingresos: todo lo de arriba (caja inicial, entradas y lo vendido,
                      también lo cobrado por transferencia), como en Caja → Corte. */}
                  {totalFondo('Total ingresos', fmt(totalIngresosTodo))}
                  {/* Cómo se cobró: un renglón por forma de pago (informativo, no se suma). */}
                  {d.comoSeCobro.length > 0 && (
                    <>
                      <p className="col-span-2 pt-6 text-sm font-semibold text-gray-700">Cómo se cobró</p>
                      {d.comoSeCobro.map((r) => (
                        <div key={r.label} className="contents">
                          <span className="text-gray-600">{r.label}</span>
                          <span className="text-right text-gray-800 tabular-nums">{fmt(r.value)}</span>
                        </div>
                      ))}
                    </>
                  )}
                </>,
              )}
              {/* Egresos y, en la misma columna, el cierre en renglones. */}
              <div className="space-y-12">
                {columna(
                  'Egresos',
                  filasRejilla(d.egresos),
                  totalFondo('Total', `${Number(d.totalEgresos) > 0 ? '−' : ''}${fmt(d.totalEgresos)}`, Number(d.totalEgresos) > 0 ? 'text-red-600' : 'text-gray-900'),
                )}
                {columna(
                  'Cierre',
                  <>
                    <span className="text-gray-600">{c.en_curso ? 'Esperado en caja hasta ahora' : 'Esperado en caja'}</span>
                    <span className="text-right text-gray-800 tabular-nums">{fmt(c.esperado)}</span>
                    <span className="text-gray-600">Contado</span>
                    <span className="text-right text-gray-800 tabular-nums">{c.contado != null ? fmt(c.contado) : '—'}</span>
                  </>,
                  c.caja_final != null && (
                    // Caja final y Sobre, cada uno con su fondo y juntos entre sí.
                    <div className="col-span-2 -mx-4 mt-2 space-y-2">
                      {[['Caja final', c.caja_final], ['Sobre', c.sobre]].map(([label, valor]) => (
                        <div key={label} className={`flex items-center justify-between gap-4 rounded-lg px-4 py-3 ${label === 'Caja final' ? 'bg-slate-200' : 'bg-slate-100'}`}>
                          <span className="font-semibold text-gray-900">{label}</span>
                          <span className="font-semibold text-gray-900 tabular-nums">{fmt(valor)}</span>
                        </div>
                      ))}
                    </div>
                  ),
                )}
              </div>
            </div>
          </div>

            {/* Detalles, en la franja de abajo: notas que dejaron y entradas y gastos (ya sumados arriba). */}
            {(notasModal.length > 0 || c.movimientos?.length > 0) && (
              <section className="px-6 md:px-10 pt-8 pb-8 bg-slate-50 border-t border-slate-200">
                <h3 className="text-base font-semibold text-gray-900">Detalles</h3>
                <div className="mt-5 grid gap-10 md:grid-cols-2 md:gap-x-16 lg:gap-x-24">
                  {notasModal.length > 0 && (
                    <div>
                      <h4 className="text-sm font-semibold text-gray-700 pb-3 border-b border-slate-200">Notas</h4>
                      <dl className="divide-y divide-slate-200">
                        {notasModal.map((n) => (
                          <div key={n.key} className="py-4 last:pb-0">
                            <dt className="text-sm text-gray-600">{n.label}</dt>
                            <dd className={`mt-1 text-base break-words whitespace-pre-line ${n.clase ?? 'text-gray-800'}`}>{n.texto}</dd>
                          </div>
                        ))}
                      </dl>
                    </div>
                  )}
                  {c.movimientos?.length > 0 && (
                    <div className={notasModal.length === 0 ? 'md:col-span-2' : ''}>
                      <h4 className="text-sm font-semibold text-gray-700 pb-3 border-b border-slate-200">Entradas y gastos</h4>
                      <div className="divide-y divide-slate-200">
                        {c.movimientos.map((m) => (
                          <div key={m.id} className="flex items-center justify-between gap-6 py-4">
                            <div className="min-w-0">
                              <p className="text-base text-gray-800 break-words">{m.concepto}</p>
                              <p className="text-sm text-gray-600 mt-1">
                                {m.tipo === 'salida' ? 'Gasto' : 'Entrada'} · {m.usuario} · {fmtHora(m.created_at)}
                              </p>
                            </div>
                            <span className={`flex-shrink-0 whitespace-nowrap text-base font-semibold tabular-nums ${m.tipo === 'salida' ? 'text-red-600' : 'text-green-600'}`}>
                              {m.tipo === 'salida' ? '−' : '+'}{fmt(m.monto)}
                            </span>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </section>
            )}
          </div>
        </div>
      </div>
    );
  };

  /** Resultado de un turno, con las mismas claves que el filtro del resumen. */
  const resultadoTurno = (c) => {
    if (c.en_curso) return 'curso';
    if (c.cierre_automatico) return 'sin';
    if (c.diferencia == null) return null;
    if (Math.abs(c.diferencia) < 0.005) return 'cuadran';
    return c.diferencia < 0 ? 'faltan' : 'sobran';
  };
  const turnosDelDia = (dia) => [...visibles, ...(enCurso ? [enCurso] : [])]
    .filter((x) => mismoDia(x.abierta_at, dia))
    .filter((x) => !filtroResultado || filtroResultado === 'cajas' || resultadoTurno(x) === filtroResultado)
    .sort((a, b) => new Date(a.abierta_at) - new Date(b.abierta_at));

  /** Tarjeta de un turno en la vista ancha. */
  const tarjetaTurno = (c, i, total) => (
    // Toda la tarjeta abre el detalle: el botón "Ver detalle" se estira sobre ella (after:inset-0)
    // y el ⋮ queda encima (z-10).
    <article key={c.id} className={`group relative flex flex-col rounded-xl border bg-white p-5 cursor-pointer transition-[border-color,box-shadow,transform,background-color] duration-150 ease-out hover:shadow-md active:scale-[0.99] active:bg-gray-50 motion-reduce:transition-none motion-reduce:active:scale-100 ${
      c.en_curso ? 'border-green-200 hover:border-green-300' : 'border-gray-200 hover:border-gray-300'
    }`}>
      {/* Turno, nombre completo y horario, cada uno en su línea; solo el ⋮ a la derecha. */}
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          {total > 1 && <p className="text-sm font-medium text-gray-500">Turno {i + 1}</p>}
          <p className="text-base font-semibold text-gray-900 break-words">{c.usuario_apertura || '—'}</p>
          <p className="text-sm text-gray-600 tabular-nums">
            {fmtHora(c.abierta_at)} – {c.en_curso ? 'en curso' : fmtHora(c.cerrada_at)}
          </p>
        </div>
        {botonOpciones(c)}
      </div>
      {/* El resultado, lejos del ⋮. */}
      {pastillaTurno(c) && <div className="mt-3">{pastillaTurno(c)}</div>}
      {/* El cierre en renglones, como en el modal: Caja final y Sobre con fondo. */}
      <dl className="mt-6 space-y-4 text-base">
        <div className="flex items-center justify-between gap-4">
          <dt className="text-gray-600">{c.en_curso ? 'Esperado hasta ahora' : 'Esperado'}</dt>
          <dd className="text-gray-800 tabular-nums">{fmt(c.esperado)}</dd>
        </div>
        <div className="flex items-center justify-between gap-4">
          <dt className="text-gray-600">Contado</dt>
          <dd className={`tabular-nums ${c.contado != null ? 'text-gray-800' : 'text-gray-400'}`}>{c.contado != null ? fmt(c.contado) : '—'}</dd>
        </div>
        {c.caja_final != null && (
          <div className="-mx-3 rounded-lg bg-slate-100 px-3 py-3 space-y-3">
            <div className="flex items-center justify-between gap-4">
              <dt className="font-semibold text-gray-900">Caja final</dt>
              <dd className="font-semibold text-gray-900 tabular-nums">{fmt(c.caja_final)}</dd>
            </div>
            <div className="flex items-center justify-between gap-4">
              <dt className="font-semibold text-gray-900">Sobre</dt>
              <dd className="font-semibold text-gray-900 tabular-nums">{fmt(c.sobre)}</dd>
            </div>
          </div>
        )}
      </dl>
      {/* Aviso de que dejaron nota: se lee completa en el modal. */}
      {(c.notas_apertura || c.notas_cierre) && (
        <p className="mt-4 flex items-center gap-2 text-sm text-gray-600">
          <svg className="w-4 h-4 flex-shrink-0" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M7.5 8.25h9m-9 3H12m-9.75 1.51c0 1.6 1.123 2.994 2.707 3.227 1.129.166 2.27.293 3.423.379.35.026.67.21.865.501L12 21l2.755-4.133a1.14 1.14 0 0 1 .865-.501 48.172 48.172 0 0 0 3.423-.379c1.584-.233 2.707-1.626 2.707-3.228V6.741c0-1.602-1.123-2.995-2.707-3.228A48.394 48.394 0 0 0 12 3c-2.392 0-4.744.175-7.043.513C3.373 3.746 2.25 5.14 2.25 6.741v6.018Z" />
          </svg>
          {c.notas_apertura && c.notas_cierre ? 'Dejaron notas' : 'Dejaron una nota'}
        </p>
      )}
      {/* Pie ligero, siempre a la misma altura: "Ver detalle ›" dice que la tarjeta se abre. */}
      <div className="mt-auto pt-6">
        <button
          type="button"
          onClick={() => setCorteModal(c)}
          className="-mx-5 -mb-5 w-[calc(100%+2.5rem)] flex items-center justify-between gap-3 border-t border-gray-100 px-5 py-4 text-left text-base font-medium text-blue focus-visible:outline-none after:absolute after:inset-0 after:rounded-xl after:content-[''] focus-visible:after:ring-2 focus-visible:after:ring-blue"
        >
          Ver detalle
          <svg className="w-5 h-5 flex-shrink-0 transition-transform group-hover:translate-x-0.5 motion-reduce:transition-none" fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
        </button>
      </div>
    </article>
  );

  /**
   * Un día en la vista ancha: la fecha (a la izquierda desde lg) y sus turnos en
   * rejilla. Sin turnos, un renglón delgado.
   */
  const renderDiaAncho = (dia) => {
    const turnos = turnosDelDia(dia);
    const hoy = mismoDia(dia, hoy0);
    const futuro = dia > hoy0;
    const fecha = (
      <div className="min-w-0">
        <h4 className={`text-base font-semibold ${hoy ? 'text-blue-700' : 'text-gray-900'}`}>
          {nombreDia(dia)} {dia.getDate()} de {MESES[dia.getMonth()]}
          {hoy && (
            <span className="ml-2 align-middle text-xs font-semibold px-2 py-0.5 rounded-full bg-blue text-white">Hoy</span>
          )}
        </h4>
        {turnos.length > 0 && (
          <p className="text-sm text-gray-600 mt-0.5">{turnos.length === 1 ? '1 turno' : `${turnos.length} turnos`}</p>
        )}
      </div>
    );
    if (turnos.length === 0) {
      return (
        <div key={dia.toISOString()} className="py-4 flex items-center justify-between gap-4 lg:grid lg:grid-cols-[14rem_1fr] lg:gap-8">
          {fecha}
          <p className="text-sm text-gray-500 lg:rounded-xl lg:border lg:border-dashed lg:border-gray-300 lg:px-5 lg:py-3">
            {futuro ? 'Pendiente' : 'Sin corte'}
          </p>
        </div>
      );
    }
    return (
      <div key={dia.toISOString()} className="py-6 lg:grid lg:grid-cols-[14rem_1fr] lg:gap-8">
        <div className="mb-4 lg:mb-0 flex items-start justify-between gap-6 lg:flex-col lg:justify-start lg:gap-4">
          {fecha}
        </div>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {turnos.map((c, i) => tarjetaTurno(c, i, turnos.length))}
        </div>
      </div>
    );
  };

  /** Resumen del período (vista ancha, menos en "Hoy"): ¿cuadró la caja? */
  const resumenPeriodo = () => {
    if (periodo === 'hoy' || periodo === 'ayer' || (periodo === 'custom' && (!desde || !hasta))) return null;
    const contados = visibles.filter((c) => !c.cierre_automatico && c.diferencia != null);
    const cuadran = contados.filter((c) => Math.abs(c.diferencia) < 0.005);
    const faltan = contados.filter((c) => c.diferencia <= -0.005);
    const sobran = contados.filter((c) => c.diferencia >= 0.005);
    const sinConteo = visibles.filter((c) => c.cierre_automatico).length;
    const suma = (l) => l.reduce((t, c) => t + c.diferencia, 0);
    if (visibles.length === 0 && !enCursoVisible) {
      return <p className="text-base text-gray-600">No hay cortes en este período.</p>;
    }
    // Cada cifra en su tarjeta; al tocarla, la lista muestra solo esas cajas.
    const tarjetas = [
      { id: 'cajas', label: 'Cajas', n: visibles.length + (enCursoVisible ? 1 : 0), cuenta: visibles.length, sub: enCursoVisible ? '+ 1 en curso' : null },
      { id: 'cuadran', label: 'Cuadran', n: cuadran.length },
      { id: 'faltan', label: 'Con faltante', n: faltan.length, sub: faltan.length ? fmt(suma(faltan)) : null, color: 'text-red-600' },
      { id: 'sobran', label: 'Con sobrante', n: sobran.length, sub: sobran.length ? `+${fmt(suma(sobran))}` : null, color: 'text-green-700' },
      { id: 'sin', label: 'Sin conteo', n: sinConteo, color: 'text-amber-700' },
    ];
    const activa = tarjetas.find((t) => t.id === filtroResultado);
    return (
      <div className="space-y-4">
        <div className="grid grid-cols-5 gap-4" role="group" aria-label="Resumen del período: toca una cifra para ver esas cajas">
          {tarjetas.map((t) => {
            const elegida = filtroResultado === t.id;
            const vacia = t.n === 0;
            const color = t.n > 0 && t.color ? t.color : 'text-gray-900';
            return (
              <button
                key={t.label}
                type="button"
                disabled={vacia}
                aria-pressed={elegida}
                onClick={() => setFiltroResultado(elegida ? null : t.id)}
                className={`group min-w-0 rounded-2xl border px-5 py-4 text-left transition-[border-color,box-shadow,background-color,transform] duration-150 ease-out motion-reduce:transition-none ${
                  elegida
                    ? 'border-blue bg-light-blue/60 ring-1 ring-blue'
                    : 'border-gray-200 bg-white hover:border-gray-300 hover:shadow-md active:scale-[0.98] motion-reduce:active:scale-100'
                } disabled:cursor-default disabled:hover:border-gray-200 disabled:hover:shadow-none disabled:active:scale-100`}
              >
                <span className="flex items-center justify-between gap-2 text-sm text-gray-600">
                  {t.label}
                  {!vacia && (
                    <svg className={`w-4 h-4 flex-shrink-0 transition-transform motion-reduce:transition-none ${elegida ? 'text-blue rotate-90' : 'text-gray-400 group-hover:translate-x-0.5'}`}
                      fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                    </svg>
                  )}
                </span>
                <span className={`mt-1 block text-2xl font-semibold tabular-nums ${vacia ? 'text-gray-500' : color}`}>{t.cuenta ?? t.n}</span>
                {t.sub && <span className={`mt-0.5 block text-sm tabular-nums ${t.id === 'cajas' ? 'text-gray-600' : color}`}>{t.sub}</span>}
              </button>
            );
          })}
        </div>
        {/* Qué se está mostrando y cómo volver a todas. */}
        {activa && (
          <div className="flex items-center justify-between gap-4 rounded-xl bg-light-blue/60 px-4 py-3">
            <p className="text-base text-dark-blue">
              {activa.id === 'cajas'
                ? <>Mostrando solo <span className="font-semibold">los días con cajas</span></>
                : <>Mostrando solo {activa.n === 1 ? 'la caja' : `las ${activa.n} cajas`} <span className="font-semibold">{activa.label.toLowerCase()}</span></>}
            </p>
            <button
              type="button"
              onClick={() => setFiltroResultado(null)}
              className="flex-shrink-0 text-base font-medium text-blue hover:underline"
            >
              Ver todas
            </button>
          </div>
        )}
      </div>
    );
  };

  /** Con un filtro activo, solo los días que tienen cajas de ese resultado. */
  const conCajas = (dias) => (filtroResultado ? dias.filter((d) => turnosDelDia(d).length > 0) : dias);

  // Celular, tablet y desktop: el día con cada turno en su propia tarjeta.
  const renderDia = (dia) => renderDiaAncho(dia);


  // Agrupa días por semana, con su encabezado (vistas Mes y Año).
  const agruparEnSemanas = (dias) => {
    const semanas = [];
    for (const dia of dias) {
      const clave = inicioSemana(dia).getTime();
      const ultima = semanas[semanas.length - 1];
      if (ultima && ultima.clave === clave) ultima.dias.push(dia);
      else semanas.push({ clave, titulo: fmtSemanaHeader(dia), dias: [dia] });
    }
    return semanas;
  };
  const diasDeMes = (anio, mes) => {
    const ultimo = new Date(anio, mes + 1, 0).getDate();
    return Array.from({ length: ultimo }, (_, i) => new Date(anio, mes, i + 1));
  };
  const diasDeAnio = (anio) => {
    const dias = [];
    for (let m = 0; m < 12; m++) dias.push(...diasDeMes(anio, m));
    return dias;
  };
  const diasDeRango = (desdeStr, hastaStr) => {
    const dias = [];
    const fin = new Date(`${hastaStr}T00:00:00`);
    for (let d = new Date(`${desdeStr}T00:00:00`); d <= fin; d.setDate(d.getDate() + 1)) {
      dias.push(new Date(d));
    }
    return dias;
  };

  return (
    <div className="space-y-10">
      {/* Período: selector que abre su panel. */}
      <div className="space-y-3">
        <div className="flex items-center gap-3">
          <div ref={periodoRef} className="relative flex-1 min-w-0 md:flex-none md:w-96">
            <button
              type="button"
              onClick={() => { setMostrarPeriodo((v) => !v); setSubFiltro(null); }}
              aria-haspopup="menu"
              aria-expanded={mostrarPeriodo}
              className="w-full h-11 flex items-center justify-between gap-2 px-4 rounded-lg border border-gray-300 bg-white text-base text-gray-800 hover:bg-gray-50 transition-colors"
            >
              <span className="truncate">
                <span className="hidden sm:inline text-gray-500">Período: </span>
                <span className="font-medium">{periodo === 'hoy' ? 'Hoy' : periodo === 'ayer' ? 'Ayer' : periodo === 'semana' ? 'Esta semana' : periodo === 'semana_pasada' ? 'Semana pasada' : filtroLabel}</span>
              </span>
              <svg className={`w-4 h-4 flex-shrink-0 text-gray-500 transition-transform ${mostrarPeriodo ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
              </svg>
            </button>
            {mostrarPeriodo && (
              <div role="menu" className="absolute left-0 top-full mt-2 z-20 w-full min-w-[15rem] bg-white border border-gray-200 rounded-xl shadow-lg p-2 max-h-[70vh] overflow-y-auto">
                <div className="flex flex-col gap-1">
                  {PERIODOS.map((op) => {
                    const activo = periodo === op.id;
                    const opCls = `flex items-center justify-between text-left text-base px-3 py-3 rounded-lg transition-colors ${
                      activo ? 'bg-light-blue text-blue-700 font-medium' : 'text-gray-700 hover:bg-gray-50'
                    }`;
                    // Mes y Año despliegan su rejilla aquí mismo.
                    if (op.id === 'mes' || op.id === 'anio') {
                      const abierto = subFiltro === op.id;
                      return (
                        <div key={op.id}>
                          <button type="button" onClick={() => setSubFiltro(abierto ? null : op.id)} aria-expanded={abierto} className={`w-full ${opCls}`}>
                            <span>
                              {op.id === 'mes' ? 'Mes' : 'Año'}
                              {activo && `: ${op.id === 'mes' ? MESES[mesSel] : anioSel}`}
                            </span>
                            <svg className={`w-4 h-4 transition-transform ${abierto ? 'rotate-180' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                            </svg>
                          </button>
                          {abierto && (
                            <div className="grid grid-cols-3 gap-1 mt-1 mb-1">
                              {(op.id === 'mes' ? MESES.map((nombre, idx) => ({ k: idx, t: nombre.slice(0, 3) })) : anios.map((y) => ({ k: y, t: y }))).map(({ k, t }) => {
                                const sel = activo && (op.id === 'mes' ? mesSel === k : anioSel === k);
                                return (
                                  <button
                                    key={k}
                                    type="button"
                                    onClick={() => { if (op.id === 'mes') setMesSel(k); else setAnioSel(k); elegirPeriodo(op.id); }}
                                    className={`text-sm px-2 py-2.5 rounded-lg transition-colors ${sel ? 'bg-blue text-white font-medium' : 'text-gray-700 hover:bg-gray-50'}`}
                                  >
                                    {t}
                                  </button>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      );
                    }
                    return (
                      <button key={op.id} type="button" onClick={() => elegirPeriodo(op.id)} className={opCls}>
                        {op.label}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

        </div>
        {periodo === 'custom' && (
          <div className="flex flex-wrap gap-3 items-center">
            <div className="flex items-center gap-2">
              <label className="text-sm text-gray-600">Desde</label>
              <input type="date" value={desde} onChange={(e) => setDesde(e.target.value)}
                className="h-11 border border-gray-300 rounded-lg px-3 text-base" />
            </div>
            <div className="flex items-center gap-2">
              <label className="text-sm text-gray-600">Hasta</label>
              <input type="date" value={hasta} onChange={(e) => setHasta(e.target.value)}
                className="h-11 border border-gray-300 rounded-lg px-3 text-base" />
            </div>
          </div>
        )}
      </div>

      {ancho && resumenPeriodo()}

      {periodo === 'hoy' || periodo === 'ayer' ? (
        // Solo la tarjeta del día, con sus turnos (hoy, también el que siga en curso).
        <div className="-mt-4">
          {renderDia(periodo === 'ayer' ? ayer0 : hoy0)}
        </div>
      ) : periodo === 'semana' || periodo === 'semana_pasada' ? (
        // Un contenedor por día (lunes → domingo): vacíos sin corte, hoy resaltado y
        // los que no llegan, "Pendiente".
        <div className="-mt-4 divide-y divide-gray-200">
          {conCajas(diasSemana).map(renderDia)}
        </div>
      ) : periodo === 'custom' && (!desde || !hasta) ? (
        <EmptyState>Elige las fechas del rango.</EmptyState>
      ) : (
        // Mes, Año y Personalizado: cada semana con sus días.
        <div className="space-y-12">
          {agruparEnSemanas(conCajas(
            periodo === 'mes' ? diasDeMes(anioSel, mesSel)
              : periodo === 'anio' ? diasDeAnio(anioSel)
              : diasDeRango(desde, hasta)
          )).map((sem) => (
            <div key={sem.clave}>
              <h3 className="text-lg font-bold text-dark-blue px-1 pb-3 border-b-2 border-gray-200">{sem.titulo}</h3>
              <div className="divide-y divide-gray-200">{sem.dias.map(renderDia)}</div>
            </div>
          ))}
        </div>
      )}

      {/* En el body: la capa oscura cubre toda la pantalla, sin huecos arriba. */}
      {corteModal && createPortal(modalCorte(corteModal), document.body)}

      {/* Confirmación de eliminar corte */}
      {confirmEliminar && (
        <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm max-h-modal overflow-y-auto p-6 space-y-4">
            <div className="flex items-center gap-3">
              <span className="flex-shrink-0 w-9 h-9 rounded-full bg-red-100 text-red-600 flex items-center justify-center">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
                </svg>
              </span>
              <h3 className="text-base font-bold text-gray-900">Eliminar corte</h3>
            </div>
            <p className="text-sm text-gray-500">
              ¿Eliminar el corte del{' '}
              <span className="font-semibold text-gray-800">{fmtFechaCorta(confirmEliminar.cerrada_at)}</span>?
              Se borrará junto con sus movimientos. Esta acción no se puede deshacer.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setConfirmEliminar(null)}
                disabled={eliminando}
                className="flex-1 border border-gray-300 text-gray-700 font-medium py-3.5 rounded-lg text-base hover:bg-gray-50 disabled:opacity-60 transition-colors"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={eliminarCorte}
                disabled={eliminando}
                className="flex-1 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-medium py-3.5 rounded-lg text-base transition-colors"
              >
                {eliminando ? 'Eliminando...' : 'Eliminar'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Caja() {
  const { usuario } = useAuth();
  const esAdmin = esAdminFn(usuario?.rol);
  // El Historial (con diferencias de caja) es solo de admins y va primero.
  const tabs = esAdmin
    ? [TABS.find((t) => t.id === 'historial'), ...TABS.filter((t) => t.id !== 'historial')]
    : TABS.filter((t) => t.id !== 'historial');

  // Se entra a una pestaña con ?tab=... (p. ej. desde el Dashboard). Sin él, los
  // admins abren en Historial. ?tab=apertura cae en Corte.
  const [searchParams] = useSearchParams();
  // Sin ?tab, la pestaña la decide la caja: abierta → Movimientos, cerrada →
  // Corte (ver `tabActiva`).
  const [tab, setTab] = useState(() => {
    const req = searchParams.get('tab') === 'apertura' ? 'corte' : searchParams.get('tab');
    return tabs.some((t) => t.id === req) ? req : (esAdmin ? 'historial' : null);
  });
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const fetchActual = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await api.get('/caja/actual');
      setData(result);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let activo = true;
    api.get('/caja/actual')
      .then(result => { if (activo) { setData(result); setError(null); } })
      .catch(e => { if (activo) setError(e.message); })
      .finally(() => { if (activo) setLoading(false); });
    return () => { activo = false; };
  }, []);

  // Tras abrir/cerrar caja conviene mostrar el estado más relevante.
  const handleAbrir = () => { fetchActual(); setTab('movimientos'); };
  const handleCerrar = () => { fetchActual(); setTab(esAdmin ? 'historial' : 'corte'); };

  // Con la caja cerrada no hay Movimientos; se ve Corte (que sirve para abrirla).
  const tabVisible = (t) => t.id !== 'movimientos' || Boolean(data?.abierta);
  const tabActiva = tab == null
    ? (data?.abierta ? 'movimientos' : 'corte')
    : tab === 'movimientos' && data && !data.abierta ? 'corte' : tab;
  const seccionLabel = tabs.find((t) => t.id === tabActiva)?.label ?? '';
  // Todas las pestañas van a todo lo ancho (como Inventario).
  const anchoMd = 'md:max-w-7xl';

  return (
    <div className="min-h-full bg-slate-100">
      {/* Cabecera (barra superior) */}
      <div className="bg-white border-b-2 border-gray-200">
        <div className={`max-w-movil ${anchoMd} mx-auto px-6 md:px-8 pt-10 md:pt-14 pb-4 flex items-start justify-between gap-3`}>
          <div>
            <h1 className="text-xl font-bold text-gray-800">Caja</h1>
            {/* El subtítulo es la sección actual (el período ya se ve en su selector). */}
            <p className="text-sm text-gray-500 mt-0.5">{seccionLabel}</p>
          </div>

          {/* Secciones como botones redondos (como los de Notas); los admins también tienen Historial. */}
          <div className="flex items-center gap-3 flex-shrink-0">
            {tabs.filter(tabVisible).map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                aria-label={t.label}
                title={t.label}
                aria-pressed={tabActiva === t.id}
                className={`w-11 h-11 rounded-full border flex items-center justify-center transition-colors ${
                  tabActiva === t.id
                    ? 'border-blue bg-light-blue text-blue-700'
                    : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                }`}
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d={ICONO_TAB[t.id]} />
                </svg>
              </button>
            ))}
          </div>
        </div>
      </div>

      <SucursalBar />

      {/* Contenido */}
      <div className={`max-w-movil ${anchoMd} mx-auto px-6 md:px-8 py-6 space-y-6`}>

      {loading && tab !== 'historial' && <Spinner />}
      {error && tab !== 'historial' && <ErrorBox message={error} />}

      {!loading && !error && (
        <>
          {tabActiva === 'movimientos' && <Movimientos data={data} onChange={fetchActual} />}
          {tabActiva === 'corte'       && <Corte data={data} onCerrar={handleCerrar} onAbrir={handleAbrir} />}
        </>
      )}
      {tab === 'historial' && <Historial />}
      </div>
    </div>
  );
}
