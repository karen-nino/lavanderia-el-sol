import { useState } from 'react';
import { api } from '../lib/api';
import ConfirmacionModal from './ConfirmacionModal';
import { ES_DEMO } from '../lib/entorno';

/** En la demo no hay Sonoff: no se ofrece Encender ni Apagar. */
const CON_SONOFF = !ES_DEMO;

/**
 * Sección de Información de uso, antes de los KPIs, para prender o apagar la
 * máquina con su Sonoff: dice si está prendida y ofrece Apagar o Encender.
 * No sale en la demo, en las de fichas ni en las que no tienen Sonoff enlazado.
 * @param maquina fila completa de GET /maquinas
 * @param sonoffReal true con el driver real (en simulación no se ofrece Apagar)
 * @param estadoEwelink 'revisando' | 'listo' | 'error': hasta 'listo' el botón no se puede tocar
 * @param onReintentar vuelve a preguntar a eWeLink tras un error
 * @param onActualizada recibe la máquina tras encender o apagar
 */
export default function ControlCorriente({ maquina, sonoffReal, estadoEwelink = 'listo', onReintentar, onActualizada }) {
  const [porConfirmar, setPorConfirmar] = useState(null); // 'encender' | 'apagar'
  const [procesando, setProcesando] = useState(false);

  /* En uso o prendida a mano, salvo que se sepa el relé apagado en esta carga (Apagar, apagón). */
  const releApagado = Boolean(maquina.rele_apagado_para) && maquina.rele_apagado_para === maquina.en_uso_desde;
  const prendida = (maquina.estado === 'en_uso' || Boolean(maquina.encendida_manual_at)) && !releApagado;
  const ofreceApagar = prendida && Boolean(maquina.device_id) && sonoffReal;
  /* Con nota en curso: apagar o encender no la suelta ni le toca el cronómetro. */
  const conNota = maquina.estado === 'en_uso' && !maquina.encendida_manual_at;

  /* Sin Sonoff enlazado no hay qué prender: la sección no sale. */
  if (!CON_SONOFF || maquina.solo_fichas || !maquina.device_id) return null;

  /** Corre la acción confirmada; si falla, recoge la máquina con su error. */
  const ejecutar = async () => {
    setProcesando(true);
    try {
      const r = await api.post(`/maquinas/${maquina.id}/${porConfirmar}-sonoff`, {});
      if (r?.maquina) onActualizada?.(r.maquina);
      alert(r?.message ?? (porConfirmar === 'apagar' ? 'Orden de apagado enviada.' : 'Orden de encendido enviada.'));
    } catch (err) {
      if (err?.data?.maquina) onActualizada?.(err.data.maquina);
      alert(err.message);
    } finally {
      setProcesando(false);
      setPorConfirmar(null);
    }
  };

  const aviso = porConfirmar === 'encender' ? {
    tono: 'aviso',
    titulo: `Encender ${maquina.nombre}`,
    mensaje: maquina.estado === 'en_uso'
      ? 'Le regresa la corriente. Su nota y su cronómetro no cambian.'
      : 'La máquina arranca de verdad y se queda encendida hasta que la apagues.',
    puntos: [
      maquina.estado !== 'en_uso'
        && 'Mientras esté encendida queda ocupada: no se va a poder usar en una nota.',
      'Asegúrate de que nadie la esté cargando ni tenga las manos dentro.',
    ],
    textoConfirmar: procesando ? 'Encendiendo…' : 'Encender',
  } : {
    tono: 'aviso',
    titulo: `Apagar ${maquina.nombre}`,
    mensaje: conNota
      ? 'Se le corta la corriente de verdad. Su nota sigue en curso y el cronómetro sigue contando.'
      : 'Se le corta la corriente de verdad. Si no tiene nota, vuelve a quedar libre; si la tiene, la nota sigue en curso.',
    puntos: [
      'Si tiene ropa lavándose, el ciclo se detiene a la mitad.',
      conNota && 'Para devolverle la corriente, usa Encender aquí mismo.',
      'También se ve apagada en la app de eWeLink.',
    ],
    textoConfirmar: procesando ? 'Apagando…' : 'Apagar',
  };

  /* Sin saber si eWeLink es real no se sabe qué ofrecer: el botón espera. */
  const listo = estadoEwelink === 'listo';

  /* Qué hace el botón al tocarlo, dicho debajo del estado. */
  const accionTxt = ofreceApagar ? 'toca para apagar' : 'toca para encender';
  const detalleTxt = prendida
    ? `${conNota ? 'En uso con una nota' : 'Prendida a mano'} · ${accionTxt}`
    : releApagado
      ? `Su nota sigue en curso · ${accionTxt}`
      : accionTxt.charAt(0).toUpperCase() + accionTxt.slice(1);

  return (
    <section className="mb-6 bg-white rounded-xl border border-gray-100 shadow-sm px-5 py-6 flex flex-col items-center gap-3">
      {/* Primero el botón; su aro dice si está prendida (verde) o apagada (gris). */}
      <button
        type="button"
        onClick={() => setPorConfirmar(ofreceApagar ? 'apagar' : 'encender')}
        disabled={!listo}
        aria-label={listo ? (ofreceApagar ? 'Apagar' : 'Encender') : 'Revisando conexión'}
        className={`w-24 h-24 rounded-full border-[6px] flex items-center justify-center transition-colors active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed disabled:active:scale-100 ${
          prendida
            ? 'border-green-500 bg-green-50 text-green-600 shadow-[0_0_0_6px_rgba(34,197,94,.15)]'
            : 'border-gray-200 bg-gray-50 text-gray-400'
        }`}
      >
        <svg className="w-10 h-10" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 3v9m6.36-6.36a9 9 0 11-12.72 0" />
        </svg>
      </button>
      <div className="text-center">
        <p className={`text-base font-semibold ${prendida ? 'text-green-700' : 'text-gray-700'}`}>
          {prendida ? 'Prendida' : 'Apagada'}
        </p>
        {estadoEwelink === 'error' ? (
          <p className="text-sm text-secondary">
            No se pudo revisar eWeLink ·{' '}
            <button type="button" onClick={onReintentar} className="font-medium text-blue hover:underline">
              Reintentar
            </button>
          </p>
        ) : (
          <p className="text-sm text-secondary">{listo ? detalleTxt : 'Revisando conexión…'}</p>
        )}
      </div>

      {porConfirmar && (
        <ConfirmacionModal
          {...aviso}
          procesando={procesando}
          onClose={() => setPorConfirmar(null)}
          onConfirm={ejecutar}
        />
      )}
    </section>
  );
}
