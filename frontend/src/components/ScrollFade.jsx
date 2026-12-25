import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Fila con scroll horizontal que avisa con un degradado a la derecha cuando
 * queda contenido por ver. `className` va a la fila que hace el scroll.
 */
export default function ScrollFade({ className = '', children }) {
  const filaRef = useRef(null);
  const [hayMas, setHayMas] = useState(false);

  const revisar = useCallback(() => {
    const fila = filaRef.current;
    if (!fila) return;
    setHayMas(fila.scrollLeft + fila.clientWidth < fila.scrollWidth - 1);
  }, []);

  /* Tras cada render: los filtros cambian sus conteos y el ancho del contenido. */
  useLayoutEffect(() => { revisar(); });

  useEffect(() => {
    const fila = filaRef.current;
    if (!fila) return undefined;
    fila.addEventListener('scroll', revisar, { passive: true });
    window.addEventListener('resize', revisar);
    const observador = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(revisar);
    observador?.observe(fila);
    return () => {
      fila.removeEventListener('scroll', revisar);
      window.removeEventListener('resize', revisar);
      observador?.disconnect();
    };
  }, [revisar]);

  return (
    <div className="relative">
      <div ref={filaRef} className={className}>
        {children}
      </div>
      <div
        aria-hidden="true"
        data-testid="scroll-fade"
        className={`pointer-events-none absolute right-0 top-0 w-8 h-10 bg-gradient-to-l from-[theme(backgroundColor.app)] to-transparent transition-opacity ${
          hayMas ? 'opacity-100' : 'opacity-0'
        }`}
      />
    </div>
  );
}
