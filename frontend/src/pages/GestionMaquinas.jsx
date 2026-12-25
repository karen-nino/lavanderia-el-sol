import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { esAdmin as esAdminFn, esAdminMain as esAdminMainFn } from '../lib/roles';
import { estadoVisual, contarPorEstado, filtrarPorEstado } from '../lib/estadoMaquina';
import SucursalBar from '../components/SucursalBar';
import ConfirmacionModal from '../components/ConfirmacionModal';
import Selector from '../components/Selector';
import { ES_DEMO } from '../lib/entorno';
import CargandoPagina from '../components/CargandoPagina';
import ScrollFade from '../components/ScrollFade';

/** En la demo no hay Sonoff: se esconden la pastilla, el ID y el Encender. */
const CON_SONOFF = !ES_DEMO;

/** Cada cuánto se vuelven a pedir las máquinas mientras la página está abierta. */
const REFRESCO_MS = 30 * 1000;

const ESTADO_CFG = {
  disponible:    { label: 'Disponible',    cls: 'bg-green-100 text-green-700', clsActive: 'bg-green-600 text-white', dot: 'bg-green-500' },
  // "Reservada": libre pero asignada a otra nota abierta (lo deriva el backend).
  reservada:     { label: 'Reservada',     cls: 'bg-amber-100 text-amber-700', clsActive: 'bg-amber-500 text-white', dot: 'bg-amber-500' },
  en_uso:        { label: 'En uso',        cls: 'bg-blue-100 text-blue-700',   clsActive: 'bg-blue-600 text-white',  dot: 'bg-blue-500'  },
  mantenimiento: { label: 'Mantenimiento', cls: 'bg-red-100 text-red-700',     clsActive: 'bg-red-600 text-white',   dot: 'bg-red-500'   },
};

/**
 * Pastilla del enlace Sonoff en la tarjeta: aquí se asignan los Device ID, así
 * que se ve de un vistazo cuáles faltan. 'sin_probar' = capturado pero sin
 * verificar. Las de falla salen de `sonoff_motivo` (ver `pastillaSonoff`).
 */
