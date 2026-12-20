/**
 * Loader de página: aro tenue con un arco que gira, en el azul de la app, y "Cargando…".
 * Solo el contenido: el contenedor (alto, relleno, tarjeta) lo pone cada pantalla.
 */
export default function CargandoPagina() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col items-center gap-3">
      <svg viewBox="0 0 24 24" fill="currentColor" className="w-10 h-10 text-blue" aria-hidden="true">
        <path d="M12,1A11,11,0,1,0,23,12,11,11,0,0,0,12,1Zm0,19a8,8,0,1,1,8-8A8,8,0,0,1,12,20Z" opacity=".25" />
        {/* Con movimiento reducido gira más lento en vez de detenerse. */}
        <path
          d="M12,4a8,8,0,0,1,7.89,6.7A1.53,1.53,0,0,0,21.38,12h0a1.5,1.5,0,0,0,1.48-1.75,11,11,0,0,0-21.72,0A1.5,1.5,0,0,0,2.62,12h0a1.53,1.53,0,0,0,1.49-1.3A8,8,0,0,1,12,4Z"
          style={{ transformOrigin: '12px 12px' }}
          className="animate-[spin_0.75s_linear_infinite] motion-reduce:animate-[spin_2s_linear_infinite]"
        />
      </svg>
      <span className="text-sm text-gray-500">Cargando…</span>
    </div>
  );
}
