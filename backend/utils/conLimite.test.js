import { describe, it, expect } from 'vitest';
import { conLimite } from './conLimite.js';

const tarda = (ms, valor) => new Promise((r) => setTimeout(() => r(valor), ms));

describe('conLimite', () => {
  it('da el valor si llega a tiempo', async () => {
    expect(await conLimite(tarda(5, 'ok'), 200, null)).toEqual({ valor: 'ok', aTiempo: true });
  });

  it('da el valor por defecto si tarda más', async () => {
    expect(await conLimite(tarda(200, 'tarde'), 10, null)).toEqual({ valor: null, aTiempo: false });
  });

  it('pasa el error si falla a tiempo', async () => {
    await expect(conLimite(Promise.reject(new Error('x')), 200, null)).rejects.toThrow('x');
  });

  it('ignora el error si llega después del límite', async () => {
    const tardeConError = new Promise((_, rej) => setTimeout(() => rej(new Error('tarde')), 30));
    expect(await conLimite(tardeConError, 5, 'def')).toEqual({ valor: 'def', aTiempo: false });
    await tarda(50);
  });
});
