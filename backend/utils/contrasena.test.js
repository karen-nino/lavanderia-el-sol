import { describe, it, expect } from 'vitest';
import { problemaContrasena } from './contrasena.js';

describe('problemaContrasena', () => {
  it('rechaza las cortas', () => {
    expect(problemaContrasena('abc')).toMatch(/6 caracteres/);
    expect(problemaContrasena('')).toMatch(/6 caracteres/);
  });

  it.each(['123456', '654321', '1234567890', '567890', 'abcdef', 'ABCDEFG', '111111', 'aaaaaa', '121212', '123123', 'abcabc', '11223344', 'aabbcc', '!!!!!!', 'a.b.c.d.e.f', '123456a', 'a123456', 'ab123456'])(
    'rechaza seguidas o repetidas: %s', (p) => {
      expect(problemaContrasena(p)).toMatch(/muy fácil/);
    });

  it.each(['password', 'Contraseña', 'qwerty', 'qwerty123', 'admin123', 'abc123', 'hola123', 'mexico86', 'Lavandería1', 'teamo', '112233', '159753', 'clave123', 'password!', 'pass1234', 'abc1234!', 'sol#12', '!@#$%^'])(
    'rechaza las comunes: %s', (p) => {
      expect(problemaContrasena(p)).not.toBeNull();
    });

  it('rechaza el nombre de la persona, solo o con números', () => {
    expect(problemaContrasena('Rebeca', ['Rebeca', 'Ruiz'])).toMatch(/nombre/);
    expect(problemaContrasena('rebeca2024', ['Rebeca', 'Ruiz'])).toMatch(/nombre/);
    expect(problemaContrasena('RebecaRuiz', ['Rebeca', 'Ruiz'])).toMatch(/nombre/);
    expect(problemaContrasena('ruiz123', ['Rebeca', 'Ruiz'])).toMatch(/nombre/);
    expect(problemaContrasena('ruizrebeca', ['Rebeca', 'Ruiz'])).toMatch(/nombre/);
    expect(problemaContrasena('rebeca.ruiz', ['Rebeca', 'Ruiz'])).toMatch(/nombre/);
  });

  it.each(['secret123', 'nueva123', 'tina4821', '482917', 'Sol#Lava7', 'girasol88', 'perro-azul', 'ab4821', 'aa4821', 'Prueba1234', 'amor1985', 'hola2024', 'sol#2024', 'lavanderia2026'])(
    'acepta las razonables: %s', (p) => {
      expect(problemaContrasena(p, ['Rebeca', 'Ruiz'])).toBeNull();
    });
});
