/*
 * Reglas para contraseñas NUEVAS (alta o cambio). El login no las aplica: las
 * contraseñas que ya existían siguen entrando aunque sean fáciles.
 * Gemelo en frontend/src/lib/contrasena.js: si cambias uno, cambia el otro.
 */

export const LARGO_MINIMO = 6;

/* Contraseñas (o su parte de letras) que se adivinan al primer intento. */
const COMUNES = new Set([
  'password', 'passw0rd', 'contrasena', 'contrasenia', 'clave', 'secreto',
  'admin', 'administrador', 'usuario', 'user', 'root', 'login', 'acceso',
  'qwerty', 'qwertz', 'qwertyuiop', 'asdf', 'asdfgh', 'asdfghjkl', 'zxcvbn', 'zxcvbnm',
  'qazwsx', 'qweasd', 'qweasdzxc', '1q2w3e', '1q2w3e4r', '1q2w3e4r5t', 'q1w2e3r4',
  'lavanderia', 'lavanderiaelsol', 'elsol', 'sol', 'lavar', 'empleado',
  'hola', 'holamundo', 'teamo', 'iloveyou', 'amor', 'mexico', 'dios',
  '112233', '111222', '123321', '123654', '654123', '147258', '147258369',
  '159753', '159357', '741852', '741852963', '789456', '789456123', '963852',
  '102030', '010203', '123qwe', 'qwe123', '123abc',
]);

/** Minúsculas, sin acentos ni espacios. */
const normalizar = (s) => String(s ?? '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/\s+/g, '');

/** ¿Todo seguido hacia arriba o hacia abajo? ("123456", "654321", "abcdef", "7890"). */
const esSecuencia = (s) => {
  if (s.length < 3) return false;
  const soloDigitos = /^\d+$/.test(s);
  if (!soloDigitos && !/^[a-z]+$/.test(s)) return false;
  const paso = (a, b) => {
    const d = b.charCodeAt(0) - a.charCodeAt(0);
    /* En dígitos se vale dar la vuelta: 8-9-0-1. */
    if (soloDigitos && Math.abs(d) === 9) return d > 0 ? -1 : 1;
    return d;
  };
  const primero = paso(s[0], s[1]);
  if (primero !== 1 && primero !== -1) return false;
  for (let i = 2; i < s.length; i++) if (paso(s[i - 1], s[i]) !== primero) return false;
  return true;
};

/** ¿Un bloque corto repetido? ("111111", "121212", "abcabc"). */
const esRepeticion = (s) => /^(.{1,3})\1+$/.test(s);

/** ¿Trozo sin chiste: vacío, común, seguido o repetido? */
const esTrivial = (s) => s === '' || COMUNES.has(s) || esSecuencia(s) || esRepeticion(s);

/**
 * Revisa una contraseña nueva. Devuelve el mensaje de error, o null si sirve.
 * `nombres` son el nombre y apellido de la persona, para no aceptarlos.
 */
export function problemaContrasena(password, nombres = []) {
  const crudo = String(password ?? '');
  if (crudo.length < LARGO_MINIMO) {
    return `La contraseña debe tener al menos ${LARGO_MINIMO} caracteres.`;
  }
  const p = normalizar(crudo);
  if (esSecuencia(p) || esRepeticion(p)) {
    return 'Esa contraseña es muy fácil (números o letras seguidos o repetidos, como 123456 o 111111). Elige otra.';
  }

  const propios = nombres.map(normalizar).filter((n) => n.length >= 3);
  if (propios.length > 1) propios.push(propios.join(''));

  /* Letras al principio y números al final: "hola123", "juan2024", "admin1". */
  const [, letras, numeros] = p.match(/^(.*?)(\d*)$/);
  const numerosFaciles = numeros === '' || numeros.length <= 4 || esTrivial(numeros);
  if (letras && numerosFaciles && propios.includes(letras)) {
    return 'No uses tu nombre como contraseña. Elige otra.';
  }
  if (COMUNES.has(p) || (letras && numerosFaciles && esTrivial(letras))) {
    return 'Esa contraseña es muy común y fácil de adivinar. Elige otra.';
  }
  return null;
}
