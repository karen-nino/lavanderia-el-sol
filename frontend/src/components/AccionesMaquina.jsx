import { useEffect, useRef, useState } from 'react';

/**
 * Menú de opciones (⋮) de una máquina, arriba a la derecha de su Información de uso:
 * Editar. Encender/Apagar va en su sección (ControlCorriente) y Eliminar en el
 * formulario de editar.
 * @param onEditar abre el formulario de la máquina
 */
export default function AccionesMaquina({ onEditar }) {
  const [abierto, setAbierto] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!abierto) return;
    const onDown = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) setAbierto(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [abierto]);

  return (
    <div ref={menuRef} className="relative flex-shrink-0">
      <button
        onClick={() => setAbierto(v => !v)}
        aria-label="Acciones"
        aria-haspopup="menu"
        aria-expanded={abierto}
        className="w-11 h-11 rounded-full border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 flex items-center justify-center transition-colors"
      >
        <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24">
          <circle cx="12" cy="5" r="2" />
          <circle cx="12" cy="12" r="2" />
          <circle cx="12" cy="19" r="2" />
        </svg>
      </button>

      {abierto && (
        <div
          role="menu"
          className="absolute right-0 top-12 z-20 bg-white border border-gray-200 rounded-xl shadow-lg p-1 w-44"
        >
          <button
            role="menuitem"
            onClick={() => { setAbierto(false); onEditar?.(); }}
            className="w-full flex items-center gap-2.5 px-3 py-2.5 rounded-lg text-left text-sm text-gray-700 hover:bg-light-blue hover:text-blue-700 transition-colors"
          >
            <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
                d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
            </svg>
            Editar
          </button>
        </div>
      )}
    </div>
  );
}
