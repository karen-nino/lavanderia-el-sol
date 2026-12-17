/**
 * Espera una promesa hasta `ms` milisegundos. Si tarda más, resuelve con
 * `porDefecto` y la promesa sigue sola (su error, si lo hay, se ignora).
 * @template T
 * @param {Promise<T>} promesa
 * @param {number} ms
 * @param {T} porDefecto
 * @returns {Promise<{ valor: T, aTiempo: boolean }>}
 */
export function conLimite(promesa, ms, porDefecto) {
  let reloj;
  const limite = new Promise((resolve) => {
    reloj = setTimeout(() => resolve({ valor: porDefecto, aTiempo: false }), ms);
  });
  const aTiempo = promesa.then((valor) => ({ valor, aTiempo: true }));
  /* Si gana el reloj y la promesa falla después, que no quede un rechazo suelto. */
  aTiempo.catch(() => {});
  return Promise.race([aTiempo, limite]).finally(() => clearTimeout(reloj));
}
