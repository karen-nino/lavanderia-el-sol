import { useEffect, useMemo, useRef, useState } from 'react';
import { etiquetaEstadoNota } from '../lib/estadoNota';
import { useParams, useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { esAdmin as esAdminFn, esAdminMain as esAdminMainFn } from '../lib/roles';
import { api } from '../lib/api';
import { ES_DEMO } from '../lib/entorno';
import SucursalBar from '../components/SucursalBar';
import EmpleadoEditModal from '../components/EmpleadoEditModal';
import EmpleadoDeleteModal from '../components/EmpleadoDeleteModal';
import NombreEmpleado from '../components/NombreEmpleado';
import { fmtEncendidaConTope, horarioCiclo } from '../lib/tiempoEncendida';
import CargandoPagina from '../components/CargandoPagina';

const fmtMoneda = (n) =>
  '$' + Number(n ?? 0).toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// `fecha` llega como 'YYYY-MM-DD' (día del negocio): con hora, no se corre un día.
const fmtFecha = (iso) =>
  new Date(iso + 'T00:00:00').toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' });

// Filtro de fecha por rangos, como en la página de Notas.
const RANGOS_FECHA = [
  { value: 'TODAS',     label: 'Todas las fechas' },
  { value: 'HOY',       label: 'Hoy' },
  { value: 'AYER',      label: 'Ayer' },
  { value: 'ULTIMOS_7', label: 'Últimos 7 días' },
  { value: 'ESTE_MES',  label: 'Este mes' },
];

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
               'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const MESES_ABR = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

function calcularRangoFecha(rango) {
  if (rango === 'TODAS') return null;
  // Mes específico: 'MES:YYYY-MM'
  if (rango.startsWith('MES:')) {
    const [y, m] = rango.slice(4).split('-').map(Number);
    return { desde: new Date(y, m - 1, 1), hasta: new Date(y, m, 1) };
  }
  // Año completo: 'ANIO:YYYY'
  if (rango.startsWith('ANIO:')) {
    const y = Number(rango.slice(5));
    return { desde: new Date(y, 0, 1), hasta: new Date(y + 1, 0, 1) };
  }
  const ahora = new Date();
  const hoyInicio = new Date(ahora.getFullYear(), ahora.getMonth(), ahora.getDate());
  const manana = new Date(hoyInicio); manana.setDate(manana.getDate() + 1);
  switch (rango) {
    case 'HOY':
      return { desde: hoyInicio, hasta: manana };
    case 'AYER': {
      const ayer = new Date(hoyInicio); ayer.setDate(ayer.getDate() - 1);
      return { desde: ayer, hasta: hoyInicio };
    }
    case 'ULTIMOS_7': {
      const desde = new Date(hoyInicio); desde.setDate(desde.getDate() - 6);
      return { desde, hasta: manana };
    }
    case 'ESTE_MES':
      return { desde: new Date(ahora.getFullYear(), ahora.getMonth(), 1), hasta: manana };
    default:
      return null;
  }
}

const RANGO_LABEL = Object.fromEntries(RANGOS_FECHA.map(r => [r.value, r.label]));

// Etiqueta del botón del filtro, incluyendo mes/año específicos.
function etiquetaRango(rango) {
  if (rango.startsWith('MES:'))  return MESES[Number(rango.slice(9, 11)) - 1];
  if (rango.startsWith('ANIO:')) return rango.slice(5);
  return RANGO_LABEL[rango];
}

const POR_PAGINA = 20;

function ResumenCard({ label, value }) {
  return (
    <div className="bg-white rounded-xl border border-gray-100 shadow-sm px-4 py-3 text-center">
      <p className="text-2xl font-bold text-dark-blue leading-tight">{value}</p>
      <p className="text-sm text-gray-500 mt-1">{label}</p>
    </div>
  );
}

// Número de la tabla que abre su modal de detalle. En 0 no es botón.
function CeldaNumero({ value, onClick }) {
  if (!value) return <span className="text-gray-400">0</span>;
  return (
    <button
      onClick={onClick}
      className="font-medium text-blue hover:text-blue-700 hover:underline underline-offset-2 transition-colors"
    >
      {value}
    </button>
  );
}

/** Celda "Caja": un guion sin turnos; con alguno, un botón al detalle. */
function resumenCaja(cajas) {
  if (cajas.some((c) => c.en_curso)) return { texto: 'En curso', cls: 'text-blue' };
  if (cajas.some((c) => c.contado == null)) return { texto: 'Sin conteo', cls: 'text-amber-600' };
  const dif = cajas.reduce((a, c) => a + c.diferencia, 0);
  if (Math.abs(dif) < 0.005) return { texto: 'Cuadra', cls: 'text-blue' };
  return dif < 0
    ? { texto: `−${fmtMoneda(Math.abs(dif))}`, cls: 'text-red-600' }
    : { texto: `+${fmtMoneda(dif)}`, cls: 'text-green-600' };
}

function CeldaCaja({ cajas, onClick }) {
  if (!cajas?.length) return <span className="text-gray-400">—</span>;
  const { texto, cls } = resumenCaja(cajas);
  return (
    <button
      onClick={onClick}
      className={`font-medium whitespace-nowrap hover:underline underline-offset-2 ${cls}`}
    >
      {texto}{cajas.length > 1 ? ` · ${cajas.length} turnos` : ''}
    </button>
  );
}

/** Turnos de caja de un día, con el desglose del corte. */
function CajaModal({ fecha, cajas, onClose }) {
  const fila = (label, valor, cls = 'text-gray-700') => (
    <div className="flex justify-between gap-3 py-1 text-sm">
      <span className="text-gray-500">{label}</span>
      <span className={`text-right font-medium ${cls}`}>{valor}</span>
    </div>
  );
  const claseDif = (d) => (Math.abs(d) < 0.005 ? 'text-blue' : d < 0 ? 'text-red-600' : 'text-green-600');
  const textoDif = (d) => (Math.abs(d) < 0.005
    ? 'Cuadra'
    : `${d < 0 ? '−' : '+'}${fmtMoneda(Math.abs(d))} (${d < 0 ? 'faltante' : 'sobrante'})`);
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-gray-100 flex-shrink-0">
          <div>
            <h2 className="text-base font-semibold text-gray-900">Caja</h2>
            <p className="text-sm text-gray-500">
              {fecha} · {cajas.length} {cajas.length === 1 ? 'turno' : 'turnos'}
            </p>
          </div>
          <button onClick={onClose} aria-label="Cerrar" className="text-gray-400 hover:text-gray-600">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="overflow-y-auto divide-y divide-gray-100">
          {cajas.map((c) => (
            <div key={c.id} className="px-5 py-4">
              <div className="flex items-baseline justify-between gap-3 mb-2">
                <p className="text-sm font-semibold text-gray-800">
                  {c.apertura} – {c.en_curso ? 'en curso' : (c.cierre ?? '—')}
                </p>
                <span className="text-sm text-gray-400 truncate">{c.sucursal}</span>
              </div>
              {c.cierre_automatico && (
                <p className="mb-2 text-sm font-medium text-amber-700">
                  La app la cerró sola a medianoche: nadie contó el cajón.
                </p>
              )}
              {c.cerro_otro && (
                <p className="mb-2 text-sm text-gray-500">Cerró: {c.cerro_otro}</p>
              )}
              {fila('Caja inicial', fmtMoneda(c.monto_inicial))}
              {fila('Ventas en efectivo', `+${fmtMoneda(c.ventas_efectivo)}`)}
              {fila('Entradas', `+${fmtMoneda(c.entradas)}`)}
              {fila('Gastos', `−${fmtMoneda(c.salidas)}`)}
              {fila(c.en_curso ? 'Esperado hasta ahora' : 'Esperado en caja', fmtMoneda(c.esperado), 'text-gray-900')}
              {c.contado != null && fila('Efectivo contado', fmtMoneda(c.contado), 'text-gray-900')}
              {c.diferencia != null && fila('Diferencia', textoDif(c.diferencia), claseDif(c.diferencia))}
              {c.caja_final != null && fila('Caja final', fmtMoneda(c.caja_final))}
              {c.sobre != null && fila('Sobre', fmtMoneda(c.sobre))}
              {(c.ventas_transferencia > 0 || c.ventas_tarjeta > 0) && (
                <div className="mt-2 pt-2 border-t border-dashed border-gray-200">
                  <p className="text-[11px] font-semibold uppercase tracking-wide text-gray-400">Fuera del cajón</p>
                  {c.ventas_transferencia > 0 && fila('Transferencia', fmtMoneda(c.ventas_transferencia), 'text-gray-500')}
                  {c.ventas_tarjeta > 0 && fila('Tarjeta', fmtMoneda(c.ventas_tarjeta), 'text-gray-500')}
                </div>
              )}
              {c.notas_apertura && <p className="mt-2 text-sm text-gray-500">Nota al abrir: {c.notas_apertura}</p>}
              {c.notas_cierre && <p className="mt-1 text-sm text-gray-500">Nota al cerrar: {c.notas_cierre}</p>}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

/** Renglón de un modal; `sub2` es una segunda línea gris (horario de un ciclo). */
function FilaModal({ left, sub, sub2, right, rightSub, onClick }) {
  const contenido = (
    <>
      <div className="min-w-0">
        <p className={`text-sm truncate ${onClick ? 'text-blue font-medium' : 'text-gray-800'}`}>{left}</p>
        {sub && <p className="text-sm text-gray-400 truncate">{sub}</p>}
        {sub2 && <p className="text-sm text-gray-400 truncate">{sub2}</p>}
      </div>
      {(right != null || rightSub) && (
        <div className="flex flex-col items-end gap-1 flex-shrink-0">
          {right != null && (
            <span className="text-sm font-medium text-gray-700 whitespace-nowrap">{right}</span>
          )}
          {rightSub}
        </div>
      )}
    </>
  );
  const base = 'w-full flex items-center justify-between gap-3 px-5 py-2.5 border-b border-gray-50 last:border-0 text-left';
  return onClick ? (
    <button type="button" onClick={onClick} className={`${base} hover:bg-gray-50 transition-colors`}>
      {contenido}
    </button>
  ) : (
    <div className={base}>{contenido}</div>
  );
}

const tipoMaquinaLabel = (tipo) =>
  tipo === 'secadora'         ? 'Secadora'
  : tipo === 'lavadora_jumbo' ? 'Lavadora jumbo'
  : tipo === 'lavadora_grande' ? 'Lavadora grande'
  : tipo === 'lavadora_chica'  ? 'Lavadora chica'
  : tipo                      ? 'Lavadora'
  :                             '';

const METRICA_TITULO = {
  notas:     'Notas',
  maquinas:  'Máquinas',
  cargas:    'Ciclos',
  productos: 'Productos',
  clientes:  'Clientes',
};

const TIPO_SERVICIO_LABEL = {
  AUTOSERVICIO: 'Autoservicio',
  POR_ENCARGO:  'Por encargo',
  PRODUCTOS:    'Productos',
  EDREDON:      'Edredón',
};

const ESTADO_BADGE = {
  EN_ESPERA:  { label: 'En Espera',    cls: 'bg-gray-100 text-gray-600'     },
  LAVANDO:    { label: 'Lavando',      cls: 'bg-light-blue text-blue-700'   },
  SECANDO:    { label: 'Secando',      cls: 'bg-red-100 text-red-700'       },
  LISTA:      { label: 'Por Entregar', cls: 'bg-yellow-100 text-yellow-800' },
  PAGADA:     { label: 'Pagada',       cls: 'bg-light-green text-green-700' },
  FINALIZADA: { label: 'Finalizada',   cls: 'bg-light-green text-green-700' },
  CANCELADA:  { label: 'Cancelada',    cls: 'bg-red-100 text-red-700'       },
};

function EstadoBadge({ estado, tipoServicio }) {
  const b = ESTADO_BADGE[estado];
  if (!b) return null;
  return (
    <span className={`text-[10px] font-semibold px-2 py-0.5 rounded-full whitespace-nowrap ${b.cls}`}>
      {etiquetaEstadoNota(estado, tipoServicio, b.label)}
    </span>
  );
}

/** Detalle de una métrica de un día. */
function MetricaModal({ metrica, fecha, count, items, onClose }) {
  const navigate = useNavigate();
  const noun = { notas: 'nota', maquinas: 'máquina', cargas: 'ciclo', productos: 'producto', clientes: 'cliente' }[metrica];
  return (
    <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-gray-100 flex-shrink-0">
          <div>
            <h2 className="text-base font-semibold text-gray-900">{METRICA_TITULO[metrica]}</h2>
            <p className="text-sm text-gray-500">{fecha} · {count} {count === 1 ? noun : `${noun}s`}</p>
          </div>
          <button onClick={onClose} aria-label="Cerrar" className="text-gray-400 hover:text-gray-600">
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
        <div className="overflow-y-auto py-1">
          {items.length === 0 ? (
            <p className="text-center text-gray-400 text-sm py-10">Sin registros</p>
          ) : metrica === 'notas' ? (
            items.map((n, i) => (
              <FilaModal key={i} left={`Nota ${n.folio}`}
                sub={[TIPO_SERVICIO_LABEL[n.tipo_servicio] ?? n.tipo_servicio, n.cliente].filter(Boolean).join(' · ')}
                right={fmtMoneda(n.precio)}
                rightSub={<EstadoBadge estado={n.estado} tipoServicio={n.tipo_servicio} />}
                onClick={n.id ? () => { onClose(); navigate(`/notas/${n.id}`); } : undefined} />
            ))
          ) : metrica === 'maquinas' ? (
            items.map((m, i) => (
              <FilaModal key={i} left={m.nombre} sub={tipoMaquinaLabel(m.tipo)}
                right={`${m.usos} ${m.usos === 1 ? 'uso' : 'usos'}`} />
            ))
          ) : metrica === 'cargas' ? (
            items.map((c, i) => (
              // Un ciclo por renglón: la nota, inicio, fin y minutos encendida.
              <FilaModal key={i} left={c.descripcion} sub={c.folio ? `Nota ${c.folio}` : null}
                sub2={[horarioCiclo(c), fmtEncendidaConTope(c.segundos, c.tope)]
                  .filter(Boolean).join(' · ') || null}
                right={fmtMoneda(c.precio)} />
            ))
          ) : metrica === 'productos' ? (
            <>
              <div className="flex items-center gap-3 px-5 py-2 border-b border-gray-100 text-[11px] font-semibold uppercase tracking-wide text-gray-400">
                <span className="flex-1">Producto</span>
                <span className="w-24">Marca</span>
                <span className="w-12 text-right">Cant.</span>
                <span className="w-20 text-right">Vendido</span>
              </div>
              {items.map((p, i) => (
                <div key={i} className="flex items-center gap-3 px-5 py-2.5 border-b border-gray-50 last:border-0">
                  <span className="flex-1 min-w-0 truncate text-sm text-gray-800">{p.nombre}</span>
                  <span className="w-24 truncate text-sm text-gray-500">{p.marca ?? '—'}</span>
                  <span className="w-12 text-right text-sm text-gray-700">{p.cantidad}</span>
                  <span className="w-20 text-right text-sm font-medium text-gray-700">{fmtMoneda(p.vendido)}</span>
                </div>
              ))}
            </>
          ) : (
            items.map((cl, i) => (
              <FilaModal key={i} left={cl.nombre} sub={cl.folio ? `Nota ${cl.folio}` : null} />
            ))
          )}
        </div>
      </div>
    </div>
  );
}

export default function EmpleadoDesempeno() {
  const { id } = useParams();
  const navigate = useNavigate();
  const { usuario } = useAuth();

  const [data,    setData]    = useState(null);
  const [loading, setLoading] = useState(true);
  const [error,   setError]   = useState('');
  const [modal,        setModal]        = useState(null); // { dia, metrica }
  const [modalCaja,    setModalCaja]    = useState(null); // día cuyos turnos de caja se ven
  const [rangoFecha,   setRangoFecha]   = useState('TODAS');
  const [mostrarFecha, setMostrarFecha] = useState(false);
  const [modalFecha,   setModalFecha]   = useState(null); // 'MES' | 'ANIO' | null
  const [pagina,       setPagina]       = useState(1);
  const fechaRef = useRef(null);

  // Editar / eliminar (modales reutilizables) y menú de acciones (⋯)
  const [sucursales, setSucursales] = useState([]);
  const [editOpen,   setEditOpen]   = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [menuOpen,   setMenuOpen]   = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    let activo = true;
    api.get(`/usuarios/${id}/desempeno`)
      .then(d => { if (activo) setData(d); })
      .catch(e => { if (activo) setError(e.message); })
      .finally(() => { if (activo) setLoading(false); });
    return () => { activo = false; };
  }, [id]);

  const esPruebaUsuario = usuario?.es_prueba === true;
  useEffect(() => {
    /* Al personal real no se le asigna la de pruebas (el Admin Main sí la recibe). */
    api.get('/sucursales')
      .then(d => setSucursales((d ?? []).filter(s => esPruebaUsuario || !s.oculta)))
      .catch(() => {});
  }, [esPruebaUsuario]);

  const empleado      = data?.empleado;
  const esMismoUsuario = usuario?.id === empleado?.id;
  // Solo el Admin Main modifica o elimina a un admin; cada quien se edita a sí
  // mismo. Nadie elimina su propia cuenta. Un usuario de prueba solo consulta (salvo en la demo).
  const puedeModificar = !!empleado && esAdminFn(usuario?.rol)
    && (usuario?.es_prueba !== true || ES_DEMO)
    && (esMismoUsuario || !esAdminFn(empleado.rol) || esAdminMainFn(usuario?.rol));
  const puedeEliminar  = puedeModificar && !esMismoUsuario;

  const onGuardado = (actualizado) => {
    setData(prev => (prev ? { ...prev, empleado: { ...prev.empleado, ...actualizado } } : prev));
    setEditOpen(false);
  };
  const onEliminado = () => {
    setDeleteOpen(false);
    navigate('/empleados');
  };

  // Cierra el dropdown de fecha al hacer clic fuera.
  useEffect(() => {
    if (!mostrarFecha) return;
    const onDown = (e) => {
      if (fechaRef.current && !fechaRef.current.contains(e.target)) setMostrarFecha(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [mostrarFecha]);

  // Cierra el menú de acciones (⋯) al hacer clic fuera.
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  // Filtro por rango de fecha (mismo criterio que Notas).
  const rango = useMemo(() => calcularRangoFecha(rangoFecha), [rangoFecha]);
  const diasFiltrados = useMemo(() => {
    const dias = data?.dias ?? [];
    if (!rango) return dias;
    return dias.filter(d => {
      const f = new Date(d.fecha + 'T00:00:00');
      return f >= rango.desde && f < rango.hasta;
    });
  }, [data, rango]);

  // Años con actividad (desc) y meses del año en curso con actividad, para los
  // selectores "Por año" / "Por mes".
  const anioActual = new Date().getFullYear();
  const { aniosConDatos, mesesAnioActual } = useMemo(() => {
    const anios = new Set();
    const mesesActual = new Set(); // números de mes (1-12) del año en curso
    for (const d of (data?.dias ?? [])) {
      const [y, m] = d.fecha.split('-').map(Number);
      if (!y) continue;
      anios.add(y);
      if (y === anioActual) mesesActual.add(m);
    }
    return {
      aniosConDatos: [...anios].sort((a, b) => b - a),
      mesesAnioActual: mesesActual,
    };
  }, [data, anioActual]);

  const totalPaginas = Math.max(1, Math.ceil(diasFiltrados.length / POR_PAGINA));
  const paginaSegura = Math.min(pagina, totalPaginas);
  const diasPagina   = diasFiltrados.slice((paginaSegura - 1) * POR_PAGINA, paginaSegura * POR_PAGINA);

  // Al elegir un rango se vuelve a la primera página.
  const elegirRango = (v) => { setRangoFecha(v); setMostrarFecha(false); setPagina(1); };

  return (
    <div className="min-h-full bg-slate-100">
      {/* Cabecera */}
      <div className="bg-white border-b-2 border-gray-200">
        <div className="max-w-movil md:max-w-7xl mx-auto px-6 md:px-8 pt-10 md:pt-14 pb-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => navigate('/empleados')}
              aria-label="Volver"
              className="w-11 h-11 rounded-full border border-gray-300 text-gray-700 flex items-center justify-center hover:bg-gray-50 transition duration-200 ease-out active:scale-[1.3] active:bg-white active:shadow-md flex-shrink-0"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <div className="min-w-0">
              <NombreEmpleado
                nombre={data?.empleado?.nombre}
                apellido={data?.empleado?.apellido}
                className="text-xl font-bold text-gray-900"
              />
              <p className="text-sm text-gray-500">{esMismoUsuario ? 'Mi cuenta' : 'Detalles'}</p>
            </div>
          </div>

          {/* En la propia cuenta no hay menú (el perfil se edita en Ajustes → Mi Perfil). */}
          {!esMismoUsuario && (puedeModificar || puedeEliminar) && (
            <div ref={menuRef} className="relative flex-shrink-0">
              <button
                onClick={() => setMenuOpen(v => !v)}
                aria-label="Acciones"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                className="w-11 h-11 rounded-full border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 flex items-center justify-center transition-colors"
              >
                <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
                  <circle cx="12" cy="5" r="2" />
                  <circle cx="12" cy="12" r="2" />
                  <circle cx="12" cy="19" r="2" />
                </svg>
              </button>

              {menuOpen && (
                <div
                  role="menu"
                  className="absolute right-0 top-12 z-20 bg-white border border-gray-200 rounded-xl shadow-lg p-1 w-44"
                >
                  {puedeModificar && (
                    <button
                      role="menuitem"
                      onClick={() => { setMenuOpen(false); setEditOpen(true); }}
                      className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-sm text-gray-700 hover:bg-light-blue hover:text-blue-700 transition-colors"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                          d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                      </svg>
                      Editar
                    </button>
                  )}
                  {puedeEliminar && (
                    <button
                      role="menuitem"
                      onClick={() => { setMenuOpen(false); setDeleteOpen(true); }}
                      className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-sm text-red-600 hover:bg-red-50 transition-colors"
                    >
                      <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                          d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                      </svg>
                      Eliminar
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      <SucursalBar />

      {/* Contenido */}
      <div className="px-6 md:px-8 py-6 max-w-movil md:max-w-7xl mx-auto">
        {loading ? (
          <div className="py-16 flex justify-center"><CargandoPagina /></div>
        ) : error ? (
          <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3">{error}</div>
        ) : data && data.dias.length === 0 ? (
          <div className="bg-white rounded-xl border border-gray-100 shadow-sm">
            <p className="text-center text-gray-400 text-sm py-16">Este empleado aún no tiene actividad registrada.</p>
          </div>
        ) : data ? (
          <div className="space-y-6">
            {/* Resumen */}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
              <ResumenCard label="Días activos" value={data.resumen.dias_activos} />
              <ResumenCard label="Notas" value={data.resumen.notas} />
              <ResumenCard label="Vendido" value={fmtMoneda(data.resumen.vendido)} />
              <ResumenCard label="Ciclos" value={data.resumen.cargas} />
            </div>

            {/* Tabla por día */}
            <div className="bg-white rounded-xl border border-gray-100 shadow-sm">
              <div className="px-5 py-4 border-b border-gray-100 flex items-center gap-3">
                <h2 className="text-sm font-semibold text-gray-800 mr-auto">Desempeño por día</h2>
                <div ref={fechaRef} className="relative">
                  <button
                    type="button"
                    onClick={() => setMostrarFecha(v => !v)}
                    className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-sm font-medium transition-colors ${
                      rangoFecha !== 'TODAS'
                        ? 'border-blue bg-light-blue text-blue-700'
                        : 'border-gray-300 bg-white text-gray-700 hover:bg-gray-50'
                    }`}
                  >
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <rect x="3" y="5" width="18" height="16" rx="2" strokeWidth={2} />
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 10h18M8 3v4M16 3v4" />
                    </svg>
                    {etiquetaRango(rangoFecha)}
                  </button>
                  {mostrarFecha && (
                    <div className="absolute right-0 top-12 z-10 bg-white border border-gray-200 rounded-xl shadow-lg p-3 w-56">
                      <p className="text-sm font-semibold text-gray-500 uppercase mb-2 px-1">Fecha</p>
                      <div className="flex flex-col gap-1">
                        {RANGOS_FECHA.map(r => (
                          <button
                            key={r.value}
                            type="button"
                            onClick={() => elegirRango(r.value)}
                            className={`text-left text-sm px-3 py-2 rounded-lg transition-colors ${
                              rangoFecha === r.value
                                ? 'bg-light-blue text-blue-700 font-medium'
                                : 'text-gray-700 hover:bg-gray-50'
                            }`}
                          >
                            {r.label}
                          </button>
                        ))}

                        <button
                          type="button"
                          onClick={() => { setMostrarFecha(false); setModalFecha('MES'); }}
                          className={`text-left text-sm px-3 py-2 rounded-lg transition-colors ${
                            rangoFecha.startsWith('MES:')
                              ? 'bg-light-blue text-blue-700 font-medium'
                              : 'text-gray-700 hover:bg-gray-50'
                          }`}
                        >
                          {rangoFecha.startsWith('MES:') ? MESES[Number(rangoFecha.slice(9, 11)) - 1] : 'Por mes'}
                        </button>
                        <button
                          type="button"
                          onClick={() => { setMostrarFecha(false); setModalFecha('ANIO'); }}
                          className={`text-left text-sm px-3 py-2 rounded-lg transition-colors ${
                            rangoFecha.startsWith('ANIO:')
                              ? 'bg-light-blue text-blue-700 font-medium'
                              : 'text-gray-700 hover:bg-gray-50'
                          }`}
                        >
                          {rangoFecha.startsWith('ANIO:') ? rangoFecha.slice(5) : 'Por año'}
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
              <div className="overflow-x-auto">
                <table className="min-w-full text-sm">
                  <thead className="bg-gray-50 text-gray-500 text-sm uppercase">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-medium">Fecha</th>
                      <th className="text-left px-4 py-2.5 font-medium">Entrada</th>
                      <th className="text-left px-4 py-2.5 font-medium">Salida</th>
                      <th className="text-right px-4 py-2.5 font-medium">Notas</th>
                      <th className="text-right px-4 py-2.5 font-medium">Vendido</th>
                      <th className="text-right px-4 py-2.5 font-medium">Máquinas</th>
                      <th className="text-right px-4 py-2.5 font-medium">Ciclos</th>
                      <th className="text-right px-4 py-2.5 font-medium">Productos</th>
                      <th className="text-right px-4 py-2.5 font-medium">Clientes</th>
                      <th className="text-right px-4 py-2.5 font-medium">Caja</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-gray-100">
                    {diasPagina.length === 0 ? (
                      <tr>
                        <td colSpan={10} className="px-4 py-10 text-center text-gray-400 text-sm">
                          No hay días en el rango seleccionado.
                        </td>
                      </tr>
                    ) : diasPagina.map((d) => (
                      <tr key={d.fecha} className="hover:bg-gray-50">
                        <td className="px-4 py-2.5 text-gray-700 whitespace-nowrap">{fmtFecha(d.fecha)}</td>
                        <td className="px-4 py-2.5 text-gray-700 whitespace-nowrap">{d.checkin ?? '—'}</td>
                        <td className="px-4 py-2.5 text-gray-700 whitespace-nowrap">{d.salida ?? '—'}</td>
                        <td className="px-4 py-2.5 text-right">
                          <CeldaNumero value={d.notas} onClick={() => setModal({ dia: d, metrica: 'notas' })} />
                        </td>
                        <td className="px-4 py-2.5 text-right font-medium text-dark-blue">{fmtMoneda(d.vendido)}</td>
                        <td className="px-4 py-2.5 text-right">
                          <CeldaNumero value={d.maquinas} onClick={() => setModal({ dia: d, metrica: 'maquinas' })} />
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <CeldaNumero value={d.cargas} onClick={() => setModal({ dia: d, metrica: 'cargas' })} />
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <CeldaNumero value={d.productos} onClick={() => setModal({ dia: d, metrica: 'productos' })} />
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <CeldaNumero value={d.clientes} onClick={() => setModal({ dia: d, metrica: 'clientes' })} />
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <CeldaCaja cajas={d.detalle?.cajas} onClick={() => setModalCaja(d)} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex items-center justify-between px-5 py-3 border-t border-gray-100 text-sm">
                <button
                  type="button"
                  onClick={() => setPagina(p => Math.max(1, p - 1))}
                  disabled={paginaSegura <= 1}
                  className="px-3 py-1.5 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Anterior
                </button>
                <span className="text-gray-500">Página {paginaSegura} de {totalPaginas}</span>
                <button
                  type="button"
                  onClick={() => setPagina(p => Math.min(totalPaginas, p + 1))}
                  disabled={paginaSegura >= totalPaginas}
                  className="px-3 py-1.5 rounded-lg border border-gray-300 text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
                >
                  Siguiente
                </button>
              </div>
            </div>
          </div>
        ) : null}
        {/* Espacio para ver el desplegable de fecha completo sobre la barra inferior. */}
        {mostrarFecha && <div className="h-80" aria-hidden />}
      </div>

      {modalCaja && (
        <CajaModal
          fecha={fmtFecha(modalCaja.fecha)}
          cajas={modalCaja.detalle?.cajas ?? []}
          onClose={() => setModalCaja(null)}
        />
      )}

      {modal && (
        <MetricaModal
          metrica={modal.metrica}
          fecha={fmtFecha(modal.dia.fecha)}
          count={modal.dia[modal.metrica]}
          items={modal.dia.detalle?.[modal.metrica] ?? []}
          onClose={() => setModal(null)}
        />
      )}

      {/* "Por mes": los 12 meses del año en curso; sin actividad, deshabilitados. */}
      {modalFecha === 'MES' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40" onClick={() => setModalFecha(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-xs max-h-modal overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-base font-semibold text-gray-900">Selecciona un mes</h3>
              <span className="text-sm font-medium text-gray-500">{anioActual}</span>
            </div>
            <div className="grid grid-cols-4 gap-2">
              {MESES_ABR.map((abr, i) => {
                const mesNum   = i + 1;
                const ym       = `${anioActual}-${String(mesNum).padStart(2, '0')}`;
                const hayDatos = mesesAnioActual.has(mesNum);
                const activo   = rangoFecha === `MES:${ym}`;
                return (
                  <button
                    key={abr}
                    type="button"
                    disabled={!hayDatos}
                    onClick={() => { setRangoFecha(`MES:${ym}`); setPagina(1); setModalFecha(null); }}
                    className={`py-2.5 rounded-lg text-sm font-medium transition-colors ${
                      activo
                        ? 'bg-blue text-white'
                        : hayDatos
                          ? 'bg-gray-50 text-gray-800 hover:bg-gray-100'
                          : 'text-gray-300 cursor-not-allowed'
                    }`}
                  >
                    {abr}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* Selector "Por año": años con actividad. */}
      {modalFecha === 'ANIO' && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/40" onClick={() => setModalFecha(null)}>
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-xs max-h-modal overflow-y-auto p-5" onClick={e => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-gray-900 mb-4">Selecciona un año</h3>
            {aniosConDatos.length === 0 ? (
              <p className="text-sm text-gray-500">No hay actividad registrada.</p>
            ) : (
              <div className="grid grid-cols-3 gap-2">
                {aniosConDatos.map(anio => {
                  const activo = rangoFecha === `ANIO:${anio}`;
                  return (
                    <button
                      key={anio}
                      type="button"
                      onClick={() => { setRangoFecha(`ANIO:${anio}`); setPagina(1); setModalFecha(null); }}
                      className={`py-2.5 rounded-lg text-sm font-medium transition-colors ${
                        activo ? 'bg-blue text-white' : 'bg-gray-50 text-gray-800 hover:bg-gray-100'
                      }`}
                    >
                      {anio}
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {editOpen && empleado && (
        <EmpleadoEditModal
          empleado={empleado}
          sucursales={sucursales}
          onClose={() => setEditOpen(false)}
          onSaved={onGuardado}
        />
      )}

      {deleteOpen && empleado && (
        <EmpleadoDeleteModal
          empleado={empleado}
          onClose={() => setDeleteOpen(false)}
          onDeleted={onEliminado}
        />
      )}
    </div>
  );
}
