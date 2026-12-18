import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { pool, limpiarBase, seedSucursal, seedUsuario, seedMaquina, seedAjustes, auth } from '../helpers.js';

let admin;
const api = (m, url, body) => request(app)[m](url).set(auth(admin.token)).send(body ?? {});

beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
  await seedAjustes();
  admin = await seedUsuario({ rol: 'admin', sucursal: 'centro' });
  await api('post', '/api/caja/abrir', { monto_inicial: 0 }).expect(201);
});

/* Antes la nota seguía PAGADA con el total nuevo: el secado nunca se pedía. */
describe('terminar-lavado en una nota ya cobrada', () => {
  it('el secado que sube el total se cobra aparte y lo cobrado queda como abono', async () => {
    const l1 = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana' });
    const n = await api('post', '/api/notas', {
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    }).expect(201);
    const id = n.body.id;
    await api('patch', `/api/notas/${id}/asignar-carga-maquina`,
      { carga_id: n.body.cargas[0].id, slot: 'lavadora', maquina_id: l1 }).expect(200);
    await api('patch', `/api/notas/${id}/activar-pendientes`, { maquina_id: l1 }).expect(200);
    await api('patch', `/api/notas/${id}/estado-pago`, { estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);
    const { rows: [antes] } = await pool.query('SELECT precio_total FROM notas WHERE id = $1', [id]);

    const s1 = await seedMaquina({ nombre: 'S1', tipo: 'secadora', tamano: 'mediana' });
    await api('patch', `/api/notas/${id}/terminar-lavado`, { lavadora_id: l1, secadora_id: s1 }).expect(200);

    const { rows: [despues] } = await pool.query('SELECT estado, estado_pago, precio_total FROM notas WHERE id = $1', [id]);
    expect(Number(despues.precio_total)).toBeGreaterThan(Number(antes.precio_total));
    expect(despues.estado).toBe('SECANDO');
    expect(despues.estado_pago).toBe('PENDIENTE');
    const { rows: abonos } = await pool.query(
      'SELECT monto FROM nota_abonos WHERE nota_id = $1 AND revertido_at IS NULL', [id]
    );
    expect(abonos.map(a => Number(a.monto))).toEqual([Number(antes.precio_total)]);
  });
});
