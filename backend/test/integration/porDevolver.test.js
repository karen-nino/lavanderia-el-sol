import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { pool, limpiarBase, seedSucursal, seedUsuario, seedMaquina, seedAjustes, seedProducto, auth } from '../helpers.js';

let admin;
let jabon;
const api = (m, url, body) => request(app)[m](url).set(auth(admin.token)).send(body ?? {});
const nota = async (id) => (await pool.query(
  `SELECT estado_pago, precio_total::float AS total, por_devolver::float AS por_devolver,
          (SELECT COALESCE(SUM(monto), 0)::float FROM nota_abonos a
            WHERE a.nota_id = n.id AND a.revertido_at IS NULL) AS abonado
     FROM notas n WHERE id = $1`, [id]
)).rows[0];
const ventasCaja = async () => (await api('get', '/api/caja/actual')).body.totales.ventas_desglose.total;

beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
  await seedAjustes();
  admin = await seedUsuario({ rol: 'admin', sucursal: 'centro' });
  jabon = await seedProducto({ nombre: 'Jabón', precio_unitario: 10, precio_botella: 10, stock_actual: 40 });
  await api('post', '/api/caja/abrir', { monto_inicial: 0 }).expect(201);
});

/** Autoservicio de $70 con un jabón de $10, cobrado: $80. */
async function cobradaEn80() {
  const l1 = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana' });
  const n = await api('post', '/api/notas', {
    tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
    cargas: [{ lavadora_tipo: 'mediana' }],
  }).expect(201);
  const id = n.body.id;
  await api('patch', `/api/notas/${id}/asignar-carga-maquina`,
    { carga_id: n.body.cargas[0].id, slot: 'lavadora', maquina_id: l1 }).expect(200);
  await api('patch', `/api/notas/${id}/activar-pendientes`, { maquina_id: l1 }).expect(200);
  await api('post', `/api/notas/${id}/productos`, { producto_id: jabon, cantidad: 1 }).expect(201);
  await api('patch', `/api/notas/${id}/estado-pago`, { estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);
  expect(await nota(id)).toMatchObject({ estado_pago: 'PAGADO', total: 80 });
  return id;
}
const quitarJabon = (id) => api('delete', `/api/notas/${id}/productos/${jabon}`).expect(204);
const agregarJabon = (id, cantidad = 1) =>
  api('post', `/api/notas/${id}/productos`, { producto_id: jabon, cantidad }).expect(201);

describe('nota cobrada que baja de total', () => {
  it('sigue pagada por el total nuevo, la diferencia queda por devolver y el corte la cuenta', async () => {
    const id = await cobradaEn80();
    await quitarJabon(id);
    expect(await nota(id)).toMatchObject({ estado_pago: 'PAGADO', total: 70, por_devolver: 10 });
    expect(await ventasCaja()).toBe(70);
    const { rows } = await pool.query("SELECT mensaje FROM notificaciones WHERE tipo = 'por_devolver'");
    expect(rows[0].mensaje).toContain('devuélvele $10.00');
  });

  it('se suma si vuelve a bajar', async () => {
    const id = await cobradaEn80();
    await api('patch', `/api/notas/${id}/ajuste`, { ajuste: -5, motivo: 'x' }).expect(200);
    await quitarJabon(id);
    expect(await nota(id)).toMatchObject({ estado_pago: 'PAGADO', total: 65, por_devolver: 15 });
  });

  it('si el total vuelve antes de devolver, se borra y sigue pagada', async () => {
    const id = await cobradaEn80();
    await quitarJabon(id);
    await agregarJabon(id);
    expect(await nota(id)).toMatchObject({ estado_pago: 'PAGADO', total: 80, por_devolver: null, abonado: 0 });
    expect(await ventasCaja()).toBe(80);
  });

  it('si sube más, lo pagado queda como abono y solo se debe la diferencia', async () => {
    const id = await cobradaEn80();
    await quitarJabon(id);
    await agregarJabon(id, 2);
    expect(await nota(id)).toMatchObject({ estado_pago: 'PENDIENTE', total: 90, por_devolver: null, abonado: 80 });
    expect(await ventasCaja()).toBe(80);
  });

  it('"Ya lo devolví" lo borra y deja aviso', async () => {
    const id = await cobradaEn80();
    await quitarJabon(id);
    await api('patch', `/api/notas/${id}/devuelto`).expect(200);
    expect(await nota(id)).toMatchObject({ estado_pago: 'PAGADO', total: 70, por_devolver: null });
    const { rows } = await pool.query("SELECT mensaje FROM notificaciones WHERE tipo = 'devuelto'");
    expect(rows[0].mensaje).toContain('$10.00');
  });

  it('revertir el pago lo borra', async () => {
    const id = await cobradaEn80();
    await quitarJabon(id);
    await api('patch', `/api/notas/${id}/estado-pago`, { estado_pago: 'PENDIENTE', motivo: 'Error' }).expect(200);
    expect((await nota(id)).por_devolver).toBeNull();
  });

  it('con el cobro en un corte cerrado sigue sin poder bajar', async () => {
    const id = await cobradaEn80();
    await api('post', '/api/caja/cerrar', { monto_contado: 80, monto_caja_final: 80, monto_sobre: 0 }).expect(200);
    await api('post', '/api/caja/abrir', { monto_inicial: 0 }).expect(201);
    await api('delete', `/api/notas/${id}/productos/${jabon}`).expect(409);
    expect(await nota(id)).toMatchObject({ estado_pago: 'PAGADO', total: 80, por_devolver: null });
  });
});
