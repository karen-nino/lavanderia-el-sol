/**
 * Teléfono del corte: solo dígitos, 10 (México) o 12 con el 52 al frente; se
 * guarda en 10. Vacío = sin teléfono.
 * @returns {{ valor?: string|null, error?: string }}
 */
export function leerTelefonoCorte(telefono) {
  const digitos = String(telefono ?? '').replace(/\D/g, '');
  if (!digitos) return { valor: null };
  const diez = digitos.length === 12 && digitos.startsWith('52') ? digitos.slice(2) : digitos;
  if (diez.length !== 10) return { error: 'El teléfono debe tener 10 dígitos.' };
  return { valor: diez };
}
