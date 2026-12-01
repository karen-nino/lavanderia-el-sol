// Quitar una carga (DELETE /notas/:id/cargas/:cargaId): la que nunca arrancó, o
// (solo admin) la que ya corrió con la máquina parada.
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { pool, limpiarBase, seedSucursal, seedUsuario, seedMaquina, seedAjustes, auth } from '../helpers.js';

let admin;
beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
  // Admin Main: Relavar y Más secado son solo suyos por ahora.
  admin = await seedUsuario({ rol: 'admin_main', sucursal: 'centro' });
  await seedAjustes({ tiempo_carga_mediana: 30, tiempo_carga_jumbo: 45, tiempo_carga_secadora: 40 });
});
const api = (m, url, body) => request(app)[m](url).set(auth(admin.token)).send(body);
const estado = async (id) => (await pool.query('SELECT estado FROM maquinas WHERE id = $1', [id])).rows[0].estado;

async function notaAuto(cargas = 1, tipo_servicio = 'AUTOSERVICIO') {
  const n = await api('post', '/api/notas', {
    tipo_servicio, tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
    cargas: Array.from({ length: cargas }, () => ({ lavadora_tipo: 'mediana' })),
  });
  expect(n.status).toBe(201);
  return n.body;
}
const asignar = (nota, carga, maq) => api('patch', `/api/notas/${nota.id}/asignar-carga-maquina`,
  { carga_id: carga.id, slot: 'lavadora', maquina_id: maq }).expect(200);

describe('quitar una carga', () => {
  it('no suelta la lavadora que OTRA nota está usando', async () => {
    const l1 = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const a = await notaAuto(2);
    await asignar(a, a.cargas[1], l1);            // A la tiene asignada, sin arrancar
    const b = await notaAuto(1);
    await asignar(b, b.cargas[0], l1);
    await api('patch', `/api/notas/${b.id}/activar-pendientes`, { maquina_id: l1 }).expect(200);
    expect(await estado(l1)).toBe('en_uso');      // B la está usando

    await api('delete', `/api/notas/${a.id}/cargas/${a.cargas[1].id}`).expect(200);
    expect(await estado(l1)).toBe('en_uso');
  });

  it('sí apaga la que ESTA nota encendió y no arrancó', async () => {
    process.env.MAQUINAS_CRONOMETRO = 'off';
    try {
      const l1 = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana', tamano: 'mediana' });
      const a = await notaAuto(2);
      await asignar(a, a.cargas[1], l1);
      await api('patch', `/api/notas/${a.id}/encender-maquina`, { maquina_id: l1 }).expect(200);
      expect(await estado(l1)).toBe('en_uso');
      await api('delete', `/api/notas/${a.id}/cargas/${a.cargas[1].id}`).expect(200);
      expect(await estado(l1)).toBe('disponible');
    } finally { delete process.env.MAQUINAS_CRONOMETRO; }
  });

  it('no se quita una carga que ya lavó y espera su relavado', async () => {
    const l1 = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana', tamano: 'mediana' });
    // Relavado solo hay en Por Encargo.
    const a = await notaAuto(2, 'POR_ENCARGO');
    const c = a.cargas[0];
    await asignar(a, c, l1);
    await api('patch', `/api/notas/${a.id}/activar-pendientes`, { maquina_id: l1 }).expect(200);
    await api('patch', `/api/notas/${a.id}/terminar-lavado-final`, { lavadora_id: l1 }).expect(200);
    await api('patch', `/api/notas/${a.id}/asignar-maquina`, { maquina_ids: [l1], carga_id: c.id, cobrar: false }).expect(200);

    const empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro' });
    const res = await request(app).delete(`/api/notas/${a.id}/cargas/${c.id}`).set(auth(empleado.token));
    expect(res.status).toBe(409);
  });

  it('el admin sí quita una carga que ya corrió (activada por error) y renumera', async () => {
    const [l1, l2, l3] = await Promise.all(['L1', 'L2', 'L3'].map(nombre =>
      seedMaquina({ nombre, tipo: 'lavadora_mediana', tamano: 'mediana' })));
    const a = await notaAuto(3);
    await asignar(a, a.cargas[0], l1);
    await asignar(a, a.cargas[1], l2);
    await asignar(a, a.cargas[2], l3);
    await api('patch', `/api/notas/${a.id}/activar-pendientes`, { maquina_id: l2 }).expect(200);

    /* En marcha: primero hay que finalizarla. */
    expect((await api('delete', `/api/notas/${a.id}/cargas/${a.cargas[1].id}`)).status).toBe(409);

    await api('patch', `/api/notas/${a.id}/terminar-lavado-final`, { lavadora_id: l2 }).expect(200);
    const antes = Number((await pool.query('SELECT precio_total FROM notas WHERE id = $1', [a.id])).rows[0].precio_total);
    const precio = Number((await pool.query('SELECT precio_lavadora FROM nota_cargas WHERE id = $1', [a.cargas[1].id])).rows[0].precio_lavadora);
    const res = await api('delete', `/api/notas/${a.id}/cargas/${a.cargas[1].id}`);
    expect(res.status).toBe(200);
    expect(Number(res.body.precio_total)).toBe(antes - precio);
    expect(await estado(l2)).toBe('disponible');
    const { rows } = await pool.query('SELECT id, orden FROM nota_cargas WHERE nota_id = $1 ORDER BY orden', [a.id]);
    expect(rows.map(r => [r.id, r.orden])).toEqual([[a.cargas[0].id, 1], [a.cargas[2].id, 2]]);
  });

  it('el admin quita la carga cuyo ciclo se detuvo desde Máquinas (sin Finalizar)', async () => {
    const [l1, l2] = await Promise.all(['L1', 'L2'].map(nombre =>
      seedMaquina({ nombre, tipo: 'lavadora_mediana', tamano: 'mediana' })));
    const a = await notaAuto(2);
    await asignar(a, a.cargas[0], l1);
    await asignar(a, a.cargas[1], l2);
    await api('patch', `/api/notas/${a.id}/activar-pendientes`, { maquina_id: l2 }).expect(200);
    await api('patch', `/api/maquinas/${l2}/detener-ciclo`).expect(200);
    expect(await estado(l2)).toBe('disponible');

    await api('delete', `/api/notas/${a.id}/cargas/${a.cargas[1].id}`).expect(200);
    expect(await estado(l2)).toBe('disponible');
  });

  it('cancelar la nota apaga en el acto la que encendió y no arrancó', async () => {
    process.env.MAQUINAS_CRONOMETRO = 'off';
    try {
      const l1 = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana', tamano: 'mediana' });
      const a = await notaAuto(1);
      await asignar(a, a.cargas[0], l1);
      await api('patch', `/api/notas/${a.id}/encender-maquina`, { maquina_id: l1 }).expect(200);
      expect(await estado(l1)).toBe('en_uso');
      await api('patch', `/api/notas/${a.id}/estado`, { estado: 'CANCELADA' }).expect(200);
      const { rows } = await pool.query(
        'SELECT estado, encendida_para_nota_id FROM maquinas WHERE id = $1', [l1]);
      expect(rows[0]).toEqual({ estado: 'disponible', encendida_para_nota_id: null });
    } finally { delete process.env.MAQUINAS_CRONOMETRO; }
  });
});
