import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { pool, limpiarBase, seedSucursal, seedUsuario, seedNotificacion, auth } from '../helpers.js';

let admin;

beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
  admin = await seedUsuario({ rol: 'admin', sucursal: 'centro' });
});

describe('GET /api/notificaciones', () => {
  it('lista las de la sucursal activa (aislamiento)', async () => {
    await seedSucursal('norte', 'Norte');
    await seedNotificacion({ mensaje: 'DeCentro', sucursal: 'centro' });
    await seedNotificacion({ mensaje: 'DeNorte', sucursal: 'norte' });

    const res = await request(app).get('/api/notificaciones').set(auth(admin.token, 'centro'));
    expect(res.status).toBe(200);
    expect(res.body.map((n) => n.mensaje)).toEqual(['DeCentro']);
  });

  it('no muestra las de más de 24 horas', async () => {
    await seedNotificacion({ mensaje: 'Reciente', sucursal: 'centro', minutosAtras: 10 });
    await seedNotificacion({ mensaje: 'Vieja', sucursal: 'centro', minutosAtras: 60 * 25 });

    const res = await request(app).get('/api/notificaciones').set(auth(admin.token));
    expect(res.body.map((n) => n.mensaje)).toEqual(['Reciente']);
  });
});

describe('POST /api/notificaciones/:id/descartar', () => {
  it('descarta solo para el usuario actual; otro usuario la sigue viendo', async () => {
    const otro = await seedUsuario({ rol: 'admin', sucursal: 'centro', nombre: 'Otro' });
    const notiId = await seedNotificacion({ mensaje: 'Aviso', sucursal: 'centro' });

    await request(app).post(`/api/notificaciones/${notiId}/descartar`).set(auth(admin.token)).expect(204);

    const paraAdmin = await request(app).get('/api/notificaciones').set(auth(admin.token));
    expect(paraAdmin.body).toHaveLength(0); // ya la descartó

    const paraOtro = await request(app).get('/api/notificaciones').set(auth(otro.token));
    expect(paraOtro.body.map((n) => n.mensaje)).toContain('Aviso'); // el otro sí la ve
  });

  it('notificación inexistente → 404', async () => {
    const res = await request(app).post('/api/notificaciones/999999/descartar').set(auth(admin.token));
    expect(res.status).toBe(404);
  });
});

describe('POST /api/notificaciones/descartar-todas', () => {
  it('descarta todas las de la campana para el usuario actual', async () => {
    await seedNotificacion({ mensaje: 'Uno', sucursal: 'centro' });
    await seedNotificacion({ mensaje: 'Dos', sucursal: 'centro' });

    await request(app).post('/api/notificaciones/descartar-todas').set(auth(admin.token)).expect(204);

    const res = await request(app).get('/api/notificaciones').set(auth(admin.token));
    expect(res.body).toHaveLength(0);
  });
});

describe('«Cobro pendiente» ya resuelto (caso #0774)', () => {
  const notaCon = async (folio, estado_pago) => {
    const { rows } = await pool.query(
      `INSERT INTO notas (folio, sucursal, usuario_id, tipo_prenda, tipo_servicio, estado, estado_pago, precio_total, created_at)
       VALUES ($1, 'centro', $3, 'ROPA', 'AUTOSERVICIO', 'LISTA', $2, 87, NOW() - INTERVAL '30 minutes') RETURNING id`,
      [folio, estado_pago, admin.id]
    );
    return rows[0].id;
  };
  const pendiente = (folio) => seedNotificacion({
    tipo: 'pago_desmarcado', sucursal: 'centro',
    mensaje: `La nota ${folio} subió de $70.00 a $87.00 tras un cambio: quedó PENDIENTE de cobro por la diferencia de $17.00`,
  });

  it('no sale si la nota ya quedó pagada; sí mientras siga pendiente', async () => {
    await notaCon('0774', 'PAGADO');
    await notaCon('0775', 'PENDIENTE');
    await pendiente('0774');
    await pendiente('0775');
    const res = await request(app).get('/api/notificaciones').set(auth(admin.token));
    expect(res.body.map((n) => n.mensaje.slice(0, 13))).toEqual(['La nota 0775 ']);
  });

  it('con el folio guardado también se oculta al pagarse', async () => {
    const id = await notaCon('0776', 'PENDIENTE');
    const notiId = await pendiente('0776');
    await pool.query("UPDATE notificaciones SET nota_folio = '0776', mensaje = 'otro texto' WHERE id = $1", [notiId]);
    let res = await request(app).get('/api/notificaciones').set(auth(admin.token));
    expect(res.body).toHaveLength(1);
    await pool.query("UPDATE notas SET estado_pago = 'PAGADO' WHERE id = $1", [id]);
    res = await request(app).get('/api/notificaciones').set(auth(admin.token));
    expect(res.body).toHaveLength(0);
  });

  it('si la nota vuelve a subir, solo sale el último aviso', async () => {
    await notaCon('0777', 'PENDIENTE');
    const vieja = await pendiente('0777');
    await pool.query("UPDATE notificaciones SET created_at = NOW() - INTERVAL '5 minutes' WHERE id = $1", [vieja]);
    const nueva = await pendiente('0777');
    const res = await request(app).get('/api/notificaciones').set(auth(admin.token));
    expect(res.body.map((n) => n.id)).toEqual([nueva]);
  });
});
