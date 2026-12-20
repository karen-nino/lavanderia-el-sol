import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { useAuth } from '../context/AuthContext';
import { esAdmin as esAdminFn } from '../lib/roles';
import SucursalBar from '../components/SucursalBar';
import FichasPanel from '../components/FichasPanel';
import CargandoPagina from '../components/CargandoPagina';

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
              aria-label="Recoger todas las fichas"
              title="Recoger todas"
              /* Mismo estilo que el botón de Reporte diario (Máquinas e Inventario). */
              className="w-11 h-11 rounded-full border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 flex items-center justify-center transition-colors flex-shrink-0"
            >
              {/* Mano que recoge monedas (Lucide "hand-coins"). */}
              <svg className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" aria-hidden="true">
                <path d="M11 15h2a2 2 0 1 0 0-4h-3c-.6 0-1.1.2-1.4.6L3 17" />
                <path d="m7 21 1.6-1.4c.3-.4.8-.6 1.4-.6h4c1.1 0 2.1-.4 2.8-1.2l4.6-4.4a2 2 0 0 0-2.75-2.91l-4.2 3.9" />
                <path d="m2 16 6 6" />
                <circle cx="16" cy="9" r="2.9" />
                <circle cx="6" cy="5" r="3" />
              </svg>
            </button>
          )}
        </div>
      </div>

      <SucursalBar />

      <div className="max-w-movil md:max-w-3xl mx-auto px-6 md:px-8 py-4">
        {error && <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-3">{error}</div>}
        {!resumen && !error && (
          <div className="flex justify-center py-12">
            <CargandoPagina />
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
