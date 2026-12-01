import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { esAdmin as esAdminFn } from '../lib/roles';
import SucursalBar from '../components/SucursalBar';
import FichasPanel from '../components/FichasPanel';

/**
 * Fichas de la sucursal (botón del menú, solo si la sucursal usa fichas): las
 * disponibles, las que quedaron dentro de cada máquina para recogerlas y los
 * últimos movimientos.
 */
export default function Fichas() {
  const { usuario } = useAuth();
  const esAdmin = esAdminFn(usuario?.rol);
  const [resumen, setResumen] = useState(null);
  const [error, setError] = useState('');
  /* Recoger pide confirmación: la máquina (o null = todas) que se va a vaciar. */
  const [porRecoger, setPorRecoger] = useState(undefined);
  const puedeRecogerTodas = esAdmin && resumen?.usa_fichas && resumen.dentro > 0;

  useEffect(() => {
    api.get('/fichas').then(setResumen).catch(err => setError(err.message));
  }, []);

  return (
    <div className="min-h-full bg-slate-100">
      <div className="bg-white border-b-2 border-gray-200">
        <div className="max-w-movil md:max-w-7xl mx-auto px-6 md:px-8 pt-10 md:pt-14 pb-4 flex items-center justify-between gap-3">
          <div>
            <h1 className="text-xl font-bold text-gray-900">Fichas</h1>
            <p className="text-sm text-gray-500">Inventario de Fichas</p>
          </div>
          {/* Recoger todas: solo admin y con fichas dentro (el backend también lo exige). */}
          {puedeRecogerTodas && (
            <button
              type="button"
              onClick={() => setPorRecoger(null)}
              aria-label={`Recoger todas las fichas (${resumen.dentro})`}
              title="Recoger todas"
              className="relative w-11 h-11 rounded-full bg-blue hover:opacity-90 text-white flex items-center justify-center transition-colors flex-shrink-0"
            >
              {/* Bandeja con flecha (Lucide "download"): las fichas bajan a las disponibles. */}
              <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <path d="m7 10 5 5 5-5" />
                <path d="M12 15V3" />
              </svg>
              {/* Cuántas hay dentro de las máquinas. */}
              <span className="absolute -top-1 -right-1 min-w-[1.25rem] h-5 px-1 rounded-full bg-dark-blue text-white text-xs font-bold leading-5 text-center tabular-nums ring-2 ring-white" aria-hidden="true">
                {resumen.dentro}
              </span>
            </button>
          )}
        </div>
      </div>

      <SucursalBar />

      <div className="max-w-movil md:max-w-3xl mx-auto px-6 md:px-8 py-4">
        {error && <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3">{error}</div>}
        {!resumen && !error && (
          <div className="flex justify-center py-12">
            <div className="animate-spin rounded-full h-8 w-8 border-b-2 border-blue" />
          </div>
        )}
        {resumen && !resumen.usa_fichas && (
          <div className="bg-white rounded-xl border border-gray-200 p-5 text-sm text-gray-600">
            Esta sucursal no usa fichas.
            {esAdmin && (
              <> Actívalas en <Link to="/ajustes/fichas" className="font-medium text-blue hover:underline">Ajustes → Fichas</Link>.</>
            )}
          </div>
        )}
        {resumen?.usa_fichas && <FichasPanel resumen={resumen} onResumen={setResumen} esAdmin={esAdmin} porRecoger={porRecoger} setPorRecoger={setPorRecoger} />}
      </div>
    </div>
  );
}
