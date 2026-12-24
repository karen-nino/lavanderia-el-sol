import { useLayoutEffect, useRef } from 'react';

/**
 * Crece hasta el fondo del área de contenido (el <main> del Layout) sin causar
 * scroll, para que el loader quede centrado en el espacio libre. Se vuelve a
 * medir si cambia el <main> o lo que hay arriba (la barra de sucursal llega después).
 */
function useLlenarHastaAbajo(ref, activo) {
  useLayoutEffect(() => {
    const el = ref.current;
    const main = el?.closest('main');
    if (!activo || !main) return undefined;

    const medir = () => {
      el.style.minHeight = '';
      const arriba = el.getBoundingClientRect().top - main.getBoundingClientRect().top + main.scrollTop;
      const disponible = main.clientHeight - arriba;
      el.style.minHeight = `${disponible}px`;
      /* Lo que la página tenga debajo (sus rellenos) no debe provocar scroll. */
      const sobra = main.scrollHeight - main.clientHeight;
      if (sobra > 0) el.style.minHeight = `${disponible - sobra}px`;
    };

    medir();
    if (typeof ResizeObserver === 'undefined') return undefined;
    let cuadro = 0;
    const observador = new ResizeObserver(() => {
      cancelAnimationFrame(cuadro);
      cuadro = requestAnimationFrame(medir);
    });
    observador.observe(main);
    for (const hijo of main.children) observador.observe(hijo);
    return () => {
      cancelAnimationFrame(cuadro);
      observador.disconnect();
    };
  }, [ref, activo]);
}

/**
 * Loader de página: aro tenue con un arco que gira, en el azul de la app, y "Cargando…".
 * Por defecto se centra en el espacio libre de la pantalla; con `llenar={false}`
 * ocupa solo lo suyo (dentro de una tarjeta, por ejemplo).
 */
export default function CargandoPagina({ llenar = true }) {
  const ref = useRef(null);
  useLlenarHastaAbajo(ref, llenar);

  return (
    <div ref={ref} className={llenar ? 'flex items-center justify-center py-12' : ''}>
      <div role="status" aria-live="polite" className="flex flex-col items-center gap-3">
        <svg viewBox="0 0 24 24" fill="currentColor" className="w-16 h-16 text-blue" aria-hidden="true">
          <path d="M12,1A11,11,0,1,0,23,12,11,11,0,0,0,12,1Zm0,19a8,8,0,1,1,8-8A8,8,0,0,1,12,20Z" opacity=".25" />
          {/* Con movimiento reducido gira más lento en vez de detenerse. */}
          <path
            d="M12,4a8,8,0,0,1,7.89,6.7A1.53,1.53,0,0,0,21.38,12h0a1.5,1.5,0,0,0,1.48-1.75,11,11,0,0,0-21.72,0A1.5,1.5,0,0,0,2.62,12h0a1.53,1.53,0,0,0,1.49-1.3A8,8,0,0,1,12,4Z"
            style={{ transformOrigin: '12px 12px' }}
            className="animate-[spin_0.75s_linear_infinite] motion-reduce:animate-[spin_2s_linear_infinite]"
          />
        </svg>
        <span className="text-sm text-secondary">Cargando…</span>
      </div>
    </div>
  );
}
