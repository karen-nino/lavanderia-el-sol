import { describe, it, expect } from 'vitest';
import { mensajeCorteWhatsapp, enlaceCorteWhatsapp } from './mensajeCorte';

const corte = (extra = {}) => ({
  abierta_at: '2026-10-04T15:00:00Z', cerrada_at: '2026-10-04T23:00:00Z',
  usuario_apertura: 'Ana', usuario_cierre: 'Ana', monto_inicial: 500, ventas: 1000,
  ventas_desglose: { total: 1000, efectivo: 800, transferencia: 200, tarjeta: 0 },
  ingresos: { lavadoras_medianas: 600, secadoras: 300, por_encargo: 0, productos: 100 },
  entradas: 0, salidas: 100, esperado: 1200, contado: 1200, diferencia: 0,
  caja_final: 500, sobre: 700, spe_debe: 0, notas_apertura: '', notas_cierre: '',
  movimientos: [{ tipo: 'salida', concepto: 'Garrafón', monto: 100, usuario: 'Ana', created_at: '2026-10-04T18:00:00Z' }],
  ...extra,
});

describe('mensajeCorteWhatsapp', () => {
  it('va en el orden del corte: ingresos, egresos, desglose esperado y luego el conteo', () => {
    const m = mensajeCorteWhatsapp(corte({ ventas_desglose: { total: 1000, efectivo: 1000, transferencia: 0, tarjeta: 0 } }), 'Retiro');
    const pos = ['*INGRESOS*', '_Cómo se cobró_', '*EGRESOS*', '*DESGLOSE ESPERADO*', 'Efectivo contado', 'Sobre:', '*ENTRADAS Y GASTOS*']
      .map((t) => m.indexOf(t));
    expect(pos.every((p) => p >= 0)).toBe(true);
    expect([...pos].sort((a, b) => a - b)).toEqual(pos);
    expect(m).toContain('*Total ingresos: $1,500.00*\n\n_Cómo se cobró_\nEfectivo: $1,000.00');
    expect(m).toContain('*DESGLOSE ESPERADO*\nIngresos: $1,500.00\nEgresos: −$100.00\n--------------------\n*Esperado en caja: $1,400.00*');
  });

  it('lleva cifras, ingresos por concepto, cómo se cobró, egresos y gastos', () => {
    const m = mensajeCorteWhatsapp(corte(), 'Retiro');
    expect(m.split('\n')[0]).toBe('*Corte del día · Retiro*');
    expect(m).toContain('Turno de Ana');
    expect(m).toContain('*Esperado en caja: $1,200.00*');
    expect(m).toContain('\n✅ *Cuadra*\n');
    expect(m).toContain('Sobre: *$700.00*');
    expect(m).toContain('*INGRESOS*');
    expect(m).toContain('Lav. Medianas: $600.00');
    expect(m).toContain('*Total vendido: $1,000.00*');
    expect(m).toContain('Transferencia: $200.00');
    expect(m).toContain('*Total en efectivo: $1,300.00*');
    expect(m).toContain('Gastos: −$100.00\n--------------------\n*Total egresos: $100.00*');
    expect(m).toContain('--------------------\n*Total en efectivo: $1,300.00*');
    expect(m).toContain('Garrafón (Gasto · Ana): −$100.00');
    expect(m).toContain('Cerró: Ana');
  });

  it('dice si falta o sobra y lleva las notas', () => {
    expect(mensajeCorteWhatsapp(corte({ diferencia: -20 }))).toContain('\n🔴 *Faltante −$20.00*');
    expect(mensajeCorteWhatsapp(corte({ diferencia: 15.5 }))).toContain('\n🟢 *Sobrante +$15.50*');
    expect(mensajeCorteWhatsapp(corte({ notas_cierre: 'Se fue la luz' }))).toContain('“Se fue la luz”');
  });

  it('sin movimientos no pone la sección de entradas y gastos', () => {
    expect(mensajeCorteWhatsapp(corte({ movimientos: [] }))).not.toContain('ENTRADAS Y GASTOS');
  });
});

describe('enlaceCorteWhatsapp', () => {
  it('abre el chat del número con lada de México y el texto codificado', () => {
    const url = enlaceCorteWhatsapp('33 1234 5678', corte(), 'Retiro');
    expect(url.startsWith('https://api.whatsapp.com/send?phone=523312345678&text=')).toBe(true);
    expect(decodeURIComponent(url.split('&text=')[1])).toContain('Corte del día · Retiro');
  });
});

describe('enlaceCorteWhatsapp con emojis', () => {
  it('los emojis van codificados completos', () => {
    const url = enlaceCorteWhatsapp('3312345678', corte(), 'Retiro');
    expect(url).toContain(encodeURIComponent('✅'));
    expect(decodeURIComponent(url.split('&text=')[1])).toContain('✅ *Cuadra*');
  });
});
