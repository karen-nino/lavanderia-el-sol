import { useEffect, useState } from 'react';
import { armarCorteJpg } from '../lib/exportCorte';
import { compartirJpg, slug } from '../lib/exportUtils';
import { enlaceCorteWhatsapp } from '../lib/mensajeCorte';
import { telefonoLegible } from '../lib/telefono';
import { formatFechaCorta } from '../lib/fecha';

/** Palomita que se dibuja (éxito). */
function Palomita({ className = 'w-6 h-6' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7"
        style={{ strokeDasharray: 48, strokeDashoffset: 48 }} className="animate-draw-check" />
    </svg>
  );
}

/** Tache que se dibuja (error). */
function Tache({ className = 'w-6 h-6' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" viewBox="0 0 24 24">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M6 6L18 18M18 6L6 18"
        style={{ strokeDasharray: 40, strokeDashoffset: 40 }} className="animate-draw-x" />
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

/**
 * Después de cerrar la caja (mig. 186): manda el corte al WhatsApp de la
 * sucursal en dos pasos. 1) El resumen escrito, por wa.me, ya en el chat del
 * número. 2) El JPG, con la hoja de compartir (wa.me no lleva imágenes); se
 * arma al abrir la ventana para que el toque lo comparta al instante.
 * La app solo sabe si se abrió WhatsApp o se compartió, no si llegó.
 */
export default function EnviarCorteModal({ corte, telefono, sucursal, onListo }) {
  const [archivo, setArchivo] = useState(null);
  const [errorJpg, setErrorJpg] = useState(false);
  // Se tocó "Mandar resumen" (un link: el celular no lo bloquea).
  const [resumen, setResumen] = useState(false);
  // null | 'enviando' | 'compartido' | 'descargado' | 'error'
  const [imagen, setImagen] = useState(null);

  useEffect(() => {
    let vivo = true;
    const fecha = formatFechaCorta(corte.cerrada_at);
    armarCorteJpg(corte, {
      titulo: 'Corte del día',
      subtitulo: corte.usuario_apertura ? `Turno de ${corte.usuario_apertura}` : undefined,
      nombre: ['corte', slug(fecha), corte.usuario_apertura && slug(corte.usuario_apertura)].filter(Boolean).join('-'),
    })
      .then((f) => { if (vivo) setArchivo(f); })
      .catch(() => { if (vivo) setErrorJpg(true); });
    return () => { vivo = false; };
  }, [corte]);

  const enlace = enlaceCorteWhatsapp(telefono, corte, sucursal);

  const mandarImagen = async () => {
    if (!archivo) return;
    setImagen('enviando');
    try {
      const r = await compartirJpg(archivo, 'Corte de caja');
      setImagen(r === 'cancelado' ? null : r);
    } catch {
      setImagen('error');
    }
  };

  const imagenOk = imagen === 'compartido' || imagen === 'descargado';

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-900/55 backdrop-blur-sm p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-sm max-h-modal overflow-y-auto px-6 py-8 space-y-6 animate-pop-in">
        {/* Caja cerrada */}
        <div className="flex flex-col items-center gap-3 text-center">
          <span className="w-16 h-16 rounded-full bg-green-100 text-green-600 flex items-center justify-center">
            <Palomita className="w-9 h-9" />
          </span>
          <div>
            <p className="text-lg font-bold text-gray-900">Caja cerrada</p>
            <p className="text-sm text-gray-500 mt-0.5">
              Manda el corte a {sucursal ? `WhatsApp de ${sucursal}` : 'WhatsApp'}: {telefonoLegible(telefono)}
            </p>
          </div>
        </div>

        {/* 1. Resumen escrito */}
        <Paso
          numero={1}
          estado={resumen ? 'ok' : null}
          titulo="Resumen escrito"
          textoOk="Se abrió WhatsApp con el resumen. Toca Enviar allá."
        >
          <a
            href={enlace} target="_blank" rel="noopener noreferrer" onClick={() => setResumen(true)}
            className="w-full flex items-center justify-center gap-2 bg-[#25D366] hover:bg-[#1ebe5b] text-white font-semibold py-3.5 rounded-lg text-base transition-colors"
          >
            <IconoWhatsapp />
            {resumen ? 'Abrir de nuevo' : 'Mandar resumen'}
          </a>
        </Paso>

        {/* 2. La imagen del corte */}
        <Paso
          numero={2}
          estado={imagenOk ? 'ok' : imagen === 'error' || errorJpg ? 'error' : null}
          titulo="Imagen del corte"
          textoOk={imagen === 'descargado'
            ? 'La imagen se descargó: adjúntala en el chat.'
            : 'Imagen compartida. Elige el chat en WhatsApp si no lo hiciste.'}
          textoError={errorJpg ? 'No se pudo armar la imagen del corte.' : 'No se pudo compartir la imagen. Intenta de nuevo.'}
        >
          <button
            type="button" onClick={mandarImagen}
            disabled={!archivo || imagen === 'enviando'}
            className="w-full flex items-center justify-center gap-2 border-2 border-[#25D366] text-[#128C4B] hover:bg-green-50 font-semibold py-3.5 rounded-lg text-base transition-colors disabled:opacity-60"
          >
            {!archivo && !errorJpg ? 'Preparando imagen…'
              : errorJpg ? 'Imagen no disponible'
              : imagen === 'enviando' ? 'Abriendo…'
              : imagenOk ? 'Mandar de nuevo'
              : 'Mandar también la imagen'}
          </button>
        </Paso>

        <button
          type="button" onClick={onListo}
          className="w-full bg-dark-blue hover:opacity-90 text-white font-medium py-3.5 rounded-lg text-base transition-opacity"
        >
          Listo
        </button>
      </div>
    </div>
  );
}

/** Un paso del envío: su número (o la palomita / el tache al terminar), título, botón y el resultado. */
function Paso({ numero, estado, titulo, textoOk, textoError, children }) {
  return (
    <div key={estado ?? 'pendiente'} className={`space-y-2 ${estado === 'error' ? 'animate-shake' : ''}`}>
      <div className="flex items-center gap-2">
        <span className={`w-7 h-7 rounded-full flex items-center justify-center text-sm font-bold flex-shrink-0 ${
          estado === 'ok' ? 'bg-green-100 text-green-600 animate-pop-in'
            : estado === 'error' ? 'bg-red-100 text-red-600 animate-pop-in'
            : 'bg-gray-100 text-gray-600'
        }`}>
          {estado === 'ok' ? <Palomita className="w-4 h-4" />
            : estado === 'error' ? <Tache className="w-4 h-4" />
            : numero}
        </span>
        <p className="text-base font-semibold text-gray-800">{titulo}</p>
      </div>
      {children}
      {estado === 'ok' && <p className="text-sm text-green-700">{textoOk}</p>}
      {estado === 'error' && <p className="text-sm text-red-600">{textoError}</p>}
    </div>
  );
}
