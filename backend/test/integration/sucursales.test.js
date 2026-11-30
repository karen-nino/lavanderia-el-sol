import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { limpiarBase, seedSucursal, seedUsuario, auth, pool } from '../helpers.js';
import { sucursalActiva } from '../../middleware/sucursalActiva.js';

let admin;

beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro', 'Centro');
  admin = await seedUsuario({ rol: 'admin', sucursal: 'centro' });
});

describe('GET /api/sucursales', () => {
  it('lista las sucursales', async () => {
    const res = await request(app).get('/api/sucursales').set(auth(admin.token));
    expect(res.status).toBe(200);
    expect(res.body.map((s) => s.slug)).toContain('centro');
  });
});

describe('la sucursal de pruebas y el Admin Main', () => {
  beforeEach(async () => {
    await pool.query(
      `INSERT INTO sucursales (slug, nombre, activa, oculta) VALUES ('pruebas', 'Sucursal Pruebas', TRUE, TRUE)
         ON CONFLICT (slug) DO NOTHING`
    );
  });

  /** Corre el middleware con el rol y la sucursal pedida; devuelve req.sucursal. */
  async function sucursalQueQueda(rol, pedida) {
    const req = { user: { rol, sucursal: 'centro' }, headers: { 'x-sucursal': pedida }, query: {} };
    await sucursalActiva(req, {}, () => {});
    return req.sucursal;
  }

  it('el Admin Main la ve en la lista, al final', async () => {
    const main = await seedUsuario({ rol: 'admin_main', sucursal: null, nombre: 'Main' });
    const res = await request(app).get('/api/sucursales').set(auth(main.token));
    const slugs = res.body.map((s) => s.slug);
    expect(slugs).toContain('pruebas');
    expect(slugs[slugs.length - 1]).toBe('pruebas');
  });

  it('un admin normal no la ve, y el catálogo de Ajustes (?todas=1) tampoco', async () => {
    const main = await seedUsuario({ rol: 'admin_main', sucursal: null, nombre: 'Main' });
    const normal = await request(app).get('/api/sucursales').set(auth(admin.token));
    expect(normal.body.map((s) => s.slug)).not.toContain('pruebas');
    const catalogo = await request(app).get('/api/sucursales?todas=1').set(auth(main.token));
    expect(catalogo.body.map((s) => s.slug)).not.toContain('pruebas');
  });

  it('solo el Admin Main puede entrar a ella', async () => {
    expect(await sucursalQueQueda('admin_main', 'pruebas')).toBe('pruebas');
    expect(await sucursalQueQueda('admin', 'pruebas')).toBe('centro');
  });
});

describe('POST /api/sucursales', () => {
  it('el admin crea una sucursal con slug derivado del nombre', async () => {
    const res = await request(app).post('/api/sucursales').set(auth(admin.token))
      .send({ nombre: 'Retiro' });
    expect(res.status).toBe(201);
    expect(res.body.slug).toBe('retiro');
    expect(res.body.activa).toBe(true);
  });

  it('genera un slug único cuando el nombre choca', async () => {
    const res = await request(app).post('/api/sucursales').set(auth(admin.token))
      .send({ nombre: 'Centro' }); // ya existe slug "centro"
    expect(res.status).toBe(201);
    expect(res.body.slug).toBe('centro_2');
  });

  it('nombre vacío → 400', async () => {
    const res = await request(app).post('/api/sucursales').set(auth(admin.token))
      .send({ nombre: '   ' });
    expect(res.status).toBe(400);
  });

  it('un empleado no puede crear (403)', async () => {
    const empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Empleado' });
    const res = await request(app).post('/api/sucursales').set(auth(empleado.token))
      .send({ nombre: 'Retiro' });
    expect(res.status).toBe(403);
  });
});

describe('PATCH /api/sucursales/:slug', () => {
  it('el admin actualiza el nombre', async () => {
    const res = await request(app).patch('/api/sucursales/centro').set(auth(admin.token))
      .send({ nombre: 'Centro Histórico' });
    expect(res.status).toBe(200);
    expect(res.body.nombre).toBe('Centro Histórico');
  });

  it('guarda el horario por día y lo valida (mig. 160)', async () => {
    const semana = Array.from({ length: 7 }, (_, dia) => (
      dia === 6
        ? { dia, abierto: false }
        : { dia, abierto: true, abre: '10:00', cierra: dia === 5 ? '21:00' : '20:30' }
    ));
    let res = await request(app).patch('/api/sucursales/centro').set(auth(admin.token))
      .send({ horario_semana: semana });
    expect(res.status).toBe(200);
    expect(res.body.horario_semana).toHaveLength(7);
    expect(res.body.horario_semana[5]).toEqual({ dia: 5, abierto: true, abre: '10:00', cierra: '21:00' });
    expect(res.body.horario_semana[6]).toEqual({ dia: 6, abierto: false, abre: null, cierra: null });

    // Cierra antes de abrir → 400.
    const mal = semana.map(d => (d.dia === 0 ? { ...d, abre: '20:00', cierra: '10:00' } : d));
    res = await request(app).patch('/api/sucursales/centro').set(auth(admin.token)).send({ horario_semana: mal });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/lunes/);

    // Menos de 7 días → 400.
    res = await request(app).patch('/api/sucursales/centro').set(auth(admin.token))
      .send({ horario_semana: semana.slice(0, 3) });
    expect(res.status).toBe(400);
  });

  it('un empleado no puede actualizar (403)', async () => {
    const empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Empleado' });
    const res = await request(app).patch('/api/sucursales/centro').set(auth(empleado.token))
      .send({ nombre: 'X' });
    expect(res.status).toBe(403);
  });
});

describe('PATCH /api/sucursales/reordenar', () => {
  it('reordena por slugs y devuelve la lista en el nuevo orden', async () => {
    await seedSucursal('norte', 'Norte');
    // Pide "norte" primero, "centro" después.
    const res = await request(app).patch('/api/sucursales/reordenar').set(auth(admin.token))
      .send({ slugs: ['norte', 'centro'] });
    expect(res.status).toBe(200);
    expect(res.body.map(s => s.slug)).toEqual(['norte', 'centro']);

    // El GET respeta el nuevo orden.
    const lista = await request(app).get('/api/sucursales').set(auth(admin.token));
    expect(lista.body.map(s => s.slug)).toEqual(['norte', 'centro']);
  });

  it('la ruta no colisiona con :slug y exige admin', async () => {
    const empleado = await seedUsuario({ rol: 'operador', sucursal: 'centro', nombre: 'Emp' });
    const res = await request(app).patch('/api/sucursales/reordenar').set(auth(empleado.token))
      .send({ slugs: ['centro'] });
    expect(res.status).toBe(403);
  });
});

describe('PATCH /api/sucursales/:slug/activa', () => {
  it('un admin normal no puede activar/desactivar (requiere admin_main → 403)', async () => {
    const res = await request(app).patch('/api/sucursales/centro/activa').set(auth(admin.token))
      .send({ activa: false });
    expect(res.status).toBe(403);
  });
});
