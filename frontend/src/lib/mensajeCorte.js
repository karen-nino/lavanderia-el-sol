/**
 * Corte de caja por WhatsApp (mig. 186): el resumen escrito del corte que se
 * manda por wa.me al teléfono de la sucursal. El JPG va aparte, con la hoja de
 * compartir (wa.me no lleva imágenes).
 */

import { fmtMoneda, fechaLarga } from './exportUtils';
import { formatHora12 } from './fecha';
import { telefonoWhatsapp } from './mensajeWhatsapp';

/** "Cuadra", "Sobran $20.00" o "Faltan $20.00". */
function textoDiferencia(dif) {
  if (dif == null) return null;
  if (Math.abs(dif) < 0.005) return 'Cuadra';
  return `${dif > 0 ? 'Sobran' : 'Faltan'} ${fmtMoneda(Math.abs(dif))}`;
}

/**
 * Resumen escrito de un corte cerrado, con *negritas* de WhatsApp.
 * @param {object} corte  El corte como lo da el historial (leerCortes).
 * @param {string} [sucursal]  Nombre de la sucursal, para el título.
 * @returns {string}
 */
export function mensajeCorteWhatsapp(corte, sucursal) {
  const c = corte ?? {};
  const v = c.ventas_desglose ?? { total: c.ventas, efectivo: c.ventas, transferencia: 0, tarjeta: 0 };
  const dif = textoDiferencia(c.diferencia);
  const lineas = [
    `*Corte de caja${sucursal ? ` · ${sucursal}` : ''}*`,
    fechaLarga(c.cerrada_at ?? c.abierta_at),
    c.usuario_apertura ? `Turno de ${c.usuario_apertura}` : null,
    `${formatHora12(c.abierta_at)} – ${formatHora12(c.cerrada_at)}`,
    '',
    `Caja inicial: ${fmtMoneda(c.monto_inicial)}`,
    `Ventas: ${fmtMoneda(v.total)}`,
    Number(v.efectivo) ? `   Efectivo: ${fmtMoneda(v.efectivo)}` : null,
    Number(v.transferencia) ? `   Transferencia: ${fmtMoneda(v.transferencia)}` : null,
    Number(v.tarjeta) ? `   Tarjeta: ${fmtMoneda(v.tarjeta)}` : null,
    Number(c.entradas) ? `Entradas: ${fmtMoneda(c.entradas)}` : null,
    Number(c.salidas) ? `Gastos: ${fmtMoneda(c.salidas)}` : null,
    '',
    `Efectivo esperado: ${fmtMoneda(c.esperado)}`,
    c.contado != null ? `Efectivo contado: ${fmtMoneda(c.contado)}` : null,
    dif ? `*${dif}*` : null,
    c.caja_final != null ? `Caja final: ${fmtMoneda(c.caja_final)}` : null,
    c.sobre != null ? `*Sobre: ${fmtMoneda(c.sobre)}*` : null,
    c.notas_cierre ? `\nNota: ${c.notas_cierre}` : null,
  ];
  return lineas.filter((l) => l !== null).join('\n');
}

/** Enlace de wa.me al chat del teléfono con el resumen ya escrito. */
export function enlaceCorteWhatsapp(telefono, corte, sucursal) {
  return `https://wa.me/${telefonoWhatsapp(telefono)}?text=${encodeURIComponent(mensajeCorteWhatsapp(corte, sucursal))}`;
}
