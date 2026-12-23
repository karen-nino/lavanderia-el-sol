// "Reintentar fichas" (admin): manda por el Sonoff las fichas que no entraron
// cuando eWeLink no contestó (caso S4 de Retiro, nota 0813, 2026-12-23). Con el
// driver simulado las fichas siempre entran; las pendientes se siembran a mano.
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { pool, limpiarBase, seedSucursal, seedUsuario, auth, autoservicioLavando } from '../helpers.js';

let admin;
beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
  admin = await seedUsuario({ rol: 'admin', sucursal: 'centro' });
});

/** Máquina corriendo desde hace 5 min con `pendientes` fichas que no entraron. */
async function conFichasPendientes({ pendientes = 2, sinArrancar = true } = {}) {
  const { notaId, lavadoraId } = await autoservicioLavando({ token: admin.token });
  await pool.query(
    `UPDATE maquinas
        SET device_id = 'sonoff-prueba', en_uso_desde = NOW() - interval '5 minutes',
            fichas_para_uso = NOW() - interval '5 minutes',
            sonoff_estado = 'error', sonoff_motivo = 'fichas_incompletas', sonoff_detalle = 'Solo entraron 0 de 2',
            fichas_pendientes = $2, fichas_pendientes_arranque = $3,
            fichas_pendientes_para = NOW() - interval '5 minutes'
      WHERE id = $1`,
    [lavadoraId, pendientes, sinArrancar]
  );
  await pool.query(
    `UPDATE nota_cargas nc SET lavadora_iniciada_at = m.en_uso_desde
       FROM maquinas m WHERE m.id = $1 AND nc.nota_id = $2 AND nc.lavadora_id = $1`,
    [lavadoraId, notaId]
  );
  const { rows: [antes] } = await pool.query('SELECT en_uso_desde FROM maquinas WHERE id = $1', [lavadoraId]);
  return { notaId, maquinaId: lavadoraId, desdeAntes: new Date(antes.en_uso_desde) };
}

const reintentar = (id, token = admin.token) =>
  request(app).post(`/api/maquinas/${id}/reintentar-fichas`).set(auth(token)).send({});

describe('POST /maquinas/:id/reintentar-fichas', () => {
  it('manda las que faltaban, quita el error y, si no había arrancado, el cronómetro empieza ahí', async () => {
    const { notaId, maquinaId, desdeAntes } = await conFichasPendientes();
    const res = await reintentar(maquinaId).expect(200);
    expect(res.body.message).toMatch(/Entraron las 2 fichas/);

    const { rows: [m] } = await pool.query('SELECT * FROM maquinas WHERE id = $1', [maquinaId]);
    expect(m.fichas_pendientes).toBe(0);
    expect(m.fichas_pendientes_arranque).toBe(false);
    expect(m.sonoff_motivo).toBe('fichas_incompletas'); // con el driver simulado no se marca 'enlazada'
    const desde = new Date(m.en_uso_desde);
    expect(desde.getTime()).toBeGreaterThan(desdeAntes.getTime() + 60_000);
    // Lo que apuntaba al arranque viejo se recorre con él: no se vuelven a meter las fichas.
    // fichas_para_uso es TIMESTAMP sin zona: se compara en la base, como lo hace el sistema.
    const { rows: [cmp] } = await pool.query(
      'SELECT fichas_para_uso = en_uso_desde AS igual, fichas_pendientes_para = en_uso_desde AS para FROM maquinas WHERE id = $1',
      [maquinaId]);
    expect(cmp.igual).toBe(true);
    expect(cmp.para).toBe(true);
    const { rows: [c] } = await pool.query('SELECT lavadora_iniciada_at FROM nota_cargas WHERE nota_id = $1', [notaId]);
    expect(new Date(c.lavadora_iniciada_at).getTime()).toBe(desde.getTime());

    // Ya no hay nada que reintentar: un segundo clic no manda otra vez.
    await reintentar(maquinaId).expect(409);
  });

  it('si la máquina ya corría (fallaron solo las de Más fichas), el cronómetro no se mueve', async () => {
    const { maquinaId, desdeAntes } = await conFichasPendientes({ pendientes: 1, sinArrancar: false });
    await reintentar(maquinaId).expect(200);
    const { rows: [m] } = await pool.query('SELECT en_uso_desde, fichas_pendientes FROM maquinas WHERE id = $1', [maquinaId]);
    expect(new Date(m.en_uso_desde).getTime()).toBe(desdeAntes.getTime());
    expect(m.fichas_pendientes).toBe(0);
  });

  it('las pendientes de otra vuelta no cuentan', async () => {
    const { maquinaId } = await conFichasPendientes();
    await pool.query("UPDATE maquinas SET fichas_pendientes_para = NOW() - interval '2 hours' WHERE id = $1", [maquinaId]);
    await reintentar(maquinaId).expect(409);
  });

  it('solo el admin', async () => {
    const { maquinaId } = await conFichasPendientes();
    const op = await seedUsuario({ rol: 'operador', sucursal: 'centro' });
    await reintentar(maquinaId, op.token).expect(403);
    const { rows: [m] } = await pool.query('SELECT fichas_pendientes FROM maquinas WHERE id = $1', [maquinaId]);
    expect(m.fichas_pendientes).toBe(2);
  });
});
