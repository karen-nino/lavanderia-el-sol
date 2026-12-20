import { describe, it, expect } from 'vitest';
import { problemaContrasena } from './contrasena';

/* Las reglas a fondo se prueban en el gemelo backend/utils/contrasena.test.js. */
describe('problemaContrasena', () => {
  it('rechaza las fáciles y acepta las razonables', () => {
    expect(problemaContrasena('12345')).toMatch(/6 caracteres/);
    expect(problemaContrasena('123456')).toMatch(/muy fácil/);
    expect(problemaContrasena('qwerty123')).toMatch(/común/);
    expect(problemaContrasena('ana2024', ['Ana', 'López'])).toMatch(/nombre/);
    expect(problemaContrasena('tina4821', ['Ana', 'López'])).toBeNull();
  });
});
