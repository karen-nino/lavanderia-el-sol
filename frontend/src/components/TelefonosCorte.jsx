import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { formatTelefono } from '../lib/telefono';

const soloDigitos = (v) => String(v ?? '').replace(/\D/g, '');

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

  useEffect(() => {
    api.get('/sucursales/corte-whatsapp')
      .then((filas) => {
        setSucursales(filas);
        setBorrador(Object.fromEntries(filas.map((s) => [s.slug, formatTelefono(s.telefono_corte ?? '')])));
      })
      .catch((err) => setError(err.message));
  }, []);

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
    } catch (err) {
      setError(err.message);
    } finally {
      setGuardando(null);
    }
  };

  return (
    <div className="space-y-4">
      <p className="text-sm text-gray-500">
        Al cerrar la caja se abre WhatsApp en el chat de este número con el resumen del corte, y se puede mandar
        también la imagen. Vacío: no se manda. Los cortes que cierra el sistema solo no se mandan.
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
                      setBorrador((prev) => ({ ...prev, [s.slug]: formatTelefono(e.target.value) }));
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
    </div>
  );
}
