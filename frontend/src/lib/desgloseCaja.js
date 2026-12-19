/**
 * Ingresos, Egresos y Desglose de un turno de caja. Lo comparten el corte, los
 * turnos de Ventas y las exportaciones, para que digan lo mismo.
 *
 * Recibe un turno con la forma del historial (`leerCortes` en el backend):
 *   { monto_inicial, entradas, salidas, ventas_desglose: { total, efectivo,
 *     transferencia, tarjeta }, ingresos: { lavadoras_medianas, ... } | null,
 *     ingresos_solo_efectivo?, spe_debe: number | null }
 *
 * Reglas:
 * - Ingresos reparte por concepto todo lo vendido (máquinas, SPE, edredón,
 *   productos), con cualquier forma de pago.
 * - Si hubo cobros que no son en efectivo, Ingresos va en dos bloques: lo
 *   vendido por concepto con su TOTAL VENDIDO y "Cómo se cobró" debajo; luego
 *   caja inicial, entradas y ventas en efectivo con el TOTAL EN EFECTIVO. Si
 *   todo fue en efectivo, un solo TOTAL INGRESOS como antes.
 * - Renglones con `subtotal` o `titulo` no se suman.
 * - Cortes congelados con el reparto solo del efectivo
 *   (`ingresos_solo_efectivo`) se leen como entonces: un solo total.
 * - "Cómo se cobró" es informativo; la transferencia y el SPE Debe no pasan
 *   por el cajón.
 * - TOTAL INGRESOS (el de efectivo) − TOTAL EGRESOS = ESPERADO EN CAJA.
 */

import { ES_DEMO, CON_EDREDON } from './entorno';

const num = (v) => Number(v ?? 0) || 0;

/**
 * Conceptos en que se reparte lo cobrado, en orden de lectura (Ingresos de un
 * turno y Ventas → Por concepto).
 */
export const CONCEPTOS = [
  { key: 'lavadoras_chicas',   label: 'Lav. Chicas' },
  { key: 'lavadoras_medianas', label: 'Lav. Medianas' },
  { key: 'lavadoras_grandes',  label: 'Lav. Grandes' },
  { key: 'lavadoras_jumbo',    label: 'Lav. Jumbo' },
  { key: 'secadoras',          label: 'Secadoras' },
  // Servicios Por Encargo; en la demo, con el nombre más a la vista.
  { key: 'por_encargo',        label: ES_DEMO ? 'S. Por Encargo' : 'SPE' },
  // Servicios Por Encargo de Edredón, con sus tamaños (incluye Cubre Colchón).
  { key: 'edredon',            label: 'Edredón' },
  { key: 'productos',          label: 'Productos' },
].filter(c => CON_EDREDON || c.key !== 'edredon');

/** Conceptos que solo se enseñan si hubo venta: la mayoría de las sucursales no tiene esas máquinas. */
const SOLO_CON_VENTA = ['lavadoras_chicas', 'lavadoras_grandes'];

// Renglones { label, value } de un reparto por concepto.
export const lineasConcepto = (reparto) =>
  CONCEPTOS
    .filter(({ key }) => !SOLO_CON_VENTA.includes(key) || num(reparto?.[key]) !== 0)
    .map(({ key, label }) => ({ label, value: num(reparto?.[key]) }));

/**
 * @param cajaAparte la caja inicial va en su propio recuadro, fuera de Ingresos,
 *   y se suma en el Desglose (la demo; producción la deja dentro de Ingresos).
 */
export function desgloseCaja(t, { cajaAparte = ES_DEMO } = {}) {
  const efectivo = num(t.ventas_desglose?.efectivo);
  const transferencia = num(t.ventas_desglose?.transferencia);
  const tarjeta = num(t.ventas_desglose?.tarjeta);
  const ing = t.ingresos;
  // El reparto trae lo no cobrado en efectivo: lo vendido va en su bloque.
  const hayNoEfectivo = Boolean(ing) && !t.ingresos_solo_efectivo && transferencia + tarjeta > 0;

  // Informativo, como "Cómo se cobró" de Ventas: no se suma.
  const comoSeCobro = [
    { label: 'Efectivo',      value: efectivo, sign: '' },
    { label: 'Transferencia', value: transferencia, sign: '' },
    // Tarjeta solo si hubo cobros viejos con tarjeta.
    ...(tarjeta > 0 ? [{ label: 'Tarjeta', value: tarjeta, sign: '' }] : []),
  ];
  const cajaInicial = num(t.monto_inicial);
  const caja = [
    ...(cajaAparte ? [] : [{ label: 'Caja inicial', value: cajaInicial, sign: '' }]),
    { label: 'Entradas',     value: num(t.entradas),      sign: '+' },
  ];

  let ingresos;
  if (hayNoEfectivo) {
    const vendidas = lineasConcepto(ing).map((l) => ({ ...l, sign: '' }));
    ingresos = [
      ...vendidas,
      {
        label: 'Total vendido', sign: '', subtotal: true,
        value: vendidas.reduce((a, l) => a + l.value, 0),
      },
      { label: 'Cómo se cobró', titulo: true },
      ...comoSeCobro,
      { label: 'En el cajón', titulo: true },
      ...caja,
      { label: 'Ventas en efectivo', value: efectivo, sign: '+' },
    ];
  } else {
    ingresos = [
      ...caja,
      // Sin reparto, el efectivo en un solo renglón para que el total cuadre.
      ...(ing
        ? lineasConcepto(ing).map((l) => ({ ...l, sign: '' }))
        : [{ label: 'Ventas en efectivo', value: efectivo, sign: '+' }]),
    ];
  }
  // Todo el efectivo del cajón (caja inicial, entradas y ventas en efectivo).
  const totalEnCajon = cajaInicial + efectivo + num(t.entradas);
  const totalIngresos = cajaAparte ? totalEnCajon - cajaInicial : totalEnCajon;

  const egresos = [
    // Sin dato en cortes viejos: no se inventa.
    ...(t.spe_debe != null
      ? [{ label: 'SPE Debe', value: num(t.spe_debe), sign: '', nota: 'No afecta a la caja' }]
      : []),
    { label: 'Gastos', value: num(t.salidas), sign: '−' },
  ];
  const totalEgresos = num(t.salidas);

  return {
    cajaAparte,
    cajaInicial,
    ingresos,
    comoSeCobro,
    // "Cómo se cobró" ya va dentro de Ingresos: no repetirlo aparte.
    comoSeCobroDentro: hayNoEfectivo,
    totalIngresos,
    totalEnCajon,
    // Con cobros que no son en efectivo, el total de ingresos es el del efectivo.
    totalIngresosLabel: hayNoEfectivo ? 'Total en efectivo' : 'Total ingresos',
    egresos,
    totalEgresos,
    desglose: [
      ...(cajaAparte ? [{ label: 'Caja inicial', value: cajaInicial, sign: '' }] : []),
      { label: 'Ingresos', value: totalIngresos, sign: cajaAparte ? '+' : '' },
      { label: 'Egresos',  value: totalEgresos,  sign: '−' },
    ],
    esperado: totalEnCajon - totalEgresos,
  };
}
