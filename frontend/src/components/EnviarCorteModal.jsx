import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { enlaceCorteWhatsapp } from '../lib/mensajeCorte';
import { telefonoLegible } from '../lib/telefono';

/** Palomita que se dibuja (éxito). */
function Palomita({ className = 'w-6 h-6' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7"
        style={{ strokeDasharray: 48, strokeDashoffset: 48 }} className="animate-draw-check" />
    </svg>
  );
}

/** Avión de papel (corte por enviar). */
function Avion({ className = 'w-6 h-6' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={2} viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M6 12 3.27 3.13A59.8 59.8 0 0 1 21.49 12 59.8 59.8 0 0 1 3.27 20.88L6 12Zm0 0h7.5" />
    </svg>
  );
}

/** Salir (el mismo del menú de la app). */
function IconoSalir({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
        d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
    </svg>
  );
}

/** Logo de WhatsApp. */
function IconoWhatsapp({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <path d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.64.07-.3-.15-1.26-.46-2.39-1.47-.88-.79-1.48-1.76-1.65-2.06-.17-.3-.02-.46.13-.6.13-.14.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.21 3.07.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.7.63.71.23 1.36.2 1.87.12.57-.08 1.76-.72 2-1.41.25-.7.25-1.29.17-1.41-.07-.13-.27-.2-.57-.35M12.05 21.5h-.01a9.4 9.4 0 0 1-4.8-1.32l-.34-.2-3.57.94.95-3.48-.22-.36a9.43 9.43 0 0 1-1.44-5.02c0-5.2 4.24-9.44 9.45-9.44a9.38 9.38 0 0 1 6.68 2.77 9.38 9.38 0 0 1 2.76 6.68c0 5.21-4.24 9.44-9.46 9.44m8.04-17.48A11.3 11.3 0 0 0 12.05.7C5.78.7.68 5.8.68 12.06c0 2 .52 3.96 1.52 5.68L.58 23.65l6.04-1.58a11.33 11.33 0 0 0 5.43 1.38h.01c6.26 0 11.36-5.1 11.37-11.36a11.3 11.3 0 0 0-3.33-8.04" />
    </svg>
  );
}

/** Lo que espera sin ver que se fue a WhatsApp antes de dar por hecho que ya volvió. */
const ESPERA_SIN_SALIR_MS = 5000;

/**
 * Después de cerrar la caja (mig. 186): manda el resumen escrito del corte al
 * WhatsApp de la sucursal (api.whatsapp.com), ya en el chat del número. La app solo sabe
 * que se abrió WhatsApp, no si el mensaje llegó: al volver ofrece cerrar sesión.
 */
export default function EnviarCorteModal({ corte, telefono, sucursal, onCerrar }) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  // Se tocó "Enviar" (un link: el celular no lo bloquea).
  const [abierto, setAbierto] = useState(false);
  // Volvió a la app después de abrir WhatsApp.
  const [regreso, setRegreso] = useState(false);
  const enlace = enlaceCorteWhatsapp(telefono, corte, sucursal);

  useEffect(() => {
    if (!abierto || regreso) return undefined;
    let salio = false;
    const alSalir = () => { salio = true; };
    const alVolver = () => { if (salio && document.visibilityState === 'visible') setRegreso(true); };
    const alCambiar = () => (document.visibilityState === 'hidden' ? alSalir() : alVolver());
    document.addEventListener('visibilitychange', alCambiar);
    window.addEventListener('blur', alSalir);
    window.addEventListener('focus', alVolver);
    /* Si WhatsApp no sacó a la app (se abrió aparte), no se queda atorado. */
    const respaldo = setTimeout(() => { if (!salio) setRegreso(true); }, ESPERA_SIN_SALIR_MS);
    return () => {
      document.removeEventListener('visibilitychange', alCambiar);
      window.removeEventListener('blur', alSalir);
      window.removeEventListener('focus', alVolver);
      clearTimeout(respaldo);
    };
  }, [abierto, regreso]);

  const cerrarSesion = () => {
    logout();
    navigate('/login');
  };

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/55 backdrop-blur-sm p-4">
      <div className="relative bg-white rounded-2xl shadow-2xl w-full max-w-sm max-h-modal overflow-y-auto px-6 py-8 space-y-6 animate-pop-in">
        {/* Cerrar sin salir de la sesión */}
        <button
          type="button" onClick={onCerrar} aria-label="Cerrar"
          className="absolute top-3 right-3 p-1.5 text-gray-400 hover:text-gray-600"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
          </svg>
        </button>
        {/* Caja cerrada */}
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="w-16 h-16 rounded-full bg-green-100 text-green-600 flex items-center justify-center">
            {regreso ? <Palomita key="ok" className="w-9 h-9" /> : <Avion className="w-8 h-8" />}
          </span>
          <div>
            <p className="text-lg font-bold text-gray-900">{regreso ? 'Corte listo' : 'Caja cerrada'}</p>
            {regreso ? (
              <p className="text-sm text-gray-600 mt-0.5 animate-fade-in">
                Si ya enviaste el corte,
                {/* Siempre en su propio renglón. */}
                <span className="block">ya puedes cerrar sesión.</span>
              </p>
            ) : (
              <>
                <p className="text-sm text-gray-500 mt-0.5">
                  Manda el corte a WhatsApp:
                </p>
                {/* El teléfono en su renglón: nunca se parte. */}
                <p className="text-base font-semibold text-gray-800 whitespace-nowrap">{telefonoLegible(telefono)}</p>
              </>
            )}
          </div>
        </div>

        {regreso ? (
          /* De vuelta de WhatsApp: salir es lo principal; reenviar, el respaldo. */
          <div className="space-y-4 animate-fade-in">
            <button
              type="button" onClick={cerrarSesion}
              className="w-full flex items-center justify-center gap-2 bg-red-600 hover:bg-red-700 text-white font-medium py-3.5 rounded-lg text-base transition-colors"
            >
              <IconoSalir />
              Cerrar sesión
            </button>
            <p className="text-sm text-gray-500 text-center">
              ¿No se envió?
              {/* El enlace en su propio renglón. */}
              <a
                href={enlace} target="_blank" rel="noopener noreferrer"
                className="block mt-0.5 font-semibold text-blue-600 hover:text-blue-700 underline underline-offset-2"
              >
                Abrir WhatsApp de nuevo
              </a>
            </p>
          </div>
        ) : (
          /* El resumen escrito */
          <div className="space-y-2">
            <a
              href={enlace} target="_blank" rel="noopener noreferrer" onClick={() => setAbierto(true)}
              className="w-full flex items-center justify-center gap-2 bg-[#25D366] hover:bg-[#1ebe5b] text-white font-semibold py-3.5 rounded-lg text-base transition-colors"
            >
              <IconoWhatsapp />
              {abierto ? 'Abrir de nuevo' : 'Enviar'}
            </a>
            {abierto && (
              <p key="ok" className="flex items-center justify-center gap-1.5 text-sm text-green-700 animate-fade-in">
                <span className="w-5 h-5 rounded-full bg-green-100 flex items-center justify-center animate-pop-in">
                  <Palomita className="w-3.5 h-3.5" />
                </span>
                Se abrió WhatsApp. Toca Enviar allá.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
