import { describe, it, expect } from 'vitest';
import { mensajeCorteWhatsapp, enlaceCorteWhatsapp } from './mensajeCorte';

const corte = (extra = {}) => ({
  abierta_at: '2026-10-04T15:00:00Z', cerrada_at: '2026-10-04T23:00:00Z',
  usuario_apertura: 'Ana', monto_inicial: 500, ventas: 1000,
  ventas_desglose: { total: 1000, efectivo: 800, transferencia: 200, tarjeta: 0 },
  entradas: 0, salidas: 100, esperado: 1200, contado: 1200, diferencia: 0,
  caja_final: 500, sobre: 700, notas_cierre: '', ...extra,
});

describe('mensajeCorteWhatsapp', () => {
  it('lleva la sucursal, el turno, las ventas por forma de pago y el reparto', () => {
    const m = mensajeCorteWhatsapp(corte(), 'Retiro');
    expect(m.split('\n')[0]).toBe('*Corte de caja · Retiro*');
    expect(m).toContain('Turno de Ana');
    expect(m).toContain('Efectivo: $800.00');
    expect(m).toContain('Transferencia: $200.00');
    expect(m).not.toContain('Tarjeta');
    expect(m).not.toContain('Entradas');
    expect(m).toContain('Gastos: $100.00');
    expect(m).toContain('*Cuadra*');
    expect(m).toContain('Caja final: $500.00');
    expect(m).toContain('*Sobre: $700.00*');
  });

  it('dice si faltan o sobran y agrega la nota de cierre', () => {
    expect(mensajeCorteWhatsapp(corte({ diferencia: -20 }))).toContain('*Faltan $20.00*');
    expect(mensajeCorteWhatsapp(corte({ diferencia: 15.5 }))).toContain('*Sobran $15.50*');
    expect(mensajeCorteWhatsapp(corte({ notas_cierre: 'Se fue la luz' }))).toContain('Nota: Se fue la luz');
  });
});

describe('enlaceCorteWhatsapp', () => {
  it('abre el chat del número con lada de México y el texto codificado', () => {
    const url = enlaceCorteWhatsapp('33 1234 5678', corte(), 'Retiro');
    expect(url.startsWith('https://wa.me/523312345678?text=')).toBe(true);
    expect(decodeURIComponent(url.split('?text=')[1])).toContain('Corte de caja · Retiro');
  });
});
