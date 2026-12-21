/**
 * Corte de caja por WhatsApp (mig. 186): el resumen escrito del corte que se
 * manda por WhatsApp al teléfono de la sucursal. Va en el orden del corte en
 * pantalla (Ingresos, Egresos, Desglose esperado y luego el conteo), con las
 * líneas de lib/desgloseCaja.js; al final, entradas y gastos y quién abrió y cerró.
 */

import { fmtMoneda, fechaLarga } from './exportUtils';
import { formatHora12 } from './fecha';
import { telefonoWhatsapp } from './mensajeWhatsapp';
import { desgloseCaja } from './desgloseCaja';

/** "Cuadra", "Faltante −$20.00" o "Sobrante +$20.00", como bajo el contado del JPG; con ícono y en negritas para que resalte. */
function textoCuadre(c) {
  if (c.contado == null || c.diferencia == null) return null;
  if (Math.abs(c.diferencia) < 0.005) return '✅ *Cuadra*';
  return c.diferencia < 0
    ? `🔴 *Faltante −${fmtMoneda(-c.diferencia)}*`
    : `🟢 *Sobrante +${fmtMoneda(c.diferencia)}*`;
}

/** Un renglón del desglose: subtítulo, subtotal o "Concepto: $monto". */
function renglon(l) {
  if (l.titulo) return `\n_${l.label}_`;
  if (l.subtotal) return `*${l.label}: ${fmtMoneda(l.value)}*`;
  return `${l.label}: ${l.sign ?? ''}${fmtMoneda(l.value)}${l.nota ? ` (${l.nota})` : ''}`;
}

/** Raya que separa los renglones del total de la sección. */
const SEPARADOR = '--------------------';

/**
 * Sección con título en negritas, sus renglones y, tras la raya, su total.
 * `aparte`: { titulo, lineas } informativas que van después del total, como en pantalla.
 */
function seccion(titulo, lineas, totalLabel, total, aparte) {
  return [
    '',
    `*${titulo.toUpperCase()}*`,
    ...lineas.map(renglon),
    ...(totalLabel ? [SEPARADOR, `*${totalLabel}: ${fmtMoneda(total)}*`] : []),
    ...(aparte ? [renglon({ label: aparte.titulo, titulo: true }), ...aparte.lineas.map(renglon)] : []),
  ];
}

/**
 * Resumen escrito de un corte cerrado, con *negritas* y _cursivas_ de WhatsApp.
 * @param {object} corte  El corte como lo da el historial (leerCortes).
 * @param {string} [sucursal]  Nombre de la sucursal, para el título.
 * @returns {string}
 */
export function mensajeCorteWhatsapp(corte, sucursal) {
  const c = corte ?? {};
  const d = desgloseCaja(c);
  const cuadre = textoCuadre(c);
  const movs = c.movimientos ?? [];
  const cerro = c.cierre_automatico ? 'El sistema' : (c.usuario_cierre || '—');

  const lineas = [
    `*Corte del día${sucursal ? ` · ${sucursal}` : ''}*`,
    c.usuario_apertura ? `Turno de ${c.usuario_apertura}` : null,
    fechaLarga(c.cerrada_at ?? c.abierta_at),
    `${formatHora12(c.abierta_at)} – ${formatHora12(c.cerrada_at)}`,

    ...(d.cajaAparte ? seccion('Caja inicial', [], 'Caja inicial', d.cajaInicial) : []),
    ...seccion('Ingresos', d.ingresos, d.totalIngresosLabel, d.totalIngresos,
      d.comoSeCobroDentro ? null : { titulo: 'Cómo se cobró', lineas: d.comoSeCobro }),
    ...seccion('Egresos', d.egresos, 'Total egresos', d.totalEgresos),
    ...seccion('Desglose esperado', d.desglose, 'Esperado en caja', d.esperado),

    '',
    `Efectivo contado: *${c.contado != null ? fmtMoneda(c.contado) : '—'}*`,
    cuadre,
    `Caja final: ${c.caja_final != null ? fmtMoneda(c.caja_final) : '—'}`,
    `Sobre: *${c.sobre != null ? fmtMoneda(c.sobre) : '—'}*`,

    ...(movs.length
      ? [
          '',
          '*ENTRADAS Y GASTOS*',
          ...movs.map((m) => `${formatHora12(m.created_at)} · ${m.concepto} (${m.tipo === 'salida' ? 'Gasto' : 'Entrada'} · ${m.usuario || '—'}): ${m.tipo === 'salida' ? '−' : '+'}${fmtMoneda(m.monto)}`),
        ]
      : []),

    '',
    `Abrió: ${c.usuario_apertura || '—'}`,
    c.notas_apertura ? `   “${c.notas_apertura}”` : null,
    `Cerró: ${cerro}`,
    c.notas_cierre ? `   “${c.notas_cierre}”` : null,
  ];
  return lineas.filter((l) => l !== null).join('\n');
}

/**
 * Enlace al chat del teléfono con el resumen ya escrito. Va por
 * api.whatsapp.com/send y no por wa.me: hay reportes de que wa.me cambia los
 * emojis (✅ 🔴 🟢) por "?".
 */
export function enlaceCorteWhatsapp(telefono, corte, sucursal) {
  return `https://api.whatsapp.com/send?phone=${telefonoWhatsapp(telefono)}&text=${encodeURIComponent(mensajeCorteWhatsapp(corte, sucursal))}`;
}
