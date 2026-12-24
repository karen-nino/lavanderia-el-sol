// v1.211.0: un empleado también corrige la forma de pago, con la caja de la nota abierta.
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { pool, limpiarBase, seedSucursal, seedUsuario, seedAjustes, auth } from '../helpers.js';

let admin;
let empleado;

beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
  admin = await seedUsuario({ rol: 'admin', sucursal: 'centro', nombre: 'Karen' });
  empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Lupita' });
  await seedAjustes({ precio_carga_mediana: 0, precio_carga_secadora: 0 });
});

const como = (u, m, url, body) => request(app)[m](url).set(auth(u.token)).send(body);

async function notaCobrada() {
  await como(admin, 'post', '/api/caja/abrir', { monto_inicial: 0 }).expect(201);
  const { body } = await como(empleado, 'post', '/api/notas', {
    tipo_servicio: 'POR_ENCARGO', tipo_prenda: 'ROPA', estado_pago: 'PAGADO', forma_pago: 'EFECTIVO',
    cargas: [{ tamano: 'chico', tipo_prenda: 'ROPA' }],
  }).expect(201);
  return body;
}

describe('un empleado corrige la forma de pago', () => {
  it('con la caja abierta la cambia y queda en el historial a su nombre', async () => {
    const nota = await notaCobrada();
    const res = await como(empleado, 'patch', `/api/notas/${nota.id}/forma-pago`, { forma_pago: 'TRANSFERENCIA' });
    expect(res.status).toBe(200);
    expect(res.body.forma_pago).toBe('TRANSFERENCIA');

    const { rows } = await pool.query(
      'SELECT forma_anterior, forma_nueva, usuario_id FROM nota_forma_pago_historial WHERE nota_id = $1', [nota.id]
    );
    expect(rows).toEqual([{ forma_anterior: 'EFECTIVO', forma_nueva: 'TRANSFERENCIA', usuario_id: empleado.id }]);
  });

  it('con la caja ya cerrada no se puede', async () => {
    const nota = await notaCobrada();
    await pool.query("UPDATE cajas SET estado = 'cerrada'");
    const res = await como(empleado, 'patch', `/api/notas/${nota.id}/forma-pago`, { forma_pago: 'TRANSFERENCIA' });
    expect(res.status).toBe(409);
  });

  it('si todo se cobró en un abono (caso #0812), corrige también el abono', async () => {
    const nota = await notaCobrada();
    await pool.query('UPDATE notas SET precio_total = 237 WHERE id = $1', [nota.id]);
    await pool.query(
      `INSERT INTO nota_abonos (nota_id, caja_id, usuario_id, monto, forma_pago)
       SELECT $1, caja_id, $2, 237, 'EFECTIVO' FROM notas WHERE id = $1`, [nota.id, empleado.id]
    );
    const res = await como(empleado, 'patch', `/api/notas/${nota.id}/forma-pago`, { forma_pago: 'TRANSFERENCIA' });
    expect(res.status).toBe(200);
    const { rows } = await pool.query('SELECT forma_pago FROM nota_abonos WHERE nota_id = $1', [nota.id]);
    expect(rows).toEqual([{ forma_pago: 'TRANSFERENCIA' }]);
  });

  it('si el abono quedó en un corte cerrado, no se puede', async () => {
    const nota = await notaCobrada();
    await pool.query('UPDATE notas SET precio_total = 237 WHERE id = $1', [nota.id]);
    const { rows: [vieja] } = await pool.query(
      `INSERT INTO cajas (sucursal, usuario_apertura_id, monto_inicial, estado)
       VALUES ('centro', $1, 0, 'cerrada') RETURNING id`, [admin.id]
    );
    await pool.query(
      `INSERT INTO nota_abonos (nota_id, caja_id, usuario_id, monto, forma_pago)
       VALUES ($1, $2, $3, 237, 'EFECTIVO')`, [nota.id, vieja.id, empleado.id]
    );
    const res = await como(empleado, 'patch', `/api/notas/${nota.id}/forma-pago`, { forma_pago: 'TRANSFERENCIA' });
    expect(res.status).toBe(409);
    const { rows } = await pool.query('SELECT forma_pago FROM notas WHERE id = $1', [nota.id]);
    expect(rows[0].forma_pago).toBe('EFECTIVO');
  });

  it('una nota de $0 sin abonos se sigue pudiendo corregir', async () => {
    const nota = await notaCobrada();
    await pool.query('DELETE FROM nota_abonos WHERE nota_id = $1', [nota.id]);
    await pool.query('UPDATE notas SET precio_total = 0 WHERE id = $1', [nota.id]);
    const res = await como(empleado, 'patch', `/api/notas/${nota.id}/forma-pago`, { forma_pago: 'TRANSFERENCIA' });
    expect(res.status).toBe(200);
    expect(res.body.forma_pago).toBe('TRANSFERENCIA');
  });
});
