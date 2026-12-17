import { describe, it, expect } from 'vitest';
import { leerTelefonoCorte } from './telefonoCorte.js';

describe('leerTelefonoCorte', () => {
  it('guarda 10 dígitos aunque llegue con guiones, espacios o el 52', () => {
    expect(leerTelefonoCorte('33-1234-5678')).toEqual({ valor: '3312345678' });
    expect(leerTelefonoCorte('+52 33 1234 5678')).toEqual({ valor: '3312345678' });
  });

  it('vacío quita el teléfono', () => {
    expect(leerTelefonoCorte('')).toEqual({ valor: null });
    expect(leerTelefonoCorte(null)).toEqual({ valor: null });
  });

  it('rechaza lo que no son 10 dígitos', () => {
    expect(leerTelefonoCorte('331234').error).toBeTruthy();
    expect(leerTelefonoCorte('331234567890').error).toBeTruthy();
  });
});
