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
  '102030', '010203', '123qwe', 'qwe123', '123abc', 'pass', 'pase', '!@#$%^', '!@#$%^&*',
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

/** ¿Cada carácter doble y lo que queda es seguido o repetido? ("112233", "aabbcc"). */
const esDoblada = (s) => {
  if (s.length < 4 || s.length % 2 || !/^((.)\2)+$/.test(s)) return false;
  const mitad = s.replace(/(.)\1/g, '$1');
  return esSecuencia(mitad) || esRepeticion(mitad);
};

/** ¿Seguida, repetida o doblada? */
const esFacil = (s) => esSecuencia(s) || esRepeticion(s) || esDoblada(s);

const MENSAJE_FACIL = 'Esa contraseña es muy fácil (números o letras seguidos o repetidos, como 123456 o 111111). Elige otra.';

/**
 * Revisa una contraseña nueva. Devuelve el mensaje de error, o null si sirve.
 * `nombres` son el nombre y apellido de la persona, para no aceptarlos.
 */
export function problemaContrasena(password, nombres = []) {
  const crudo = String(password ?? '');
  if (crudo.length < LARGO_MINIMO) {
    return `La contraseña debe tener al menos ${LARGO_MINIMO} caracteres.`;
  }
  /* Los símbolos no cuentan: "password!" y "rebeca.ruiz" son tan fáciles como sin ellos. */
  const completa = normalizar(crudo);
  const p = completa.replace(/[^a-z0-9]/g, '');
  if (esFacil(completa) || esFacil(p)) return MENSAJE_FACIL;
  if (COMUNES.has(p) || COMUNES.has(completa)) return 'Esa contraseña es muy común y fácil de adivinar. Elige otra.';

  /* Lo demás solo aplica a un trozo de letras y uno de números, en cualquier orden. */
  const letrasNumeros = p.match(/^([a-z]+)(\d*)$/);
  const numerosLetras = p.match(/^(\d+)([a-z]+)$/);
  if (!letrasNumeros && !numerosLetras) return null;
  const [letras, numeros] = letrasNumeros
    ? [letrasNumeros[1], letrasNumeros[2]]
    : [numerosLetras[2], numerosLetras[1]];

  const propios = nombres.map((n) => normalizar(n).replace(/[^a-z0-9]/g, '')).filter((n) => n.length >= 3);
  if (propios.length === 2) propios.push(propios[0] + propios[1], propios[1] + propios[0]);

  /* El nombre con un año o cualquier cosa corta sigue siendo fácil: "juan1985". */
  if (propios.includes(letras) && (numeros.length <= 4 || esFacil(numeros))) {
    return 'No uses tu nombre como contraseña. Elige otra.';
  }
  /* Una palabra común sí vale con números sin patrón ("amor1985"), no con 1-2 ni seguidos ("hola123"). */
  const numerosFaciles = numeros.length <= 2 || esFacil(numeros);
  const letrasFaciles = COMUNES.has(letras) || (letras.length >= 3 && esFacil(letras));
  if (numerosFaciles && letrasFaciles) {
    return 'Esa contraseña es muy común y fácil de adivinar. Elige otra.';
  }
  /* Una o dos letras pegadas a números seguidos: "123456a", "a123456". */
  if (letras.length <= 2 && esFacil(numeros)) return MENSAJE_FACIL;
  return null;
}
