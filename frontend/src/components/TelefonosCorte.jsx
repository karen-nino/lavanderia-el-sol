import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { formatTelefono, telefonoEscrito } from '../lib/telefono';

const soloDigitos = (v) => String(v ?? '').replace(/\D/g, '');

/** Lo que saca de la sección: un link o el botón Volver. */
const SALIDA = 'a[href], button[aria-label^="Volver"]';

/**
 * Ajustes → Corte de caja (mig. 186): el WhatsApp al que se manda el corte de
 * cada sucursal. Cada renglón se guarda con su botón; vacío = no se manda.
 */
export default function TelefonosCorte({ inputCls, soloConsulta = false }) {
  const [sucursales, setSucursales] = useState(null);
  // Lo que se está escribiendo, por slug.
  const [borrador, setBorrador] = useState({});
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(null);
  const [guardado, setGuardado] = useState(null);
  // Se quiso salir con un teléfono sin guardar: el link o botón que se tocó.
  const [salida, setSalida] = useState(null);
  const dejarSalir = useRef(false);
  const caja = useRef(null);

  /* Renglones con algo escrito que no se ha guardado. */
  const pendientes = (sucursales ?? []).filter(
    (s) => soloDigitos(borrador[s.slug]) !== (s.telefono_corte ?? '')
  );
  const hayPendientes = pendientes.length > 0;

  /* Cerrar o recargar con un teléfono sin guardar: el navegador pregunta. */
  useEffect(() => {
    if (!hayPendientes) return undefined;
    const avisar = (e) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', avisar);
    return () => window.removeEventListener('beforeunload', avisar);
  }, [hayPendientes]);

  /* Un link o Volver fuera de la sección con un teléfono sin guardar: se pregunta. */
  useEffect(() => {
    if (!hayPendientes) return undefined;
    const interceptar = (e) => {
      if (dejarSalir.current) return;
      const el = e.target.closest?.(SALIDA);
      if (!el || caja.current?.contains(el)) return;
      if (el.tagName === 'A' && (el.target === '_blank' || e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      e.stopPropagation();
      setSalida(el);
    };
    document.addEventListener('click', interceptar, true);
    return () => document.removeEventListener('click', interceptar, true);
  }, [hayPendientes]);

  /** Sale por donde se quiso salir, ya sin preguntar. */
  const salir = () => {
    const el = salida;
    setSalida(null);
    dejarSalir.current = true;
    el?.click();
    dejarSalir.current = false;
  };

  useEffect(() => {
    api.get('/sucursales/corte-whatsapp')
      .then((filas) => {
        setSucursales(filas);
        setBorrador(Object.fromEntries(filas.map((s) => [s.slug, formatTelefono(s.telefono_corte ?? '')])));
      })
      .catch((err) => setError(err.message));
  }, []);

  /** Guarda el teléfono de una sucursal; true si se guardó. */
  const guardar = async (slug) => {
    setGuardando(slug);
    setGuardado(null);
    setError('');
    try {
      const fila = await api.patch(`/sucursales/${slug}/corte-whatsapp`, {
        telefono_corte: soloDigitos(borrador[slug]),
      });
      setSucursales((prev) => prev.map((s) => (s.slug === fila.slug ? fila : s)));
      setBorrador((prev) => ({ ...prev, [slug]: formatTelefono(fila.telefono_corte ?? '') }));
      setGuardado(slug);
      return true;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setGuardando(null);
    }
  };

  /** "Guardar y salir": guarda los pendientes y, si todos se guardaron, sale. */
  const guardarYSalir = async () => {
    for (const s of pendientes) {
      if (!(await guardar(s.slug))) { setSalida(null); return; }
    }
    salir();
  };
  const pendienteIncompleto = pendientes.some((s) => soloDigitos(borrador[s.slug]).length > 0
    && soloDigitos(borrador[s.slug]).length !== 10);

  return (
    <div ref={caja} className="space-y-4">
      <p className="text-sm text-gray-500">
        Cuando un empleado cierra la caja se abre WhatsApp en el chat de este número con el resumen del corte escrito. Vacío: no se
        manda. Los cortes que cierra un admin o el sistema solo no se mandan.
      </p>
      {error && <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3">{error}</div>}
      {!sucursales ? (
        !error && <p className="text-sm text-gray-400">Cargando…</p>
      ) : (
        <div className="divide-y divide-gray-100 rounded-xl border border-gray-200 bg-white">
          {sucursales.map((s) => {
            const actual = soloDigitos(borrador[s.slug]);
            const cambio = actual !== (s.telefono_corte ?? '');
            const incompleto = actual.length > 0 && actual.length !== 10;
            return (
              <div key={s.slug} className="px-4 py-4 space-y-2">
                <label htmlFor={`tel-corte-${s.slug}`} className="block text-base font-medium text-gray-800">
                  {s.nombre}
                </label>
                <div className="flex gap-2">
                  <input
                    id={`tel-corte-${s.slug}`}
                    type="tel" inputMode="numeric" autoComplete="off"
                    placeholder="33-1234-5678"
                    value={borrador[s.slug] ?? ''}
                    disabled={soloConsulta}
                    onChange={(e) => {
                      setGuardado(null);
                      setBorrador((prev) => ({ ...prev, [s.slug]: telefonoEscrito(e.target.value) }));
                    }}
                    className={`${inputCls} flex-1 min-w-0`}
                  />
                  <button
                    type="button"
                    onClick={() => guardar(s.slug)}
                    disabled={soloConsulta || !cambio || incompleto || guardando === s.slug}
                    className="flex-shrink-0 px-5 py-3.5 text-base font-medium rounded-lg bg-blue text-white disabled:opacity-50"
                  >
                    {guardando === s.slug ? 'Guardando…' : 'Guardar'}
                  </button>
                </div>
                {incompleto && <p className="text-sm text-red-600">El teléfono debe tener 10 dígitos.</p>}
                {guardado === s.slug && !cambio && (
                  <p className="text-sm text-green-700">
                    {s.telefono_corte ? 'Guardado.' : 'Guardado: esta sucursal ya no manda el corte.'}
                  </p>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* Salir con un teléfono sin guardar */}
      {salida && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl shadow-xl w-full max-w-sm max-h-modal overflow-y-auto p-6 space-y-4">
            <div className="space-y-1">
              <h3 className="text-base font-bold text-gray-900">Tienes un teléfono sin guardar</h3>
              <p className="text-sm text-gray-500">
                Si sales ahora se pierde lo que escribiste en {pendientes.map((s) => s.nombre).join(', ')}.
              </p>
            </div>
            <div className="space-y-2">
              {!pendienteIncompleto && (
                <button
                  type="button" onClick={guardarYSalir} disabled={guardando !== null}
                  className="w-full bg-blue hover:opacity-90 disabled:opacity-60 text-white font-medium py-3.5 rounded-lg text-base transition-colors"
                >
                  {guardando ? 'Guardando…' : 'Guardar y salir'}
                </button>
              )}
              <button
                type="button" onClick={salir}
                className="w-full border border-red-200 text-red-600 hover:bg-red-50 font-medium py-3.5 rounded-lg text-base transition-colors"
              >
                Salir sin guardar
              </button>
              <button
                type="button" onClick={() => setSalida(null)}
                className="w-full text-gray-600 hover:bg-gray-50 font-medium py-3.5 rounded-lg text-base transition-colors"
              >
                Seguir editando
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
