import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { etiquetaEstadoNota } from '../lib/estadoNota';
import { ES_DEMO } from '../lib/entorno';
import { useAuth } from '../context/AuthContext';
import { esAdmin as esAdminFn } from '../lib/roles';
import { capitalizarNombre } from '../lib/texto';
import SucursalBar from '../components/SucursalBar';
import { telefonoLegible } from '../lib/telefono';
import CargandoPagina from '../components/CargandoPagina';

const INPUT_CLS =
  'w-full px-4 py-3.5 border border-gray-300 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-blue focus:border-transparent transition';

const FORM_INIT = { nombre: '', apellido: '', telefono: '' };

const ALFABETO = [...'ABCDEFGHIJKLMNÑOPQRSTUVWXYZ', '#'];

/** Estado de la nota en el historial del cliente (como el badge de Notas). */
const ESTADO_NOTA = {
  EN_ESPERA:  { label: 'En Espera',    cls: 'bg-gray-100 text-gray-600' },
  LAVANDO:    { label: 'Lavando',      cls: 'bg-light-blue text-blue-700' },
  SECANDO:    { label: 'Secando',      cls: 'bg-red-100 text-red-700' },
  LISTA:      { label: 'Por Entregar', cls: 'bg-yellow-100 text-yellow-800' },
  PAGADA:     { label: 'Pagada',       cls: 'bg-light-green text-green-700' },
  FINALIZADA: { label: 'Finalizada',   cls: 'bg-light-green text-green-700' },
  CANCELADA:  { label: 'Cancelada',    cls: 'bg-red-100 text-red-700' },
};

/** "15/10/26 · 3:40 pm" */
function fmtFechaNota(iso) {
  const d = new Date(iso);
  const fecha = d.toLocaleDateString('es-MX', { day: '2-digit', month: '2-digit', year: '2-digit' });
  const hora = d.toLocaleTimeString('es-MX', { hour: 'numeric', minute: '2-digit', hour12: true });
  return `${fecha} · ${hora}`;
}

/** Logo de WhatsApp. */
function IconoWhatsapp({ className }) {
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 24 24">
      <path d="M.057 24l1.687-6.163a11.867 11.867 0 01-1.587-5.945C.16 5.335 5.495 0 12.05 0a11.817 11.817 0 018.413 3.488 11.824 11.824 0 013.48 8.413c-.003 6.557-5.338 11.892-11.893 11.892a11.9 11.9 0 01-5.688-1.448L.057 24zm6.597-3.807c1.676.995 3.276 1.591 5.392 1.592 5.448 0 9.886-4.434 9.889-9.885.002-5.462-4.415-9.89-9.881-9.892-5.452 0-9.887 4.434-9.889 9.884-.001 2.225.651 3.891 1.746 5.634l-.999 3.648 3.742-.981zm11.387-5.464c-.074-.124-.272-.198-.57-.347-.297-.149-1.758-.868-2.031-.967-.272-.099-.47-.149-.669.149-.198.297-.768.967-.941 1.165-.173.198-.347.223-.644.074-.297-.149-1.255-.462-2.39-1.475-.883-.788-1.48-1.761-1.653-2.059-.173-.297-.018-.458.13-.606.134-.133.297-.347.446-.521.151-.172.2-.296.3-.495.099-.198.05-.372-.025-.521-.075-.148-.669-1.611-.916-2.206-.242-.579-.487-.501-.669-.51l-.57-.01c-.198 0-.52.074-.792.372s-1.04 1.016-1.04 2.479 1.065 2.876 1.213 3.074c.149.198 2.096 3.2 5.077 4.487.709.306 1.262.489 1.694.626.712.226 1.36.194 1.872.118.571-.085 1.758-.719 2.006-1.413.248-.694.248-1.289.173-1.413z" />
    </svg>
  );
}

/**
 * Botón ⋮ del modal de cliente: Editar y Eliminar, fuera de la vista para no
 * tocarlos sin querer (como el de los productos en Inventario).
 */
