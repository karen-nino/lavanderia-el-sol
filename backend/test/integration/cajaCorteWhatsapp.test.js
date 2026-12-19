import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { limpiarBase, seedSucursal, seedUsuario, auth, pool } from '../helpers.js';

// Corte de caja por WhatsApp (mig. 186): el cierre trae el corte solo si la
// sucursal tiene teléfono y cierra un empleado.
let admin;
let emp;

beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
  admin = await seedUsuario({ rol: 'admin', sucursal: 'centro' });
  emp = await seedUsuario({ rol: 'operador', sucursal: 'centro' });
  await request(app).post('/api/caja/abrir').set(auth(admin.token)).send({ monto_inicial: 500 }).expect(201);
});

const cerrar = (u = emp) => request(app).post('/api/caja/cerrar').set(auth(u.token))
  .send({ monto_contado: 500, monto_caja_final: 300, monto_sobre: 200 });

describe('POST /api/caja/cerrar con teléfono de corte', () => {
  it('sin teléfono responde como siempre, sin el corte', async () => {
    const res = await cerrar();
    expect(res.status).toBe(200);
    expect(res.body.telefono_corte).toBeNull();
    expect(res.body.corte).toBeNull();
    expect(res.body.resumen.contado).toBe(500);
  });

  it('con teléfono trae el corte cerrado y el nombre de la sucursal', async () => {
    await pool.query("UPDATE sucursales SET telefono_corte = '3312345678' WHERE slug = 'centro'");
    const res = await cerrar();
    expect(res.status).toBe(200);
    expect(res.body.telefono_corte).toBe('3312345678');
    expect(res.body.sucursal_nombre).toBeTruthy();
    expect(res.body.corte).toMatchObject({
      en_curso: false, monto_inicial: 500, contado: 500, caja_final: 300, sobre: 200,
    });
  });

  it('si cierra un admin no trae el corte aunque haya teléfono', async () => {
    await pool.query("UPDATE sucursales SET telefono_corte = '3312345678' WHERE slug = 'centro'");
    const res = await cerrar(admin);
    expect(res.status).toBe(200);
    expect(res.body.telefono_corte).toBeNull();
    expect(res.body.corte).toBeNull();
  });
});

describe('PATCH /api/sucursales/:slug/corte-whatsapp', () => {
  it('guarda el teléfono en 10 dígitos y vacío lo quita', async () => {
    const r1 = await request(app).patch('/api/sucursales/centro/corte-whatsapp')
      .set(auth(admin.token)).send({ telefono_corte: '+52 33 1234 5678' });
    expect(r1.status).toBe(200);
    expect(r1.body.telefono_corte).toBe('3312345678');
    const r2 = await request(app).patch('/api/sucursales/centro/corte-whatsapp')
      .set(auth(admin.token)).send({ telefono_corte: '' });
    expect(r2.body.telefono_corte).toBeNull();
  });

  it('rechaza un teléfono incompleto', async () => {
    const res = await request(app).patch('/api/sucursales/centro/corte-whatsapp')
      .set(auth(admin.token)).send({ telefono_corte: '33123' });
    expect(res.status).toBe(400);
  });

  it('un empleado no puede cambiarlo', async () => {
    const res = await request(app).patch('/api/sucursales/centro/corte-whatsapp')
      .set(auth(emp.token)).send({ telefono_corte: '3312345678' });
    expect(res.status).toBe(403);
  });
});