const SONOFF_CFG = {
  enlazada:       { label: 'Sonoff OK',      cls: 'bg-green-50 text-green-700 border-green-200', dot: 'bg-green-500' },
  sin_probar:     { label: 'Sin probar',     cls: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500' },
  sin_enlazar:    { label: 'Sin Sonoff',     cls: 'bg-gray-50 text-gray-500 border-gray-200',    dot: 'bg-gray-400'  },
  cerrado:        { label: 'Local cerrado',  cls: 'bg-gray-50 text-gray-600 border-gray-200',    dot: 'bg-gray-400'  },
  reposo:         { label: 'En reposo',      cls: 'bg-gray-50 text-gray-600 border-gray-200',    dot: 'bg-gray-400'  },
  fuera_de_linea: { label: 'Sin conexión',   cls: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500' },
  no_contesto:    { label: 'Señal débil',    cls: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500' },
  cuenta:         { label: 'Cuenta eWeLink', cls: 'bg-red-50 text-red-700 border-red-200',       dot: 'bg-red-500'   },
  limite:         { label: 'Sin llamadas',   cls: 'bg-red-50 text-red-700 border-red-200',       dot: 'bg-red-500'   },
  red:            { label: 'eWeLink caído',  cls: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500' },
  apagado:        { label: 'Control apagado', cls: 'bg-gray-50 text-gray-600 border-gray-200',   dot: 'bg-gray-400'  },
  fichas:         { label: 'Faltan fichas',  cls: 'bg-amber-50 text-amber-700 border-amber-200', dot: 'bg-amber-500' },
  error:          { label: 'Con error',      cls: 'bg-red-50 text-red-700 border-red-200',       dot: 'bg-red-500'   },
};

/** Motivos que no dependen del Sonoff ni de la luz del local: se ven aunque esté cerrado. */
const MOTIVO_A_PASTILLA = {
  sin_cuenta_conectada: 'cuenta',
  sesion_expirada: 'cuenta',
  ewelink_no_configurado: 'cuenta',
  ewelink_402: 'cuenta',
  ewelink_412: 'limite',
  error_red: 'red',
  driver_deshabilitado: 'apagado',
  fichas_incompletas: 'fichas',
};

/** ¿Libre y de un modelo con "Su Sonoff se desconecta cuando no se usa"? */
const enReposo = (m) => m.estado === 'disponible' && Boolean(m.sonoff_reposo);

/** Qué pastilla lleva la máquina según su enlace, el motivo de la falla y el horario. */
const pastillaSonoff = (m) => {
  if (!m.device_id) return 'sin_enlazar';
  if (m.sonoff_estado !== 'error') return m.sonoff_estado ?? 'sin_probar';
  const motivo = m.sonoff_motivo ?? '';
  if (MOTIVO_A_PASTILLA[motivo]) return MOTIVO_A_PASTILLA[motivo];
  if (motivo.startsWith('ewelink_401')) return 'cuenta';
  /* Con el local cerrado lo normal es que le corten la luz. */
  if (m.sucursal_cerrada) return 'cerrado';
  if (motivo === 'fuera_de_linea') return enReposo(m) ? 'reposo' : 'fuera_de_linea';
  if (motivo === 'ewelink_4002') return 'no_contesto';
  return 'error';
};

/**
 * Fichas que no entraron por el Sonoff en la vuelta que corre (0 si no hay o
 * son de otra vuelta). Solo con la máquina en uso.
 */
const fichasPorReintentar = (m) => {
  if (m.estado !== 'en_uso' || !(m.fichas_pendientes > 0) || !m.en_uso_desde || !m.fichas_pendientes_para) return 0;
  return new Date(m.fichas_pendientes_para).getTime() === new Date(m.en_uso_desde).getTime() ? m.fichas_pendientes : 0;
};

/** Texto bajo la pastilla: el motivo del último fallo o qué significa el estado. */
const sonoffExplicacion = (m) => {
  // Ocupada sin nota: alguien la prendió a mano (botón o eWeLink).
  if (m.encendida_manual_at && !m.en_uso_folio) {
    return 'Encendida a mano, sin nota. Queda ocupada hasta que la apagues.';
  }
  if (!m.device_id) return 'Esta máquina no tiene un Sonoff asignado: no enciende ni apaga sola.';
  if (pastillaSonoff(m) === 'cerrado') {
    return 'Fuera de horario: sin corriente es lo normal. Al abrir se vuelve a conectar sola.';
  }
  if (pastillaSonoff(m) === 'reposo') {
    return 'Sin usarse, su Sonoff se desconecta. Al darle Iniciar necesita estar conectado.';
  }
  if (m.sonoff_estado === 'error') {
    return m.sonoff_detalle || 'La última orden al Sonoff no llegó. Prueba el enlace para ver por qué.';
  }
  if (m.sonoff_estado === 'sin_probar') return 'Falta probar el enlace con este Sonoff.';
  return null;
};

const INPUT_CLS =
  'w-full px-4 py-3.5 border border-gray-300 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-blue focus:border-transparent transition';

const TIPOS = [
  { v: 'lavadora', label: 'Lavadora' },
  { v: 'secadora', label: 'Secadora' },
];

const TAMANOS = [
  { v: 'chica',   label: 'Chica'   },
  { v: 'mediana', label: 'Mediana' },
  { v: 'grande',  label: 'Grande'  },
  { v: 'jumbo',   label: 'Jumbo'   },
];
const TAMANO_LABEL = Object.fromEntries(TAMANOS.map(t => [t.v, t.label]));

const CAPACIDADES = [
  { v: '20kg', label: '20kg' },
  { v: '35kg', label: '35kg' },
];

const FORM_INIT = { nombre: '', tipo: 'lavadora', tamano: 'mediana', marca: '', capacidad: '20kg', modelo: '', mantenimiento: false, notas: '', device_id: '', device_canal: '' };

const tipoCompuesto = (tipo, tamano) =>
  tipo === 'lavadora' ? `lavadora_${tamano}` : tipo;

const capitalizar = (s) => {
  const t = (s ?? '').trim();
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t;
};

const descomponerTipo = (tipoDb) => {
  if (tipoDb === 'lavadora_mediana') return { tipo: 'lavadora', tamano: 'mediana' };
  if (tipoDb === 'lavadora_chica')   return { tipo: 'lavadora', tamano: 'chica'   };
  if (tipoDb === 'lavadora_grande')  return { tipo: 'lavadora', tamano: 'grande'  };
  if (tipoDb === 'lavadora_jumbo')   return { tipo: 'lavadora', tamano: 'jumbo'   };
  return { tipo: 'secadora', tamano: 'mediana' };
};

/** Ícono de lavadora; el color se hereda con currentColor. */
function WashingMachineIcon({ className = '' }) {
  return (
    <svg className={className} viewBox="0 0 66 64" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <path d="M51.704 5.33331H14.3706C12.8979 5.33331 11.704 6.52722 11.704 7.99998V56C11.704 57.4727 12.8979 58.6666 14.3706 58.6666H51.704C53.1767 58.6666 54.3707 57.4727 54.3707 56V7.99998C54.3707 6.52722 53.1767 5.33331 51.704 5.33331Z" stroke="currentColor" strokeWidth="5.33333"/>
      <path d="M11.704 20.6667H54.3707" stroke="currentColor" strokeWidth="5.33333" strokeLinecap="round" strokeLinejoin="round"/>
      <path d="M38.371 11.3336C39.4754 11.3338 40.371 12.2292 40.371 13.3336C40.3708 14.438 39.4753 15.3335 38.371 15.3336C37.2665 15.3336 36.3711 14.4381 36.371 13.3336C36.371 12.2291 37.2664 11.3336 38.371 11.3336Z" fill="currentColor" stroke="currentColor" strokeWidth="1.33333"/>
      <path d="M46.371 11.3336C47.4754 11.3338 48.371 12.2292 48.371 13.3336C48.3708 14.438 47.4753 15.3335 46.371 15.3336C45.2665 15.3336 44.3711 14.4381 44.371 13.3336C44.371 12.2291 45.2664 11.3336 46.371 11.3336Z" fill="currentColor" stroke="currentColor" strokeWidth="1.33333"/>
      <path d="M33.0373 49.3333C38.192 49.3333 42.3706 45.1546 42.3706 40C42.3706 34.8453 38.192 30.6667 33.0373 30.6667C27.8827 30.6667 23.704 34.8453 23.704 40C23.704 45.1546 27.8827 49.3333 33.0373 49.3333Z" stroke="currentColor" strokeWidth="5.33333"/>
    </svg>
  );
}

export default function GestionMaquinas() {
  const navigate = useNavigate();
  const location = useLocation();
  const { usuario } = useAuth();
  const esAdmin = esAdminFn(usuario?.rol);
  const esAdminMain = esAdminMainFn(usuario?.rol);
  const [maquinas, setMaquinas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [form, setForm] = useState(FORM_INIT);
  const [editandoId, setEditandoId] = useState(null);
  const [guardando, setGuardando] = useState(false);
  // El Admin Main puede poner en mantenimiento una prendida a mano si "Apagar" no responde.
  const [mantForzable, setMantForzable] = useState(false);
  const [formError, setFormError] = useState('');
  const [probando, setProbando] = useState(false);
  const [apagando, setApagando] = useState(false);
  const [probarMsg, setProbarMsg] = useState(null); // { tipo: 'ok'|'error'|'sim', texto }
  const [desconectando, setDesconectando] = useState(false);
  // Olvidar la cuenta de eWeLink, esperando confirmación.
  const [porConfirmar, setPorConfirmar] = useState(null);
  /* Eliminar desde el formulario de editar: { procesando, error }. */
  const [porEliminar, setPorEliminar] = useState(null);
  // Admin: máquina reservada por soltar ({ m, procesando, error }).
  const [porLiberar, setPorLiberar] = useState(null);
  /* Admin: fichas que no entraron por el Sonoff, por reintentar ({ m, procesando, error }). */
  const [porReintentar, setPorReintentar] = useState(null);
  const [filtro, setFiltro] = useState('todos');
  const [cuentaSonoff, setCuentaSonoff] = useState(null);
  const [conectando, setConectando] = useState(false);
  // Catálogos de marcas y modelos (se administran en Ajustes → Máquinas).
  const [marcas, setMarcas] = useState([]);
  const [modelos, setModelos] = useState([]);

  // Catálogos del negocio. Los modelos se traen todos y se filtran por marca.
  // Si fallan, los selectores quedan vacíos.
  useEffect(() => {
    api.get('/etiquetas/marcas-maquina').then(setMarcas).catch(() => setMarcas([]));
    api.get('/etiquetas/modelos-maquina').then(setModelos).catch(() => setModelos([]));
  }, []);

  // Estado de la cuenta de eWeLink (sin ella ningún Sonoff obedece). Solo para
  // admin; useCallback para poder ponerla en las dependencias de los efectos.
  const cargarCuentaSonoff = useCallback(() => {
    if (!esAdmin) return;
    api.get('/ewelink/estado').then(setCuentaSonoff).catch(() => setCuentaSonoff(null));
  }, [esAdmin]);

  useEffect(() => { cargarCuentaSonoff(); }, [cargarCuentaSonoff]);

  // El apagado de emergencia solo con el driver real (lo dice /ewelink/estado):
  // en simulación se creería que se cortó una máquina que sigue girando.
  const mostrarApagadoEmergencia = Boolean(cuentaSonoff) && !cuentaSonoff.simulado;

  // Autorizar ocurre en la pestaña de eWeLink: al volver se pregunta de nuevo.
  useEffect(() => {
    if (!esAdmin) return;
    const onFocus = () => cargarCuentaSonoff();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [esAdmin, cargarCuentaSonoff]);

  const abrirModal = () => {
    setForm(FORM_INIT);
    setEditandoId(null);
    setFormError('');
    setMantForzable(false);
    setProbarMsg(null);
    setModalOpen(true);
  };

  const editarMaquina = (m) => {
    const { tipo, tamano } = descomponerTipo(m.tipo);
    setForm({
      nombre: m.nombre ?? '',
      tipo,
      tamano: m.tamano ?? tamano,
      capacidad: m.capacidad ?? '20kg',
      marca:  m.marca  ?? '',
      modelo: m.modelo ?? '',
      mantenimiento: m.estado === 'mantenimiento',
      notas:  m.notas ?? '',
      device_id: m.device_id ?? '',
      device_canal: m.device_canal ?? '',
    });
    setEditandoId(m.id);
    setFormError('');
    setMantForzable(false);
    setProbarMsg(null);
    setModalOpen(true);
  };

  useEffect(() => {
    // Editar desde Información de uso: llega con { editarId } y abre su formulario.
    const editarId = location.state?.editarId;
    api.get('/maquinas')
      .then(lista => {
        setMaquinas(lista);
        const m = editarId != null && lista.find(x => x.id === editarId);
        if (m) { desdeUsoRef.current = true; editarMaquina(m); }
      })
      .catch(e => setError(e.message))
      .finally(() => setLoading(false));
    if (editarId != null) navigate(location.pathname, { replace: true, state: null });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Se actualiza sola (estado y Sonoff) cada 30 s y al volver a la pestaña; solo lee la base.
  useEffect(() => {
    const recargar = () => {
      if (document.visibilityState !== 'visible') return;
      api.get('/maquinas').then(setMaquinas).catch(() => {});
    };
    const intervalo = setInterval(recargar, REFRESCO_MS);
    document.addEventListener('visibilitychange', recargar);
    window.addEventListener('focus', recargar);
    return () => {
      clearInterval(intervalo);
      document.removeEventListener('visibilitychange', recargar);
      window.removeEventListener('focus', recargar);
    };
  }, []);

  /* Si el formulario se abrió desde Información de uso, al cerrarlo se vuelve ahí. */
  const desdeUsoRef = useRef(false);
  const cerrarModal = () => {
    setModalOpen(false);
    if (desdeUsoRef.current) {
      desdeUsoRef.current = false;
      navigate(-1);
    }
  };

  /** Borra la máquina que se está editando y cierra el formulario. */
  const eliminarMaquina = async () => {
    const id = editandoId;
    setPorEliminar({ procesando: true, error: '' });
    try {
      await api.delete(`/maquinas/${id}`);
      setMaquinas(prev => prev.filter(m => m.id !== id));
      setPorEliminar(null);
      setModalOpen(false);
      setEditandoId(null);
      /* Borrada, su Información de uso ya no existe: se queda en Gestión. */
      desdeUsoRef.current = false;
    } catch (err) {
      setPorEliminar({ procesando: false, error: err.message });
    }
  };

  // Si falla una acción de Sonoff, el backend manda la máquina con su error:
  // se recoge para que la tarjeta lo muestre sin recargar.
  const refrescarDesdeError = (err, id) => {
    if (err?.data?.maquina) setMaquinas(prev => prev.map(m => m.id === id ? { ...m, ...err.data.maquina } : m));
  };

  // Prueba el enlace guardado (no cambia la máquina). `id` explícito para probar
  // justo después de guardar.
  const handleProbar = async (id = editandoId) => {
    if (id == null) return;
    setProbando(true);
    setProbarMsg(null);
    try {
      const r = await api.post(`/maquinas/${id}/probar-sonoff`, {});
      if (r?.maquina) setMaquinas(prev => prev.map(m => m.id === id ? { ...m, ...r.maquina } : m));
      // En simulación un "ok" no prueba nada.
      setProbarMsg(r?.simulado
        ? { tipo: 'sim', texto: r.message }
        : { tipo: 'ok', texto: r?.message ?? 'Sonoff enlazado correctamente.' });
    } catch (err) {
      refrescarDesdeError(err, id);
      setProbarMsg({ tipo: 'error', texto: err.message });
    } finally {
      setProbando(false);
    }
  };

  // Conectar la cuenta: se abre en otra pestaña la URL firmada del servidor (una
  // redirección perdería el token del header).
  const handleConectarSonoff = async () => {
    setConectando(true);
    try {
      const r = await api.post('/ewelink/conectar', {});
      window.open(r.url, '_blank', 'noopener');
    } catch (err) {
      setError(err.message);
    } finally {
      setConectando(false);
    }
  };

  // La advertencia la pone el modal.
  /** Manda otra vez las fichas de `porReintentar` que no entraron (sin cobrar). */
  const reintentarFichas = async () => {
    const { m } = porReintentar;
    setPorReintentar(p => ({ ...p, procesando: true, error: '' }));
    try {
      const r = await api.post(`/maquinas/${m.id}/reintentar-fichas`, {});
      if (r?.maquina) setMaquinas(prev => prev.map(x => x.id === m.id ? { ...x, ...r.maquina } : x));
      setPorReintentar(null);
      alert(r?.message ?? 'Entraron las fichas.');
    } catch (err) {
      if (err?.data?.maquina) setMaquinas(prev => prev.map(x => x.id === m.id ? { ...x, ...err.data.maquina } : x));
      setPorReintentar(p => p && { ...p, procesando: false, error: err.message });
    }
  };

  /** Suelta la máquina de `porLiberar` de su nota; con `finalizar`, cierra también la nota. */
  const liberarReservada = async (finalizar) => {
    const { m } = porLiberar;
    setPorLiberar(p => ({ ...p, procesando: true, error: '' }));
    try {
      await api.patch(`/maquinas/${m.id}/liberar`, { nota_id: m.reservada_nota_id, finalizar });
      setMaquinas(await api.get('/maquinas'));
      setPorLiberar(null);
    } catch (err) {
      setPorLiberar(p => p && { ...p, procesando: false, error: err.message });
    }
  };

  const handleDesconectarSonoff = async () => {
    setDesconectando(true);
    try {
      await api.post('/ewelink/desconectar', {});
      cargarCuentaSonoff();
    } catch (err) {
      setError(err.message);
    } finally {
      setDesconectando(false);
    }
  };

  // Apagado de emergencia, sin confirmación: apagar de más no rompe nada.
  const handleApagarYa = async () => {
    if (editandoId == null) return;
    setApagando(true);
    setProbarMsg(null);
    try {
      const r = await api.post(`/maquinas/${editandoId}/apagar-sonoff`, {});
      if (r?.maquina) setMaquinas(prev => prev.map(m => m.id === editandoId ? { ...m, ...r.maquina } : m));
      setProbarMsg(r?.simulado
        ? { tipo: 'sim', texto: r.message }
        : { tipo: 'ok', texto: r?.message ?? 'Orden de apagado enviada.' });
    } catch (err) {
      refrescarDesdeError(err, editandoId);
      setProbarMsg({ tipo: 'error', texto: err.message });
    } finally {
      setApagando(false);
    }
  };

  // Marcas activas, más la de la máquina que se edita aunque ya no esté.
  const marcasVisibles = marcas.filter(m => m.activo);
  const marcaFueraDeLista = Boolean(form.marca) && !marcasVisibles.some(m => m.nombre === form.marca);

  // Modelos de la marca, del mismo tipo y tamaño; desactivados no, salvo el de
  // esta máquina. Se cruzan por nombre.
  const modelosVisibles = form.marca
    ? modelos.filter(mo => (
        mo.marca === form.marca && mo.activo
        && mo.tipo === form.tipo && mo.tamano === form.tamano
      ))
    : [];
  const modeloFueraDeLista = Boolean(form.modelo) && !modelosVisibles.some(mo => mo.nombre === form.modelo);
  // Apagado si no hay nada que elegir, salvo que la máquina ya traiga modelo.
  const modeloBloqueado = modelosVisibles.length === 0 && !form.modelo;
  // Modelo de fichas sin Sonoff (con o sin tiempos): no lleva Sonoff.
  const modeloDeFichas = Boolean(form.modelo) && modelos.some(mo => (
    mo.marca === form.marca && mo.nombre === form.modelo && (mo.solo_fichas || mo.fichas_con_tiempo)
  ));

  // A mantenimiento solo apagada para la app (el backend lo vuelve a revisar).
  const maqEditando = editandoId != null ? maquinas.find(m => m.id === editandoId) : null;
  const motivoMant = !maqEditando || maqEditando.estado === 'mantenimiento' ? null
    : maqEditando.encendida_manual_at ? 'manual'
    : maqEditando.estado === 'en_uso' ? 'nota'
    : maqEditando.reservada ? 'reservada'
    : null;
  /* El Admin Main sí puede intentarlo con una prendida a mano (y forzarlo). */
  const mantBloqueado = motivoMant === 'nota' || motivoMant === 'reservada'
    || (motivoMant === 'manual' && !esAdminMain);

  const handleChange = e => setForm(f => ({ ...f, [e.target.name]: e.target.value }));

  // Cambiar marca, tipo o tamaño limpia el modelo.
  const handleCambioConModelo = e =>
    setForm(f => ({ ...f, [e.target.name]: e.target.value, modelo: '' }));

  const handleSubmit = async (e, { forzar = false } = {}) => {
    e?.preventDefault();
    setFormError('');
    setMantForzable(false);
    setGuardando(true);
    try {
      const { tipo, tamano, mantenimiento, ...rest } = form;
      const payload = {
        ...rest,
        nombre: capitalizar(rest.nombre),
        tipo: tipoCompuesto(tipo, tamano),
        // Tamaño como columna: en lavadoras espeja el tipo; en secadoras es su único lugar.
        tamano,
      };
      const deviceIdNuevo = (rest.device_id ?? '').trim();
      let idResultante = editandoId;
      let hayDeviceIdNuevo = false;

      if (editandoId != null) {
        // El estado solo se toca si cambia el mantenimiento (no se interrumpe una en uso).
        const original = maquinas.find(m => m.id === editandoId);
        if (mantenimiento) {
          payload.estado = 'mantenimiento';
          if (forzar) payload.forzar = true;
        } else if (original?.estado === 'mantenimiento') {
          payload.estado = 'disponible';
        }
        hayDeviceIdNuevo = deviceIdNuevo !== '' && deviceIdNuevo !== (original?.device_id ?? '');
        const actualizada = await api.put(`/maquinas/${editandoId}`, payload);
        setMaquinas(prev => prev.map(m => m.id === editandoId ? actualizada : m));
      } else {
        const nueva = await api.post('/maquinas', payload);
        setMaquinas(prev => [...prev, nueva]);
        idResultante = nueva.id;
        hayDeviceIdNuevo = deviceIdNuevo !== '';
      }

      // Con un Sonoff recién asignado se prueba solo y el modal muestra el resultado.
      if (hayDeviceIdNuevo) {
        setEditandoId(idResultante);
        await handleProbar(idResultante);
      } else {
        cerrarModal();
      }
    } catch (err) {
      setFormError(err.message);
      setMantForzable(Boolean(err.data?.puede_forzar));
    } finally {
      setGuardando(false);
    }
  };

  // Advertencia de olvidar la cuenta de eWeLink.
  const avisoDesconectar = {
    tono: 'peligro',
    titulo: 'Olvidar la cuenta de eWeLink',
    mensaje: 'Las máquinas dejan de encender y apagar solas hasta que se conecte otra vez.',
    puntos: [
      'Mientras tanto hay que prenderlas y apagarlas a mano: la app no va a mover los relés.',
      'Las notas se cobran igual; lo que se pierde es el control de los Sonoff.',
      'Para volver, hay que autorizar la cuenta otra vez desde este mismo botón.',
    ],
    textoConfirmar: desconectando ? 'Olvidando…' : 'Olvidar cuenta',
    procesando: desconectando,
  };

  const conteos = {
    todos: maquinas.length,
    ...contarPorEstado(maquinas, Object.keys(ESTADO_CFG)),
  };

  const filtradas = filtrarPorEstado(maquinas, filtro);

  if (loading) {
    return <CargandoPagina />;
  }

  return (
    <div className="min-h-full bg-app">
      {/* Cabecera (barra superior) */}
      <div className="bg-white border-b-2 border-gray-200">
        <div className="max-w-movil md:max-w-7xl mx-auto px-6 md:px-8 pt-10 md:pt-14 pb-4 flex items-center justify-between">
        <div>
          <h1 className="text-xl font-bold text-primary">Gestión de máquinas</h1>
          <p className="text-sm text-secondary">{maquinas.length} {maquinas.length === 1 ? 'máquina' : 'máquinas'}</p>
        </div>
        {esAdmin && (
          <button
            onClick={abrirModal}
            aria-label="Agregar máquina"
            className="w-11 h-11 rounded-full bg-blue hover:opacity-90 text-white flex items-center justify-center transition-colors flex-shrink-0"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5}
                d="M12 4v16m8-8H4" />
            </svg>
          </button>
        )}
        </div>
      </div>

      <SucursalBar />

      {/* Contenido */}
      <div className="max-w-movil md:max-w-7xl mx-auto px-6 md:px-8 py-4 space-y-4">

      {/* Cuenta de eWeLink: sin ella ningún Sonoff responde. Solo Admin Main; oculta en simulación. */}
      {esAdminMain && CON_SONOFF && cuentaSonoff && !cuentaSonoff.simulado && (
        cuentaSonoff.conectada ? (
          <div className="flex items-center justify-between gap-3 bg-white border border-gray-200 rounded-lg px-4 py-2.5">
            <p className="text-sm text-secondary">
              <span className="text-green-600 font-medium">✓ Cuenta de eWeLink conectada</span>
              {cuentaSonoff.cuenta && <span className="text-gray-400"> · {cuentaSonoff.cuenta}</span>}
            </p>
            <button
              type="button" onClick={() => setPorConfirmar({ tipo: 'desconectar' })}
              disabled={desconectando}
              className="text-sm font-medium text-gray-500 hover:text-red-600 disabled:opacity-60 transition-colors flex-shrink-0"
            >
              {desconectando ? 'Desconectando…' : 'Desconectar'}
            </button>
          </div>
        ) : (
          <div className="bg-amber-50 border border-amber-200 rounded-lg px-4 py-3">
            <p className="text-sm font-semibold text-amber-900">Falta conectar la cuenta de eWeLink</p>
            <p className="mt-0.5 text-sm text-amber-800">
              {cuentaSonoff.configurado
                ? 'Mientras no se conecte, las máquinas con Sonoff no van a encender ni apagar.'
                : 'Faltan las credenciales de eWeLink en el servidor (EWELINK_APP_ID y EWELINK_APP_SECRET).'}
            </p>
            {cuentaSonoff.configurado && (
              <>
                <button
                  type="button" onClick={handleConectarSonoff} disabled={conectando}
                  className="mt-2.5 text-sm font-medium text-amber-800 border border-amber-300 bg-white rounded-lg px-4 py-2 hover:bg-amber-100 disabled:opacity-60 transition-colors"
                >
                  {conectando ? 'Abriendo…' : 'Conectar cuenta de eWeLink'}
                </button>
                <p className="mt-1.5 text-sm text-amber-700">
                  Se abre la página de eWeLink en otra pestaña. Inicia sesión con la cuenta
                  donde están dados de alta los Sonoff y acepta el permiso.
                </p>
              </>
            )}
          </div>
        )
      )}

      {/* Filtros por estado */}
      {maquinas.length > 0 && (
        <ScrollFade className="flex gap-2 overflow-x-auto pb-2 scrollbar-none">
          <button
            onClick={() => setFiltro('todos')}
            className={`flex-shrink-0 px-4 py-2.5 rounded-lg text-sm font-medium transition-colors ${
              filtro === 'todos'
                ? 'bg-blue text-white'
                : 'bg-white text-gray-600 border border-gray-200 hover:border-blue-300'
            }`}
          >
            Todos: {conteos.todos}
          </button>
          {Object.entries(ESTADO_CFG).map(([estado, cfg]) => {
            const isActive = filtro === estado;
            return (
              <button
                key={estado}
                onClick={() => setFiltro(estado)}
                className={`flex-shrink-0 flex items-center gap-2 px-4 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                  isActive ? cfg.clsActive : cfg.cls
                }`}
              >
                <span className={`w-2 h-2 rounded-full ${isActive ? 'bg-white' : cfg.dot}`} />
                {cfg.label}: {conteos[estado]}
              </button>
            );
          })}
        </ScrollFade>
      )}

      {error && (
        <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3">{error}</div>
      )}

      {maquinas.length === 0 && !error && (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-12 text-center">
          <p className="text-gray-400 text-sm">No hay máquinas registradas</p>
        </div>
      )}

      {maquinas.length > 0 && filtradas.length === 0 && (
        <div className="bg-white rounded-xl shadow-sm border border-gray-100 p-12 text-center">
          <p className="text-gray-400 text-sm">No hay máquinas con este filtro</p>
        </div>
      )}

      {filtradas.length > 0 && (
        <div className="space-y-16 pt-6">
          {[
            { titulo: 'Lavadoras', items: filtradas.filter(m => m.tipo !== 'secadora') },
            { titulo: 'Secadoras', items: filtradas.filter(m => m.tipo === 'secadora') },
          ].map(grupo => grupo.items.length > 0 && (
            <section key={grupo.titulo} className="space-y-3">
              <h2 className="text-base font-bold text-primary">
                {grupo.titulo} <span className="text-gray-400 font-medium">({grupo.items.length})</span>
              </h2>
              {/* Las que quepan (3 en la columna de celular); abajo de 352 px, fijo 2. */}
              <div className="grid grid-cols-2 min-[352px]:grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-4">
                {grupo.items.map(m => {
            const cfg = ESTADO_CFG[estadoVisual(m)] ?? ESTADO_CFG.disponible;
            const { tipo, tamano } = descomponerTipo(m.tipo);
            const tipoLabel = tipo === 'lavadora' ? 'Lavadora' : 'Secadora';
            // El tamaño también en secadoras: decide su precio, su tiempo y sus modelos.
            const tamanoVal = m.tamano ?? tamano;
            const tamanoLabel = tamanoVal
              ? (TAMANO_LABEL[tamanoVal] ?? 'Mediana')
              : null;
            // La pastilla siempre (aquí se enlazan), salvo en modelos de fichas.
            const sonoffCfg = m.solo_fichas ? null
              : SONOFF_CFG[pastillaSonoff(m)] ?? SONOFF_CFG.error;

            // La tarjeta abre la información de uso (solo admin, también con teclado).
            const verUso = () => navigate(`/gestion-maquinas/${m.id}/uso`);
            return (
              <div
                key={m.id}
                role={esAdmin ? 'button' : undefined}
                tabIndex={esAdmin ? 0 : undefined}
                onClick={esAdmin ? verUso : undefined}
                onKeyDown={esAdmin ? (e) => {
                  /* Solo la tarjeta: Enter en el folio o en Liberar es de ese botón. */
                  if (e.target !== e.currentTarget) return;
                  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); verUso(); }
                } : undefined}
                className={`relative bg-white rounded-2xl shadow-sm border border-gray-100 p-5 flex flex-col ${
                  esAdmin ? 'cursor-pointer hover:shadow-md transition-shadow' : ''
                }`}
              >
                {/* Ícono */}
                <div className="flex justify-center pt-8 pb-5">
                  <WashingMachineIcon className="w-24 h-24 text-gray-300" />
                </div>

                {/* Info */}
                <p className="font-bold text-primary text-lg leading-tight">{m.nombre}</p>
                <p className="text-sm text-secondary mt-1">{tipoLabel}</p>
                {tamanoLabel && <p className="text-sm text-secondary">{tamanoLabel}</p>}
                {m.capacidad && <p className="text-sm text-secondary">{m.capacidad}</p>}
                {(m.marca || m.modelo) && (
                  <p className="text-sm text-secondary">{[m.marca, m.modelo].filter(Boolean).join(' \u00b7 ')}</p>
                )}

                {/* Estado (informativo) */}
                <div className="self-start mt-4">
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-semibold px-3.5 py-1.5 rounded-full ${cfg.clsActive}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full bg-white ${m.estado === 'en_uso' ? 'animate-pulse' : ''}`} />
                    {cfg.label}
                  </span>
                  {m.reservada && m.reservada_folio && (
                    <p className="text-sm text-amber-600 mt-1">
                      Apartada por{' '}
                      {m.reservada_nota_id ? (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); navigate(`/notas/${m.reservada_nota_id}`); }}
                          className="font-semibold underline underline-offset-2 hover:text-amber-700"
                        >
                          {m.reservada_folio}
                        </button>
                      ) : m.reservada_folio}
                      {/* Admin: soltarla si su nota nunca la arrancó (p. ej., el cliente no regresó). */}
                      {esAdmin && m.reservada_nota_id && m.reservada_liberable && (
                        <>
                          {' · '}
                          <button
                            type="button"
                            onClick={(e) => { e.stopPropagation(); setPorLiberar({ m, procesando: false, error: '' }); }}
                            className="font-semibold text-blue underline underline-offset-2 hover:text-blue-700"
                          >
                            Liberar
                          </button>
                        </>
                      )}
                    </p>
                  )}
                  {esAdmin && CON_SONOFF && sonoffCfg && (
                    <div className="mt-2">
                      <span
                        title={m.device_id ? `Sonoff ${m.device_id}` : 'Sin Sonoff asignado'}
                        className={`inline-flex items-center gap-1.5 text-[11px] font-medium px-2.5 py-1 rounded-full border ${sonoffCfg.cls}`}
                      >
                        <span className={`w-1.5 h-1.5 rounded-full ${sonoffCfg.dot}`} />
                        {sonoffCfg.label}
                      </span>
                      {/* El porqué, en texto: la pastilla sola no distingue la causa. */}
                      {sonoffExplicacion(m) && (
                        <p className="mt-1 text-[11px] leading-snug text-secondary">{sonoffExplicacion(m)}</p>
                      )}
                      {/* eWeLink no contestó al meter las fichas: el admin las manda otra vez. */}
                      {fichasPorReintentar(m) > 0 && (
                        <button
                          type="button"
                          onClick={(e) => { e.stopPropagation(); setPorReintentar({ m, procesando: false, error: '' }); }}
                          className="mt-2 inline-flex items-center gap-1.5 text-sm font-semibold text-blue hover:text-blue-700 hover:underline underline-offset-2"
                        >
                          Reintentar {fichasPorReintentar(m) === 1 ? '1 ficha' : `${fichasPorReintentar(m)} fichas`}
                        </button>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      </div>

      {/* Advertencia de olvidar la cuenta de eWeLink */}
      {porConfirmar && (
        <ConfirmacionModal
          {...avisoDesconectar}
          onClose={() => setPorConfirmar(null)}
          onConfirm={async () => {
            await handleDesconectarSonoff();
            setPorConfirmar(null);
          }}
        />
      )}

      {/* Reintentar las fichas que no entraron por el Sonoff. */}
      {porReintentar && (
        <ConfirmacionModal
          tono="aviso"
          titulo={`Reintentar fichas en ${porReintentar.m.nombre}`}
          mensaje={`Se le mandan por el Sonoff ${fichasPorReintentar(porReintentar.m) === 1 ? 'la ficha que no entró' : `las ${fichasPorReintentar(porReintentar.m)} fichas que no entraron`}. No se cobra nada de nuevo.`}
          puntos={[
            porReintentar.m.fichas_pendientes_arranque
              && 'La máquina no había arrancado: arranca con la primera ficha y su cronómetro empieza desde ahí.',
            'Asegúrate de que la ropa ya esté adentro y la puerta cerrada.',
          ]}
          textoConfirmar={porReintentar.procesando ? 'Mandando…' : 'Mandar fichas'}
          procesando={porReintentar.procesando}
          error={porReintentar.error}
          onClose={() => setPorReintentar(null)}
          onConfirm={reintentarFichas}
        />
      )}

      {/* Liberar una máquina reservada; un Autoservicio cobrado puede además finalizarse. */}
      {porLiberar && (
        <ConfirmacionModal
          tono="aviso"
          titulo={`¿Liberar la ${porLiberar.m.nombre}?`}
          mensaje={`Está apartada para la nota ${porLiberar.m.reservada_folio} y nunca se encendió. Queda disponible y no cuenta como usada.`}
          puntos={[
            'Lo cobrado no cambia: si hay que devolver dinero, va como salida de caja.',
            porLiberar.m.reservada_finalizable
              ? 'Si el cliente ya no va a usarla, finaliza la nota; si va a regresar, déjala abierta para asignarle otra máquina en Salidas.'
              : 'La nota sigue abierta: en Salidas se le puede asignar otra máquina.',
          ]}
          cerrarArriba
          textoConfirmar={porLiberar.m.reservada_finalizable ? 'Liberar y finalizar la nota' : 'Liberar'}
          secundaria={porLiberar.m.reservada_finalizable
            ? { texto: 'Liberar y dejar la nota abierta', onClick: () => liberarReservada(false) }
            : null}
          procesando={porLiberar.procesando}
          error={porLiberar.error}
          onClose={() => setPorLiberar(null)}
          onConfirm={() => liberarReservada(Boolean(porLiberar.m.reservada_finalizable))}
        />
      )}

      {/* Modal agregar máquina */}
      {modalOpen && (
        <div className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-md max-h-[90vh] flex flex-col">
            <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-gray-100 flex-shrink-0">
              <h2 className="text-base font-semibold text-primary">
                {editandoId != null ? 'Editar máquina' : 'Agregar máquina'}
              </h2>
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
                <input
                  name="nombre" required value={form.nombre} onChange={handleChange}
                  placeholder="Ej. Lavadora 1"
                  className={INPUT_CLS}
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Tipo <span className="text-red-500">*</span>
                </label>
                <Selector
                  claseCampo={INPUT_CLS}
                  valor={form.tipo}
                  onChange={v => handleCambioConModelo({ target: { name: 'tipo', value: v } })}
                  titulo="Tipo"
                  opciones={TIPOS.map(t => ({ valor: t.v, etiqueta: t.label }))}
                />
              </div>

              {/* La secadora también lleva tamaño (precio y tiempo propios). */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Tamaño <span className="text-red-500">*</span>
                </label>
                <Selector
                  claseCampo={INPUT_CLS}
                  valor={form.tamano}
                  onChange={v => handleCambioConModelo({ target: { name: 'tamano', value: v } })}
                  titulo="Tamaño"
                  opciones={TAMANOS.map(t => ({ valor: t.v, etiqueta: t.label }))}
                />
              </div>

              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Capacidad <span className="text-red-500">*</span>
                </label>
                <Selector
                  claseCampo={INPUT_CLS}
                  valor={form.capacidad}
                  onChange={v => handleChange({ target: { name: 'capacidad', value: v } })}
                  titulo="Capacidad"
                  opciones={CAPACIDADES.map(c => ({ valor: c.v, etiqueta: c.label }))}
                />
              </div>

              {/* Marca y modelo, de los catálogos de Ajustes → Máquinas. La marca es
                  obligatoria: sin ella no hay modelo ni tiempo de ciclo. */}
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Marca <span className="text-red-500">*</span>
                </label>
                {/* La marca de esta máquina se ofrece aunque ya no esté en el catálogo. */}
                <Selector
                  claseCampo={INPUT_CLS}
                  requerido
                  valor={form.marca}
                  onChange={v => handleCambioConModelo({ target: { name: 'marca', value: v } })}
                  marcador="Elige una marca"
                  titulo="Marca"
                  opciones={[
                    ...(marcaFueraDeLista ? [{ valor: form.marca, etiqueta: form.marca }] : []),
                    ...marcasVisibles.map(m => ({ valor: m.nombre, etiqueta: m.nombre })),
                  ]}
                />
              </div>

              <div>
                {/* Obligatorio (el tiempo se configura por modelo), salvo si la marca aún
                    no tiene modelos de este tipo: un select apagado no se valida. */}
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Modelo <span className="text-red-500">*</span>
                </label>
                <Selector
                  claseCampo={INPUT_CLS}
                  requerido
                  deshabilitado={modeloBloqueado}
                  valor={form.modelo}
                  onChange={v => handleChange({ target: { name: 'modelo', value: v } })}
                  marcador="Elige un modelo"
                  titulo="Modelo"
                  opciones={[
                    ...(modeloFueraDeLista ? [{ valor: form.modelo, etiqueta: form.modelo }] : []),
                    ...modelosVisibles.map(mo => ({ valor: mo.nombre, etiqueta: mo.nombre })),
                  ]}
                />
                <p className="text-sm text-gray-400 mt-1">
                  {!form.marca
                    ? 'Elige primero la marca.'
                    : modelosVisibles.length === 0
                      ? `${form.marca} no tiene modelos de este tipo y tamaño. Se agregan en Ajustes → Máquinas.`
                      : 'Los modelos se agregan en Ajustes → Máquinas.'}
                </p>
              </div>

              {/* Sonoff (eWeLink). Vacío = sin control remoto. */}
              {/* En un modelo de fichas solo se muestra si quedó uno enlazado, para quitarlo. */}
              {CON_SONOFF && (!modeloDeFichas || form.device_id.trim() !== '') && (<>
              <div>
                {modeloDeFichas && (
                  <p className="mb-1.5 text-sm font-medium text-amber-700">
                    Este modelo trabaja con fichas: la app no usará este Sonoff. Borra el ID para desenlazarlo.
                  </p>
                )}
                <label className="block text-sm font-medium text-gray-700 mb-1.5">
                  Sonoff — ID del dispositivo
                  <span className="ml-1 font-normal text-gray-400">(opcional)</span>
                </label>
                <input
                  name="device_id" value={form.device_id}
                  onChange={(e) => { setProbarMsg(null); handleChange(e); }}
                  placeholder="Device ID de eWeLink (ej. 10001abcd2)"
                  className={INPUT_CLS}
                />
                <p className="mt-1 text-sm text-gray-400">
                  Se ve en la app eWeLink, en la información del dispositivo.
                </p>

                {editandoId != null && form.device_id.trim() !== '' && (
                  <div className="mt-2">
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button" onClick={() => handleProbar()} disabled={probando}
                        className="text-sm font-medium text-blue border border-blue/40 rounded-lg px-4 py-2 hover:bg-blue/5 disabled:opacity-60 transition-colors"
                      >
                        {probando ? 'Probando…' : 'Probar enlace'}
                      </button>
                      {/* Apagar siempre está disponible, también en uso. */}
                      {mostrarApagadoEmergencia && (
                        <button
                          type="button" onClick={handleApagarYa} disabled={apagando}
                          className="text-sm font-semibold text-white bg-red-600 rounded-lg px-4 py-2 hover:bg-red-700 disabled:opacity-60 transition-colors"
                        >
                          {apagando ? 'Apagando…' : 'Apagar ahora'}
                        </button>
                      )}
                    </div>
                    <p className="mt-1.5 text-sm text-gray-400">
                      "Probar enlace" solo consulta el dispositivo; no mueve la máquina.
                      {mostrarApagadoEmergencia && ' "Apagar ahora" corta el Sonoff de inmediato.'}
                    </p>
                    {probarMsg && (
                      <p className={`mt-1.5 text-sm font-medium ${
                        probarMsg.tipo === 'ok'  ? 'text-green-600'
                        : probarMsg.tipo === 'sim' ? 'text-amber-700'
                        : 'text-red-600'
                      }`}>
                        {probarMsg.tipo === 'ok' ? '✓ ' : probarMsg.tipo === 'sim' ? '⚠ ' : '✗ '}{probarMsg.texto}
                      </p>
                    )}
                  </div>
                )}
              </div>

              {form.device_id.trim() !== '' && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">
                    Sonoff — canal
                    <span className="ml-1 font-normal text-gray-400">(solo multi-relé)</span>
                  </label>
                  <input
                    name="device_canal" type="number" inputMode="decimal" min="0" value={form.device_canal} onChange={handleChange}
                    placeholder="0"
                    className={INPUT_CLS}
                  />
                </div>
              )}
              </>)}

              {editandoId != null && (
                <div>
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-gray-700">Mantenimiento</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={form.mantenimiento}
                    disabled={mantBloqueado}
                    onClick={() => setForm(f => ({ ...f, mantenimiento: !f.mantenimiento }))}
                    className={`relative inline-flex h-[39px] w-[67px] items-center rounded-full transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                      form.mantenimiento ? 'bg-red-500' : 'bg-gray-300'
                    }`}
                  >
                    <span
                      className={`inline-block h-[34px] w-[34px] transform rounded-full bg-white shadow transition-transform ${
                        form.mantenimiento ? 'translate-x-[30px]' : 'translate-x-[3px]'
                      }`}
                    />
                  </button>
                </div>
                {/* Solo apagada: por qué no se puede todavía. */}
                {motivoMant && (
                  <p className="text-sm text-secondary mt-1.5">
                    {{
                      nota: 'Está en uso: finaliza su carga para ponerla en mantenimiento.',
                      reservada: `Está reservada para la Nota ${maqEditando.reservada_folio ?? ''}: cámbiala por otra máquina en Salidas para ponerla en mantenimiento.`,
                      manual: 'Está prendida a mano: apágala primero con "Apagar".',
                    }[motivoMant]}
                  </p>
                )}
                </div>
              )}

              {editandoId != null && (
                <div>
                  <label className="block text-sm font-medium text-gray-700 mb-1.5">Notas</label>
                  <textarea
                    name="notas" value={form.notas} onChange={handleChange} rows={4}
                    placeholder="Observaciones adicionales..."
                    className={`${INPUT_CLS} resize-none`}
                  />
                </div>
              )}

              {formError && (
                <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3">
                  {formError}
                  {/* Solo si sigue pidiendo mantenimiento. */}
                  {mantForzable && form.mantenimiento && (
                    <div className="mt-2 space-y-2">
                      <p>Si "Apagar" no responde, puedes ponerla en mantenimiento de todos modos: se deja de contar como prendida a mano.</p>
                      <button
                        type="button"
                        disabled={guardando}
                        onClick={() => handleSubmit(null, { forzar: true })}
                        className="px-3 py-2 rounded-lg bg-red-600 hover:bg-red-700 disabled:opacity-60 text-white font-medium"
                      >
                        Ponerla de todos modos
                      </button>
                    </div>
                  )}
                </div>
              )}

              <div className="flex gap-3 pt-1">
                <button
                  type="button" onClick={cerrarModal}
                  className="flex-1 border border-gray-300 text-gray-700 font-medium py-3.5 rounded-lg text-base hover:bg-gray-50 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit" disabled={guardando}
                  className="flex-1 bg-blue hover:opacity-90 disabled:opacity-60 text-white font-medium py-3.5 rounded-lg text-base transition-colors"
                >
                  {guardando ? 'Guardando...' : 'Guardar'}
                </button>
              </div>

              {editandoId != null && (
                <button
                  type="button"
                  onClick={() => setPorEliminar({ procesando: false, error: '' })}
                  className="w-full flex items-center justify-center gap-2 border border-red-200 text-red-600 font-medium py-3.5 rounded-lg text-base hover:bg-red-50 transition-colors"
                >
                  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                      d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" />
                  </svg>
                  Eliminar máquina
                </button>
              )}
            </form>
          </div>
        </div>
      )}

      {/* Eliminar la máquina que se está editando; va encima del formulario. */}
      {porEliminar && maqEditando && (
        <ConfirmacionModal
          tono="peligro"
          titulo={`Eliminar ${maqEditando.nombre}`}
          mensaje="La máquina desaparece del sistema y esto no se puede deshacer."
          puntos={[
            // nota_cargas apunta a la máquina con ON DELETE SET NULL.
            'Las notas que la usaron, incluso las ya cerradas, dejan de decir en qué máquina se lavó.',
            maqEditando.estado === 'en_uso'
              && 'Ahora mismo está en uso: la nota que la tiene se queda sin máquina asignada.',
          ]}
          textoConfirmar={porEliminar.procesando ? 'Eliminando…' : 'Eliminar'}
          procesando={porEliminar.procesando}
          error={porEliminar.error}
          onClose={() => setPorEliminar(null)}
          onConfirm={eliminarMaquina}
        />
      )}
    </div>
  );
}