function MenuOpcionesCliente({ onEditar, onEliminar }) {
  const [abierto, setAbierto] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!abierto) return undefined;
    const fuera = (e) => { if (ref.current && !ref.current.contains(e.target)) setAbierto(false); };
    document.addEventListener('mousedown', fuera);
    document.addEventListener('touchstart', fuera);
    return () => {
      document.removeEventListener('mousedown', fuera);
      document.removeEventListener('touchstart', fuera);
    };
  }, [abierto]);

  const OPCION_CLS = 'w-full flex items-center gap-3 px-4 py-3.5 text-left text-sm font-medium';
  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setAbierto((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={abierto}
        aria-label="Más opciones"
        className="p-1.5 rounded-lg text-gray-400 hover:bg-gray-100 hover:text-gray-600 transition-colors"
      >
        <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
          <circle cx="12" cy="5" r="1.8" />
          <circle cx="12" cy="12" r="1.8" />
          <circle cx="12" cy="19" r="1.8" />
        </svg>
      </button>
      {abierto && (
        <div role="menu" className="absolute right-0 mt-1 z-10 w-52 bg-white border border-gray-200 rounded-xl shadow-lg overflow-hidden">
          <button type="button" role="menuitem" onClick={() => { setAbierto(false); onEditar(); }}
            className={`${OPCION_CLS} text-gray-700 hover:bg-gray-50`}>
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"> <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" /> </svg>
            Editar
          </button>
          {/* Separado del resto: es lo único que no se puede deshacer. */}
          {onEliminar && (
            <button type="button" role="menuitem" onClick={() => { setAbierto(false); onEliminar(); }}
              className={`${OPCION_CLS} text-red-600 hover:bg-red-50 border-t border-gray-100`}>
              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"> <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /> </svg>
              Eliminar
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default function Clientes() {
  const navigate = useNavigate();
  const { usuario } = useAuth();
  const esAdmin = esAdminFn(usuario?.rol);

  const [clientes, setClientes]       = useState([]);
  const [busqueda, setBusqueda]       = useState('');
  const [loading, setLoading]         = useState(true);
  const [error, setError]             = useState('');

  // Modal crear
  const [modalOpen, setModalOpen]     = useState(false);
  const [form, setForm]               = useState(FORM_INIT);
  const [guardando, setGuardando]     = useState(false);
  const [formError, setFormError]     = useState('');

  // Modal editar
  const [editCliente, setEditCliente] = useState(null); // cliente a editar
  const [editForm, setEditForm]       = useState(FORM_INIT);
  const [editando, setEditando]       = useState(false);
  const [editError, setEditError]     = useState('');

  // Modal eliminar
  const [deleteCliente, setDeleteCliente] = useState(null); // cliente a eliminar
  const [eliminando, setEliminando]       = useState(false);
  const [deleteError, setDeleteError]     = useState('');

  // Selección múltiple (admin, desktop) para borrado en lote.
  const [seleccionados, setSeleccionados] = useState(() => new Set());
  const [bulkOpen, setBulkOpen]           = useState(false);
  const [bulkInfo, setBulkInfo]           = useState(null); // { bloqueados, eliminables }
  const [bulkLoading, setBulkLoading]     = useState(false);
  const [bulkDeleting, setBulkDeleting]   = useState(false);
  const [bulkError, setBulkError]         = useState('');

  // Modal info (mobile)
  const [infoCliente, setInfoCliente]     = useState(null);
  // Notas del cliente del modal: { id, notas } y si está abierto el modal con la lista.
  const [notasCargadas, setNotasCargadas] = useState(null);
  const [verNotas, setVerNotas]           = useState(false);
  // En escritorio las notas se abren desde la tabla, sin el modal del cliente.
  const [notasDesdeTabla, setNotasDesdeTabla] = useState(false);
  // Demo: con quién se "abrió" el chat, que no se abre (los teléfonos de la
  // demo podrían ser de alguien).
  const [chatSimulado, setChatSimulado]   = useState('');

  // Altura de la cabecera sticky, para compensarla al saltar a una letra.
  const stickyRef = useRef(null);

  // Letra bajo el dedo al deslizar sobre el índice; el ref evita saltos repetidos.
  const [letraActiva, setLetraActiva] = useState(null);
  const letraActivaRef = useRef(null);

  useEffect(() => {
    api.get('/clientes')
      .then(setClientes)
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
  }, []);

  // Minúsculas y sin acentos, para que la búsqueda los ignore.
  const normalizar = (s) =>
    (s ?? '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '');
  const q = normalizar(busqueda.trim());
  // Coincide si alguna palabra del nombre o apellido empieza con la búsqueda.
  const empiezaAlguna = (texto) =>
    normalizar(texto).split(/\s+/).some(w => w.startsWith(q));
  const filtrados = clientes.filter(c =>
    empiezaAlguna(`${c.nombre} ${c.apellido ?? ''}`) ||
    (c.telefono && c.telefono.includes(busqueda))
  );

  // ── Agrupación por letra inicial (lista mobile) ────────
  const inicial = (c) => {
    const ch = (c.nombre ?? '').trim().charAt(0).toUpperCase();
    if (ch === 'Ñ') return 'Ñ';
    const norm = ch.normalize('NFD').replace(/[̀-ͯ]/g, '');
    return /[A-Z]/.test(norm) ? norm : '#';
  };

  const ordenados = [...filtrados].sort((a, b) =>
    `${a.nombre} ${a.apellido ?? ''}`.localeCompare(`${b.nombre} ${b.apellido ?? ''}`, 'es')
  );

  const grupos = [];
  const grupoPorLetra = {};
  ordenados.forEach(c => {
    const letra = inicial(c);
    let g = grupoPorLetra[letra];
    if (!g) { g = { letra, items: [] }; grupoPorLetra[letra] = g; grupos.push(g); }
    g.items.push(c);
  });

  const scrollToLetra = (letra, suave = true) => {
    const el = document.getElementById(`cli-letra-${letra}`);
    if (!el) return;
    const offset = (stickyRef.current?.offsetHeight ?? 0) + 8;
    el.style.scrollMarginTop = `${offset}px`;
    // Instantáneo durante el arrastre: con smooth los saltos se encolan.
    el.scrollIntoView({ behavior: suave ? 'smooth' : 'auto', block: 'start' });
  };

  // ── Arrastre sobre el índice (seleccionar letra por letra) ──
  const letraBajoElDedo = (touch) => {
    const el = document.elementFromPoint(touch.clientX, touch.clientY);
    return el?.closest('[data-letra]')?.dataset.letra ?? null;
  };

  const handleIndiceTouch = (e) => {
    const touch = e.touches[0];
    if (!touch) return;
    const letra = letraBajoElDedo(touch);
    if (!letra || !grupoPorLetra[letra]) return;
    if (letra !== letraActivaRef.current) {
      letraActivaRef.current = letra;
      setLetraActiva(letra);
      scrollToLetra(letra, false);
    }
  };

  const handleIndiceTouchEnd = () => {
    letraActivaRef.current = null;
    setLetraActiva(null);
  };

  // Notas del cliente al abrir su modal.
  const idInfo = infoCliente?.id;
  useEffect(() => {
    if (idInfo == null) return undefined;
    let activo = true;
    api.get(`/notas?cliente_id=${idInfo}`)
      .then(data => { if (activo) setNotasCargadas({ id: idInfo, notas: data ?? [] }); })
      .catch(() => { if (activo) setNotasCargadas({ id: idInfo, notas: null }); });
    return () => { activo = false; };
  }, [idInfo]);
  const notasCliente = notasCargadas && notasCargadas.id === idInfo ? notasCargadas.notas : undefined;
  const cerrarInfo = () => { setInfoCliente(null); setVerNotas(false); setNotasDesdeTabla(false); };
  const abrirNotasDesdeTabla = (c) => { setInfoCliente(c); setVerNotas(true); setNotasDesdeTabla(true); };

  // ── Crear ──────────────────────────────────────────────
  const abrirModal = () => { setForm(FORM_INIT); setFormError(''); setModalOpen(true); };
  const cerrarModal = () => setModalOpen(false);
  const handleChange = e => {
    const { name, value } = e.target;
    setForm(f => ({ ...f, [name]: name === 'telefono' ? value.replace(/\D/g, '') : value }));
  };

  const handleSubmit = async e => {
    e.preventDefault();
    setFormError('');
    setGuardando(true);
    try {
      const payload = {
        ...form,
        nombre:   capitalizarNombre(form.nombre),
        apellido: capitalizarNombre(form.apellido),
      };
      const nuevo = await api.post('/clientes', payload);
      setClientes(prev => [...prev, nuevo].sort((a, b) => a.nombre.localeCompare(b.nombre)));
      cerrarModal();
    } catch (err) {
      setFormError(err.message);
    } finally {
      setGuardando(false);
    }
  };

  // ── Editar ─────────────────────────────────────────────
  const abrirEditar = (c) => {
    setEditCliente(c);
    setEditForm({ nombre: c.nombre, apellido: c.apellido ?? '', telefono: c.telefono ?? '' });
    setEditError('');
  };
  const cerrarEditar = () => setEditCliente(null);
  const handleEditChange = e => {
    const { name, value } = e.target;
    setEditForm(f => ({ ...f, [name]: name === 'telefono' ? value.replace(/\D/g, '') : value }));
  };

  const handleEditSubmit = async e => {
    e.preventDefault();
    setEditError('');
    setEditando(true);
    try {
      const payload = {
        ...editForm,
        nombre:   capitalizarNombre(editForm.nombre),
        apellido: capitalizarNombre(editForm.apellido),
      };
      const actualizado = await api.patch(`/clientes/${editCliente.id}`, payload);
      setClientes(prev =>
        prev.map(c => c.id === actualizado.id ? actualizado : c)
            .sort((a, b) => a.nombre.localeCompare(b.nombre))
      );
      cerrarEditar();
    } catch (err) {
      setEditError(err.message);
    } finally {
      setEditando(false);
    }
  };

  // ── WhatsApp ───────────────────────────────────────────
  const abrirWhatsapp = (c) => {
    const digits = String(c.telefono ?? '').replace(/\D/g, '');
    if (digits.length === 0) return;
    if (ES_DEMO) { setChatSimulado([c.nombre, c.apellido].filter(Boolean).join(' ')); return; }
    const phone = digits.startsWith('52') ? digits : `52${digits}`;
    window.open(`https://wa.me/${phone}`, '_blank', 'noopener,noreferrer');
  };

  // ── Eliminar ───────────────────────────────────────────
  const abrirEliminar = (c) => { setDeleteCliente(c); setDeleteError(''); };
  const cerrarEliminar = () => setDeleteCliente(null);

  const handleDelete = async () => {
    setDeleteError('');
    setEliminando(true);
    try {
      await api.delete(`/clientes/${deleteCliente.id}`);
      setClientes(prev => prev.filter(c => c.id !== deleteCliente.id));
      cerrarEliminar();
    } catch (err) {
      setDeleteError(err.message);
    } finally {
      setEliminando(false);
    }
  };

  // ── Selección múltiple ─────────────────────────────────
  const toggleSeleccion = (id) => {
    setSeleccionados(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };
  // "Todos" se refiere solo a los clientes visibles (según la búsqueda).
  const todosVisiblesSeleccionados =
    filtrados.length > 0 && filtrados.every(c => seleccionados.has(c.id));
  const toggleTodos = () => {
    setSeleccionados(prev => {
      const next = new Set(prev);
      const yaTodos = filtrados.every(c => next.has(c.id));
      filtrados.forEach(c => { if (yaTodos) next.delete(c.id); else next.add(c.id); });
      return next;
    });
  };
  const limpiarSeleccion = () => setSeleccionados(new Set());

  // Antes de borrar, revisa (dry-run) cuáles tienen notas activas para advertirlo.
  const abrirBulk = async () => {
    setBulkError('');
    setBulkInfo(null);
    setBulkLoading(true);
    setBulkOpen(true);
    try {
      const info = await api.post('/clientes/eliminar-multiples', {
        ids: [...seleccionados], confirmar: false,
      });
      setBulkInfo(info);
    } catch (err) {
      setBulkError(err.message);
    } finally {
      setBulkLoading(false);
    }
  };
  const cerrarBulk = () => { setBulkOpen(false); setBulkInfo(null); setBulkError(''); };
  const confirmarBulk = async () => {
    setBulkError('');
    setBulkDeleting(true);
    try {
      const res = await api.post('/clientes/eliminar-multiples', {
        ids: [...seleccionados], confirmar: true,
      });
      const eliminados = new Set(res.eliminados ?? []);
      setClientes(prev => prev.filter(c => !eliminados.has(c.id)));
      setSeleccionados(new Set());
      cerrarBulk();
    } catch (err) {
      setBulkError(err.message);
    } finally {
      setBulkDeleting(false);
    }
  };

  return (
    <div className="min-h-full bg-slate-100">
      {/* Cabecera + búsqueda (sticky) */}
      <div ref={stickyRef} className="sticky top-0 z-20">
        <div className="bg-white border-b-2 border-gray-200">
          <div className="max-w-movil md:max-w-7xl mx-auto px-6 md:px-8 pt-10 md:pt-14 pb-4 flex items-center justify-between">
            <div>
              <h1 className="text-xl font-bold text-gray-900">Clientes</h1>
              <p className="text-sm text-gray-500">{filtrados.length} cliente(s)</p>
            </div>
            <button
              onClick={abrirModal}
              aria-label="Nuevo cliente"
              className="w-11 h-11 rounded-full bg-blue hover:opacity-90 text-white flex items-center justify-center transition-colors flex-shrink-0"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5}
                  d="M12 4v16m8-8H4" />
              </svg>
            </button>
          </div>
        </div>

        <SucursalBar />

        {/* Búsqueda */}
        <div className="bg-slate-100 max-w-movil md:max-w-7xl mx-auto px-6 md:px-8 pt-4 pb-2">
          <div className="relative">
            <svg
              className="absolute left-3.5 top-1/2 -translate-y-1/2 w-5 h-5 text-gray-400"
              fill="none" stroke="currentColor" viewBox="0 0 24 24"
            >
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
            </svg>
            <input
              type="text"
              placeholder="Buscar por nombre o teléfono..."
              value={busqueda}
              onChange={e => setBusqueda(e.target.value)}
              className="w-full pl-11 pr-4 py-3.5 border border-gray-300 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-blue focus:border-transparent bg-white transition"
            />
          </div>
        </div>
      </div>

      {/* Contenido */}
      <div className="max-w-movil md:max-w-7xl mx-auto px-6 md:px-8 pb-4 pt-2 space-y-4">

      {loading && (
        <div className="flex justify-center py-12">
          <CargandoPagina />
        </div>
      )}

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3">{error}</div>
      )}

      {/* Demo: el chat de WhatsApp se finge, no se abre. */}
      {chatSimulado && (
        <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3 flex items-start gap-3" role="status">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-green-900">Chat de WhatsApp abierto con {chatSimulado}</p>
            <p className="text-sm text-green-800 mt-0.5">En la demostración no se abre WhatsApp.</p>
          </div>
          <button
            type="button"
            onClick={() => setChatSimulado('')}
            aria-label="Cerrar aviso"
            className="text-green-600 hover:text-green-800 flex-shrink-0"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
            </svg>
          </button>
        </div>
      )}

      {!loading && !error && filtrados.length === 0 && (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100">
          <p className="text-center text-gray-400 text-sm py-10">
            {busqueda ? 'No se encontraron clientes con ese criterio' : 'No hay clientes registrados'}
          </p>
        </div>
      )}

      {!loading && !error && filtrados.length > 0 && (
        <>
          {/* Barra de acciones de selección múltiple (admin, desktop) */}
          {esAdmin && seleccionados.size > 0 && (
            <div className="hidden md:flex items-center justify-between gap-3 bg-white rounded-xl shadow-sm border border-gray-100 px-4 py-3 mb-4">
              <span className="text-sm text-gray-700">
                <span className="font-semibold">{seleccionados.size}</span> seleccionado(s)
              </span>
              <div className="flex items-center gap-2">
                <button onClick={limpiarSeleccion} className="text-sm text-gray-500 hover:text-gray-700 px-3 py-2">
                  Limpiar
                </button>
                <button onClick={abrirBulk}
                  className="flex items-center gap-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium px-4 py-2 rounded-lg transition-colors">
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                      d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                  Eliminar seleccionados
                </button>
              </div>
            </div>
          )}

          {/* Tabla — desktop */}
          <div className="hidden md:block bg-white rounded-xl shadow-sm border border-gray-100 overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="bg-gray-50 border-b border-gray-100">
                    {esAdmin && (
                      <th className="w-10 px-4 py-3">
                        <input type="checkbox" checked={todosVisiblesSeleccionados} onChange={toggleTodos}
                          aria-label="Seleccionar todos"
                          className="w-4 h-4 rounded border-gray-300 text-blue focus:ring-blue cursor-pointer" />
                      </th>
                    )}
                    <th className="text-left px-4 py-3 text-sm font-medium text-gray-500 uppercase tracking-wide">Nombre</th>
                    <th className="text-left px-4 py-3 text-sm font-medium text-gray-500 uppercase tracking-wide">Teléfono</th>
                    <th className="text-left px-4 py-3 text-sm font-medium text-gray-500 uppercase tracking-wide">Notas</th>
                    <th className="px-4 py-3" />
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-50">
                  {filtrados.map(c => (
                    <tr key={c.id} className={`transition-colors ${seleccionados.has(c.id) ? 'bg-light-blue/40' : 'hover:bg-gray-50'}`}>
                      {esAdmin && (
                        <td className="px-4 py-3">
                          <input type="checkbox" checked={seleccionados.has(c.id)} onChange={() => toggleSeleccion(c.id)}
                            aria-label={`Seleccionar ${c.nombre}`}
                            className="w-4 h-4 rounded border-gray-300 text-blue focus:ring-blue cursor-pointer" />
                        </td>
                      )}
                      <td className="px-4 py-3 font-medium text-gray-800">
                        {`${c.nombre}${c.apellido ? ' ' + c.apellido : ''}`}
                      </td>
                      <td className="px-4 py-3 text-gray-600">{c.telefono ?? '—'}</td>
                      {/* Abre el historial de notas del cliente. */}
                      <td className="px-4 py-3">
                        {c.notas_count > 0 ? (
                          <button
                            type="button"
                            onClick={() => abrirNotasDesdeTabla(c)}
                            className="inline-flex items-center gap-1 font-medium text-blue hover:underline"
                          >
                            {c.notas_count} {c.notas_count === 1 ? 'nota' : 'notas'}
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                            </svg>
                          </button>
                        ) : (
                          <span className="text-gray-400">—</span>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1 justify-end">
                          {c.telefono && (
                            <button
                              onClick={() => abrirWhatsapp(c)}
                              className="p-1.5 text-gray-400 hover:text-green-600 hover:bg-green-50 rounded-lg transition-colors"
                              title="Enviar WhatsApp"
                            >
                              <IconoWhatsapp className="w-4 h-4" />
                            </button>
                          )}
                          <button
                            onClick={() => abrirEditar(c)}
                            className="p-1.5 text-gray-400 hover:text-blue hover:bg-light-blue rounded-lg transition-colors"
                            title="Editar"
                          >
                            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
                            </svg>
                          </button>
                          {esAdmin && (
                            <button
                              onClick={() => abrirEliminar(c)}
                              className="p-1.5 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                              title="Eliminar"
                            >
                              <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                                  d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                              </svg>
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Cards — mobile (agrupadas por letra) */}
          <div className="md:hidden space-y-16 pr-5">
            {grupos.map(g => (
              <div key={g.letra} className="space-y-3">
                <h2
                  id={`cli-letra-${g.letra}`}
                  className="px-1 text-sm font-bold text-gray-400"
                >
                  {g.letra}
                </h2>
                {g.items.map(c => (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setInfoCliente(c)}
                    className="w-full flex items-center gap-3 text-left bg-white rounded-xl shadow-sm border border-gray-100 px-4 py-3.5 hover:bg-gray-50 active:bg-gray-100 transition-colors"
                  >
                    <span className="flex-shrink-0 w-10 h-10 rounded-full bg-light-blue text-blue font-semibold text-sm flex items-center justify-center uppercase">
                      {`${c.nombre?.[0] ?? ''}${c.apellido?.[0] ?? ''}`}
                    </span>
                    <p className="font-medium text-gray-800 text-base">
                      {`${c.nombre}${c.apellido ? ' ' + c.apellido : ''}`}
                    </p>
                  </button>
                ))}
              </div>
            ))}
          </div>

          {/* Índice alfabético — mobile */}
          <div
            className="md:hidden fixed right-0.5 top-1/2 -translate-y-1/2 z-30 flex flex-col items-center select-none touch-none"
            onTouchStart={handleIndiceTouch}
            onTouchMove={handleIndiceTouch}
            onTouchEnd={handleIndiceTouchEnd}
            onTouchCancel={handleIndiceTouchEnd}
          >
            {ALFABETO.map(letra => {
              const activa = !!grupoPorLetra[letra];
              const bajoElDedo = letra === letraActiva;
              return (
                <button
                  key={letra}
                  type="button"
                  disabled={!activa}
                  data-letra={letra}
                  onClick={() => scrollToLetra(letra)}
                  aria-label={`Ir a ${letra}`}
                  className={`w-4 h-3.5 flex items-center justify-center text-[10px] leading-none font-semibold transition-transform ${
                    bajoElDedo
                      ? 'text-blue scale-150'
                      : activa ? 'text-blue/70 hover:text-blue active:text-blue' : 'text-gray-300'
                  }`}
                >
                  {letra}
                </button>
              );
            })}
          </div>

          {/* Burbuja con la letra actual durante el arrastre */}
          {letraActiva && (
            <div className="md:hidden fixed inset-0 z-40 pointer-events-none flex items-center justify-center">
              <div className="w-20 h-20 rounded-2xl bg-dark-blue/80 text-white text-4xl font-bold flex items-center justify-center shadow-xl">
                {letraActiva}
              </div>
            </div>
          )}
        </>
      )}

      </div>

      {/* ── Modal: Info cliente (mobile) ──────────────────── */}
      {infoCliente && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4 md:hidden">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-gray-100 flex-shrink-0">
              <h2 className="text-base font-semibold text-gray-900">Cliente</h2>
              <div className="flex items-center gap-2">
                <MenuOpcionesCliente
                  onEditar={() => { const c = infoCliente; cerrarInfo(); abrirEditar(c); }}
                  onEliminar={esAdmin ? () => { const c = infoCliente; cerrarInfo(); abrirEliminar(c); } : null}
                />
                <button onClick={cerrarInfo} aria-label="Cerrar" className="p-1.5 text-gray-400 hover:text-gray-600">
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              </div>
            </div>
            <div className="p-5 space-y-5 overflow-y-auto">
              <div>
                <p className="text-sm font-medium text-gray-400 uppercase tracking-wide mb-1">Nombre</p>
                <p className="text-lg font-medium text-gray-900">
                  {`${infoCliente.nombre}${infoCliente.apellido ? ' ' + infoCliente.apellido : ''}`}
                </p>
              </div>
              <div>
                <p className="text-sm font-medium text-gray-400 uppercase tracking-wide mb-1">Teléfono (WhatsApp)</p>
                {/* El teléfono abre el chat de WhatsApp con el cliente. */}
                {infoCliente.telefono ? (
                  <button
                    type="button"
                    onClick={() => { const c = infoCliente; cerrarInfo(); abrirWhatsapp(c); }}
                    className="inline-flex items-center gap-2 text-lg font-medium tracking-wide text-blue hover:underline"
                  >
                    {telefonoLegible(infoCliente.telefono)}
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  </button>
                ) : (
                  <p className="text-base text-gray-400 italic">Sin teléfono</p>
                )}
              </div>

              {/* Notas del cliente: el texto abre su modal; cada nota lleva a su detalle. */}
              <div>
                <p className="text-sm font-medium text-gray-400 uppercase tracking-wide mb-1">Notas</p>
                {notasCliente === undefined ? (
                  <p className="text-base text-gray-400">Cargando…</p>
                ) : notasCliente === null ? (
                  <p className="text-sm text-red-600">No se pudieron cargar las notas.</p>
                ) : notasCliente.length === 0 ? (
                  <p className="text-base text-gray-400 italic">Sin notas todavía</p>
                ) : (
                  <button
                    type="button"
                    onClick={() => setVerNotas(true)}
                    className="inline-flex items-center gap-1 text-lg font-medium text-blue hover:underline"
                  >
                    {notasCliente.length} {notasCliente.length === 1 ? 'nota' : 'notas'}
                    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" />
                    </svg>
                  </button>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Notas del cliente (sobre el de info) ───── */}
      {infoCliente && verNotas && Array.isArray(notasCliente) && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-[60] p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between gap-3 px-5 pt-5 pb-4 border-b border-gray-100 flex-shrink-0">
              <div className="min-w-0">
                <h2 className="text-base font-semibold text-gray-900">Notas</h2>
                {/* Si el nombre es largo se recorta; el número de notas siempre se ve. */}
                <p className="flex gap-1 text-sm text-gray-500">
                  <span className="truncate">{`${infoCliente.nombre}${infoCliente.apellido ? ' ' + infoCliente.apellido : ''}`}</span>
                  <span className="flex-shrink-0">({notasCliente.length} {notasCliente.length === 1 ? 'Nota' : 'Notas'})</span>
                </p>
              </div>
              <button onClick={() => (notasDesdeTabla ? cerrarInfo() : setVerNotas(false))} aria-label="Cerrar" className="text-gray-400 hover:text-gray-600">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <div className="p-5 space-y-2 overflow-y-auto">
              {notasCliente.map(n => {
                const est = ESTADO_NOTA[n.estado] ?? ESTADO_NOTA.EN_ESPERA;
                return (
                  <button
                    key={n.id}
                    type="button"
                    onClick={() => navigate(`/notas/${n.id}`)}
                    className="w-full text-left px-4 py-3 rounded-lg border border-gray-100 bg-gray-50 hover:bg-light-blue/40 transition-colors"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-bold text-dark-blue/70">#{n.folio?.split('-')[0] ?? n.id}</span>
                      <span className={`text-xs font-bold px-2.5 py-0.5 rounded-pill ${est.cls}`}>
                        {etiquetaEstadoNota(n.estado, n.tipo_servicio, est.label)}
                      </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 mt-1">
                      <span className="text-sm text-gray-600">{fmtFechaNota(n.created_at)}</span>
                      <span className="text-sm font-semibold text-gray-900">
                        ${Number(n.precio_total ?? 0).toFixed(2)}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Nuevo cliente ──────────────────────────── */}
      {modalOpen && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-gray-100 flex-shrink-0">
              <h2 className="text-base font-semibold text-gray-900">Nuevo cliente</h2>
              <button onClick={cerrarModal} className="text-gray-400 hover:text-gray-600">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Nombre <span className="text-red-500">*</span>
                </label>
                <input name="nombre" required value={form.nombre} onChange={handleChange}
                  placeholder="Nombre" className={INPUT_CLS} />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Apellido
                </label>
                <input name="apellido" value={form.apellido} onChange={handleChange}
                  placeholder="Apellido" className={INPUT_CLS} />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Teléfono <span className="text-red-500">*</span>
                </label>
                <input name="telefono" required value={form.telefono} onChange={handleChange}
                  type="tel" inputMode="numeric" pattern="[0-9]*"
                  placeholder="33 1234 5678" className={INPUT_CLS} />
              </div>
              {formError && (
                <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3">{formError}</div>
              )}
              <div className="flex gap-3 pt-1">
                <button type="button" onClick={cerrarModal}
                  className="flex-1 border border-gray-300 text-gray-700 font-medium py-3.5 rounded-lg text-base hover:bg-gray-50 transition-colors">
                  Cancelar
                </button>
                <button type="submit" disabled={guardando}
                  className="flex-1 bg-blue hover:opacity-90 disabled:opacity-60 text-white font-medium py-3.5 rounded-lg text-base transition-colors">
                  {guardando ? 'Guardando...' : 'Guardar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal: Editar cliente ─────────────────────────── */}
      {editCliente && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-gray-100 flex-shrink-0">
              <h2 className="text-base font-semibold text-gray-900">Editar cliente</h2>
              <button onClick={cerrarEditar} className="text-gray-400 hover:text-gray-600">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <form onSubmit={handleEditSubmit} className="p-5 space-y-4 overflow-y-auto">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Nombre <span className="text-red-500">*</span>
                </label>
                <input name="nombre" required value={editForm.nombre} onChange={handleEditChange}
                  placeholder="Nombre" className={INPUT_CLS} />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">Apellido</label>
                <input name="apellido" value={editForm.apellido} onChange={handleEditChange}
                  placeholder="Apellido" className={INPUT_CLS} />
              </div>
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Teléfono <span className="text-red-500">*</span>
                </label>
                <input name="telefono" required value={editForm.telefono} onChange={handleEditChange}
                  type="tel" inputMode="numeric" pattern="[0-9]*"
                  placeholder="33 1234 5678" className={INPUT_CLS} />
              </div>
              {editError && (
                <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3">{editError}</div>
              )}
              <div className="flex gap-3 pt-1">
                <button type="button" onClick={cerrarEditar}
                  className="flex-1 border border-gray-300 text-gray-700 font-medium py-3.5 rounded-lg text-base hover:bg-gray-50 transition-colors">
                  Cancelar
                </button>
                <button type="submit" disabled={editando}
                  className="flex-1 bg-blue hover:opacity-90 disabled:opacity-60 text-white font-medium py-3.5 rounded-lg text-base transition-colors">
                  {editando ? 'Guardando...' : 'Guardar cambios'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ── Modal: Confirmar eliminar ─────────────────────── */}
      {deleteCliente && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm max-h-[90vh] overflow-y-auto">
            <div className="p-6">
              <div className="flex items-center justify-center w-12 h-12 rounded-full bg-red-100 mx-auto mb-4">
                <svg className="w-6 h-6 text-red-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                    d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
              </div>
              <h3 className="text-base font-semibold text-gray-900 text-center mb-1">Eliminar cliente</h3>
              <p className="text-sm text-gray-500 text-center mb-4">
                ¿Eliminar a <span className="font-medium text-gray-700">{deleteCliente.nombre}</span>?
                Esta acción no se puede deshacer.
              </p>
              {deleteError && (
                <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3 mb-4">{deleteError}</div>
              )}
              <div className="flex gap-3">
                <button type="button" onClick={cerrarEliminar}
                  className="flex-1 border border-gray-300 text-gray-700 font-medium py-3.5 rounded-lg text-base hover:bg-gray-50 transition-colors">
                  Cancelar
                </button>
                <button type="button" onClick={handleDelete} disabled={eliminando}
                  className="flex-1 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-medium py-3.5 rounded-lg text-base transition-colors">
                  {eliminando ? 'Eliminando...' : 'Eliminar'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ── Modal: Eliminar varios (con advertencia de notas activas) ── */}
      {bulkOpen && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] overflow-y-auto">
            <div className="p-6">
              {bulkLoading ? (
                <p className="text-sm text-gray-500 text-center py-6">Verificando…</p>
              ) : bulkError ? (
                <>
                  <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3 mb-4">{bulkError}</div>
                  <button type="button" onClick={cerrarBulk}
                    className="w-full border border-gray-300 text-gray-700 font-medium py-3.5 rounded-lg text-base hover:bg-gray-50 transition-colors">
                    Cerrar
                  </button>
                </>
              ) : bulkInfo && (() => {
                const bloqueados = bulkInfo.bloqueados ?? [];
                const nEliminables = (bulkInfo.eliminables ?? []).length;
                const todosBloqueados = nEliminables === 0;
                return (
                  <>
                    <div className={`flex items-center justify-center w-12 h-12 rounded-full mx-auto mb-4 ${todosBloqueados ? 'bg-amber-100' : 'bg-red-100'}`}>
                      <svg className={`w-6 h-6 ${todosBloqueados ? 'text-amber-600' : 'text-red-600'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                          d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                      </svg>
                    </div>
                    <h3 className="text-base font-semibold text-gray-900 text-center mb-2">
                      {todosBloqueados ? 'No se puede eliminar' : 'Eliminar clientes'}
                    </h3>

                    {bloqueados.length > 0 && (
                      <div className="bg-amber-50 border border-amber-200 text-amber-800 text-sm rounded-lg p-3 mb-3">
                        <p className="font-medium mb-1">
                          {todosBloqueados
                            ? 'Ninguno se puede eliminar porque tiene notas activas:'
                            : 'Estos tienen notas activas y no se eliminarán:'}
                        </p>
                        <ul className="list-disc list-inside space-y-0.5">
                          {bloqueados.map(c => (
                            <li key={c.id}>{`${c.nombre}${c.apellido ? ' ' + c.apellido : ''}`}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {!todosBloqueados && (
                      <p className="text-sm text-gray-500 text-center mb-4">
                        {bloqueados.length > 0
                          ? `Se eliminarán los otros ${nEliminables} cliente(s). Esta acción no se puede deshacer.`
                          : `¿Eliminar ${nEliminables} cliente(s)? Esta acción no se puede deshacer.`}
                      </p>
                    )}

                    <div className="flex gap-3">
                      <button type="button" onClick={cerrarBulk}
                        className="flex-1 border border-gray-300 text-gray-700 font-medium py-3.5 rounded-lg text-base hover:bg-gray-50 transition-colors">
                        {todosBloqueados ? 'Cerrar' : 'Cancelar'}
                      </button>
                      {!todosBloqueados && (
                        <button type="button" onClick={confirmarBulk} disabled={bulkDeleting}
                          className="flex-1 bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-medium py-3.5 rounded-lg text-base transition-colors">
                          {bulkDeleting ? 'Eliminando…' : `Eliminar ${nEliminables}`}
                        </button>
                      )}
                    </div>
                  </>
                );
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
