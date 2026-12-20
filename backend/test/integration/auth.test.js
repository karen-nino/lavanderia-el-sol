import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { pool, limpiarBase, seedSucursal, seedLogin, auth } from '../helpers.js';

beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
});

function login(usuario_id, password) {
  return request(app).post('/api/auth/login').send({ usuario_id, password });
}

describe('POST /api/auth/login', () => {
  it('con credenciales correctas devuelve token y usuario', async () => {
    const u = await seedLogin({ rol: 'admin', password: 'secret123' });
    const res = await login(u.id, 'secret123');
    expect(res.status).toBe(200);
    expect(res.body.token).toBeTruthy();
    expect(res.body.usuario.rol).toBe('admin');
    expect(res.body.usuario.id).toBe(u.id);
  });

  it('con contraseña incorrecta → 401', async () => {
    const u = await seedLogin({ password: 'secret123' });
    const res = await login(u.id, 'otra');
    expect(res.status).toBe(401);
  });

  it('con usuario inexistente → 401', async () => {
    const res = await login(999999, 'secret123');
    expect(res.status).toBe(401);
  });

  it('sin credenciales → 400', async () => {
    const res = await login(undefined, undefined);
    expect(res.status).toBe(400);
  });
});

describe('sesión única por cuenta', () => {
  it('iniciar sesión de nuevo invalida el token anterior', async () => {
    const u = await seedLogin({ password: 'secret123' });

    const primera = await login(u.id, 'secret123');
    const tokenViejo = primera.body.token;

    const segunda = await login(u.id, 'secret123');
    const tokenNuevo = segunda.body.token;

    // El token anterior deja de servir; el nuevo sí.
    const conViejo = await request(app).get('/api/auth/me').set(auth(tokenViejo));
    expect(conViejo.status).toBe(401);
    expect(conViejo.body.message).toMatch(/otro dispositivo/i);

    const conNuevo = await request(app).get('/api/auth/me').set(auth(tokenNuevo));
    expect(conNuevo.status).toBe(200);
    expect(conNuevo.body.id).toBe(u.id);
  });
});

describe('GET /api/auth/me', () => {
  it('sin token → 401', async () => {
    const res = await request(app).get('/api/auth/me');
    expect(res.status).toBe(401);
  });

  it('con token válido devuelve al usuario', async () => {
    const u = await seedLogin({ rol: 'operador', password: 'secret123' });
    const { body } = await login(u.id, 'secret123');
    const res = await request(app).get('/api/auth/me').set(auth(body.token));
    expect(res.status).toBe(200);
    expect(res.body.rol).toBe('operador');
  });
});

describe('PATCH /api/auth/me', () => {
  it('rechaza una contraseña nueva fácil, pero la vieja fácil sigue entrando', async () => {
    const u = await seedLogin({ rol: 'operador', password: '123456' });
    const { body } = await login(u.id, '123456');
    expect(body.token).toBeTruthy();

    const res = await request(app).patch('/api/auth/me').set(auth(body.token))
      .send({ password: '111111' });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/muy fácil/i);
  });

  it('un usuario de prueba no puede cambiar su perfil (cuenta compartida)', async () => {
    const u = await seedLogin({ rol: 'admin', password: 'secret123' });
    await pool.query('UPDATE usuarios SET es_prueba = TRUE WHERE id = $1', [u.id]);
    const { body } = await login(u.id, 'secret123');

    const res = await request(app).patch('/api/auth/me').set(auth(body.token))
      .send({ nombre: 'Otro', password: 'nueva123' });
    expect(res.status).toBe(403);
    const { rows } = await pool.query('SELECT nombre FROM usuarios WHERE id = $1', [u.id]);
    expect(rows[0].nombre).not.toBe('Otro');
  });

  it('un empleado cambia su contraseña pero no su nombre', async () => {
    const u = await seedLogin({ rol: 'operador', password: 'secret123' });
    const { body } = await login(u.id, 'secret123');

    const conNombre = await request(app).patch('/api/auth/me').set(auth(body.token))
      .send({ nombre: 'Otro', password: 'nueva123' });
    expect(conNombre.status).toBe(403);

    const soloPassword = await request(app).patch('/api/auth/me').set(auth(body.token))
      .send({ password: 'nueva123' });
    expect(soloPassword.status).toBe(200);
    expect((await login(u.id, 'nueva123')).status).toBe(200);
  });
});

describe('GET /api/auth/buscar-usuarios', () => {
  it('encuentra por nombre a un empleado normal, con mínimo 3 caracteres', async () => {
    await seedLogin({ nombre: 'Juan', rol: 'operador' });

    const corto = await request(app).get('/api/auth/buscar-usuarios?q=Ju');
    expect(corto.body).toEqual([]); // 2 caracteres: no lista

    const res = await request(app).get('/api/auth/buscar-usuarios?q=Jua');
    expect(res.status).toBe(200);
    expect(res.body.map((r) => r.nombre)).toContain('Juan');
  });

  it('busca por el inicio del nombre o del apellido, no por un trozo de en medio', async () => {
    await seedLogin({ nombre: 'Juan', apellido: 'Gutiérrez', rol: 'operador' });

    const porApellido = await request(app).get('/api/auth/buscar-usuarios?q=Gut');
    expect(porApellido.body.map((r) => r.nombre)).toContain('Juan Gutiérrez');

    // Un trozo interno permitiría barrer la plantilla con sílabas comunes.
    const enMedio = await request(app).get('/api/auth/buscar-usuarios?q=tie');
    expect(enMedio.body).toEqual([]);
  });

  it('no deja que los comodines de ILIKE amplíen la búsqueda', async () => {
    await seedLogin({ nombre: 'Juan', rol: 'operador' });

    // Sin escapar, '%an' casaría con cualquier nombre que lleve "an".
    const comodin = await request(app).get('/api/auth/buscar-usuarios?q=%25an');
    expect(comodin.body).toEqual([]);
  });

  // El empleado de prueba sale sin prefijo; el admin de prueba sigue oculto (PRUEBA_EMPLEADO_VISIBLE_EN_LOGIN = true).
  it('el empleado de prueba sale sin prefijo y el admin de prueba solo con ***', async () => {
    await pool.query(
      `INSERT INTO usuarios (nombre, password, rol, sucursal, activo, es_prueba)
       VALUES ('Prueba Admin', 'x', 'admin', 'centro', TRUE, TRUE),
              ('Prueba Empleado', 'x', 'operador', 'centro', TRUE, TRUE)`
    );

    const normal = await request(app).get('/api/auth/buscar-usuarios?q=Prueba');
    const nombres = normal.body.map((r) => r.nombre);
    expect(nombres).toContain('Prueba Empleado');
    expect(nombres).not.toContain('Prueba Admin');

    const oculto = await request(app).get('/api/auth/buscar-usuarios?q=***Prueba');
    expect(oculto.body.map((r) => r.nombre)).toContain('Prueba Admin');
  });

  it('el admin_main solo aparece con el prefijo ***', async () => {
    await pool.query(
      `INSERT INTO usuarios (nombre, password, rol, sucursal, activo)
       VALUES ('Admin Main', 'x', 'admin_main', 'centro', TRUE)`
    );

    const normal = await request(app).get('/api/auth/buscar-usuarios?q=Admin');
    expect(normal.body.map((r) => r.nombre)).not.toContain('Admin Main');

    const oculto = await request(app).get('/api/auth/buscar-usuarios?q=***Admin');
    expect(oculto.body.map((r) => r.nombre)).toContain('Admin Main');
  });
});
