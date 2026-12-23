/**
 * Botón de lápiz de una máquina, arriba a la derecha de su Información de uso:
 * abre su formulario. Encender/Apagar va en su sección (ControlCorriente) y
 * Eliminar en el formulario de editar.
 * @param onEditar abre el formulario de la máquina
 */
export default function AccionesMaquina({ onEditar }) {
  return (
    <button
      type="button"
      onClick={() => onEditar?.()}
      aria-label="Editar máquina"
      title="Editar"
      className="w-11 h-11 rounded-full border border-gray-300 bg-white text-gray-700 hover:bg-gray-50 flex items-center justify-center transition-colors flex-shrink-0"
    >
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2}
          d="M11 5H6a2 2 0 00-2 2v11a2 2 0 002 2h11a2 2 0 002-2v-5m-1.414-9.414a2 2 0 112.828 2.828L11.828 15H9v-2.828l8.586-8.586z" />
      </svg>
    </button>
  );
}
