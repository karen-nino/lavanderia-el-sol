import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { pool, limpiarBase, seedSucursal, seedUsuario, seedLogin, seedMaquina, auth, autoservicioLavando } from '../helpers.js';
import { liberarMaquinasCierreDelDia, cerrarSesionesEmpleados, cerrarCajasAbiertas } from '../../jobs/cierreDelDia.js';

let admin;
let adminMain; // borrar notas es solo del Admin Main

beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
  admin = await seedUsuario({ rol: 'admin', sucursal: 'centro' });
  adminMain = await seedUsuario({ rol: 'admin_main', sucursal: 'centro', nombre: 'Main' });
});

describe('liberarMaquinasCierreDelDia', () => {
  it('cierra las notas en proceso sin cobrar como LISTA y libera sus máquinas', async () => {
    const lavadoraId = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana' });
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    // Nuevo flujo: asignar la lavadora física (Salidas) y arrancarla → LAVANDO.
    await request(app).patch(`/api/notas/${creada.body.id}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: creada.body.cargas[0].id, slot: 'lavadora', maquina_id: lavadoraId });
    const arranque = await request(app).patch(`/api/notas/${creada.body.id}/activar-pendientes`)
      .set(auth(admin.token)).send({ maquina_id: lavadoraId });
    expect(arranque.body.estado).toBe('LAVANDO');

    const r = await liberarMaquinasCierreDelDia();
    expect(r).toEqual({
      maquinasLiberadas: 1, notasListas: 1, cargasSueltas: 0, avisosSinIniciar: 0, notasFinalizadas: 0,
    });

    // La nota quedó LISTA y la máquina disponible.
    const { rows: nota } = await pool.query('SELECT estado FROM notas WHERE id = $1', [creada.body.id]);
    expect(nota[0].estado).toBe('LISTA');
    const { rows: maq } = await pool.query('SELECT estado FROM maquinas WHERE id = $1', [lavadoraId]);
    expect(maq[0].estado).toBe('disponible');

    // La carga soltó la máquina viva pero la conserva como "usada" (historial).
    const { rows: carga } = await pool.query(
      'SELECT lavadora_id, lavadora_usada_id FROM nota_cargas WHERE nota_id = $1', [creada.body.id]
    );
    expect(carga[0].lavadora_id).toBeNull();
    expect(carga[0].lavadora_usada_id).toBe(lavadoraId);
  });

  /* Caso #0618 Zapopan: cobrada mientras secaba quedaba LISTA ("Por Cobrar"). */
  it('finaliza el Autoservicio cobrado que seguía en una máquina en marcha', async () => {
    const lavadoraId = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana' });
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PAGADO',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    await request(app).patch(`/api/notas/${creada.body.id}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: creada.body.cargas[0].id, slot: 'lavadora', maquina_id: lavadoraId });
    const arranque = await request(app).patch(`/api/notas/${creada.body.id}/activar-pendientes`)
      .set(auth(admin.token)).send({ maquina_id: lavadoraId });
    expect(arranque.body.estado).toBe('LAVANDO');
    await pool.query("UPDATE notas SET estado_pago = 'PAGADO' WHERE id = $1", [creada.body.id]);

    const r = await liberarMaquinasCierreDelDia();
    expect(r).toMatchObject({ maquinasLiberadas: 1, notasFinalizadas: 1 });

    const { rows: nota } = await pool.query('SELECT estado FROM notas WHERE id = $1', [creada.body.id]);
    expect(nota[0].estado).toBe('FINALIZADA');
    const { rows: maq } = await pool.query('SELECT estado FROM maquinas WHERE id = $1', [lavadoraId]);
    expect(maq[0].estado).toBe('disponible');
  });

  // Una máquina asignada que nadie arrancó dejaba la nota En Espera con su
  // lavadora colgada un día tras otro. El barrido la suelta y la nota sigue
  // viva, lista para que le asignen máquina cuando el cliente vuelva.
  it('suelta las máquinas asignadas que nunca se arrancaron y deja viva la nota', async () => {
    const lavadoraId = await seedMaquina({ nombre: 'L-sin-arrancar', tipo: 'lavadora_mediana' });
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    expect(creada.status).toBe(201);
    await request(app).patch(`/api/notas/${creada.body.id}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: creada.body.cargas[0].id, slot: 'lavadora', maquina_id: lavadoraId }).expect(200);

    const r = await liberarMaquinasCierreDelDia();
    expect(r.cargasSueltas).toBe(1);

    // La nota sigue En Espera, pero su carga suelta la lavadora…
    const { rows: nota } = await pool.query('SELECT estado FROM notas WHERE id = $1', [creada.body.id]);
    expect(nota[0].estado).toBe('EN_ESPERA');
    const { rows: carga } = await pool.query(
      'SELECT lavadora_id, lavadora_usada_id, lavadora_tipo FROM nota_cargas WHERE nota_id = $1', [creada.body.id]
    );
    expect(carga[0].lavadora_id).toBeNull();
    expect(carga[0].lavadora_usada_id).toBeNull();   // nunca lavó: no es historial
    expect(carga[0].lavadora_tipo).toBe('mediana');  // conserva el tipo para reasignarla

    // …y la máquina vuelve a ofrecerse sin marca de reservada.
    const lista = await request(app).get('/api/maquinas').set(auth(admin.token));
    const m = lista.body.find(x => x.id === lavadoraId);
    expect(m.estado).toBe('disponible');
    expect(m.reservada).toBe(false);
  });

  it('es idempotente: sin notas en proceso no cambia nada', async () => {
    const r = await liberarMaquinasCierreDelDia();
    expect(r).toEqual({
      maquinasLiberadas: 0, notasListas: 0, cargasSueltas: 0, avisosSinIniciar: 0, notasFinalizadas: 0,
    });
  });
});

// Caso #0354 (Zapopan): al Autoservicio cobrado le agregaron una lavadora de
// fichas que nadie inició. Funciona sin la app, así que la nota se quedaba En
// Espera para siempre y el cierre borraba cuál máquina era sin decir nada.
describe('cierre del día con una máquina cobrada que nunca se inició', () => {
  async function notaConExtraSinIniciar(estado_pago) {
    const { notaId, lavadoraId } = await autoservicioLavando({ token: admin.token });
    const extraId = await seedMaquina({ nombre: 'L-extra', tipo: 'lavadora_mediana', tamano: 'mediana' });
    await request(app).patch(`/api/notas/${notaId}/asignar-maquina`).set(auth(admin.token))
      .send({ maquina_id: extraId, cobrar: true }).expect(200);
    await pool.query('UPDATE notas SET estado_pago = $1 WHERE id = $2', [estado_pago, notaId]);
    await request(app).patch(`/api/notas/${notaId}/terminar-lavado-final`).set(auth(admin.token))
      .send({ lavadora_id: lavadoraId }).expect(200);
    const { rows: [n] } = await pool.query('SELECT estado, folio FROM notas WHERE id = $1', [notaId]);
    expect(n.estado).toBe('EN_ESPERA'); // espera la lavadora extra
    return { notaId, folio: n.folio };
  }

  it('cobrada: deja aviso en la campana y finaliza la nota', async () => {
    const { notaId, folio } = await notaConExtraSinIniciar('PAGADO');

    const r = await liberarMaquinasCierreDelDia();
    expect(r.avisosSinIniciar).toBe(1);
    expect(r.notasFinalizadas).toBe(1);

    const { rows: avisos } = await pool.query(
      "SELECT mensaje, nota_folio, sucursal FROM notificaciones WHERE tipo = 'maquina_sin_iniciar'"
    );
    expect(avisos).toHaveLength(1);
    expect(avisos[0].nota_folio).toBe(folio);
    expect(avisos[0].mensaje).toContain('L-extra nunca se inició (se cobró');
    expect(avisos[0].sucursal).toBe('centro');

    const { rows: [n] } = await pool.query('SELECT estado FROM notas WHERE id = $1', [notaId]);
    expect(n.estado).toBe('FINALIZADA');

    // Correrlo otra vez no repite nada.
    const otra = await liberarMaquinasCierreDelDia();
    expect(otra.avisosSinIniciar).toBe(0);
    expect(otra.notasFinalizadas).toBe(0);
  });

  // En Zapopan se suele cobrar al final: el aviso sale igual, pero sin finalizar.
  it('sin cobrar: avisa (por cobrar) y no finaliza (la nota sigue esperando su cobro)', async () => {
    const { notaId } = await notaConExtraSinIniciar('PENDIENTE');

    const r = await liberarMaquinasCierreDelDia();
    expect(r.avisosSinIniciar).toBe(1);
    expect(r.notasFinalizadas).toBe(0);
    const { rows: [aviso] } = await pool.query(
      "SELECT mensaje FROM notificaciones WHERE tipo = 'maquina_sin_iniciar'"
    );
    expect(aviso.mensaje).toContain('por cobrar');
    const { rows: [n] } = await pool.query('SELECT estado FROM notas WHERE id = $1', [notaId]);
    expect(n.estado).toBe('EN_ESPERA');
  });

  it('no finaliza la nota cobrada a la que todavía le falta un lavado pedido', async () => {
    const lavadoraId = await seedMaquina({ nombre: 'L-sola', tipo: 'lavadora_mediana' });
    const creada = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }, { lavadora_tipo: 'mediana' }],
    });
    await request(app).patch(`/api/notas/${creada.body.id}/asignar-carga-maquina`).set(auth(admin.token))
      .send({ carga_id: creada.body.cargas[0].id, slot: 'lavadora', maquina_id: lavadoraId });
    await request(app).patch(`/api/notas/${creada.body.id}/activar-pendientes`).set(auth(admin.token))
      .send({ maquina_id: lavadoraId });
    await pool.query("UPDATE notas SET estado_pago = 'PAGADO' WHERE id = $1", [creada.body.id]);
    await request(app).patch(`/api/notas/${creada.body.id}/terminar-lavado-final`).set(auth(admin.token))
      .send({ lavadora_id: lavadoraId }).expect(200);

    const r = await liberarMaquinasCierreDelDia();
    expect(r.notasFinalizadas).toBe(0);
    const { rows: [n] } = await pool.query('SELECT estado FROM notas WHERE id = $1', [creada.body.id]);
    expect(n.estado).toBe('EN_ESPERA');
  });
});

describe('cerrarSesionesEmpleados', () => {
  it('invalida la sesión de los empleados y conserva la de los admin', async () => {
    // Empleado con contraseña real: inicia sesión (queda session_id) y luego
    // el cierre del día debe invalidar su token.
    const emp = await seedLogin({ rol: 'operador', nombre: 'Empleado', password: 'secret123' });
    const adminLogin = await seedLogin({ rol: 'admin', nombre: 'AdminReal', password: 'secret123' });

    const empLogin = await request(app).post('/api/auth/login').send({ usuario_id: emp.id, password: 'secret123' });
    const adminSesion = await request(app).post('/api/auth/login').send({ usuario_id: adminLogin.id, password: 'secret123' });

    const cerradas = await cerrarSesionesEmpleados();
    expect(cerradas).toBe(1); // solo el operador

    // El token del empleado deja de servir.
    const empMe = await request(app).get('/api/auth/me').set(auth(empLogin.body.token));
    expect(empMe.status).toBe(401);
    expect(empMe.body.message).toMatch(/otro dispositivo/i);

    // El del admin sigue vigente.
    const adminMe = await request(app).get('/api/auth/me').set(auth(adminSesion.body.token));
    expect(adminMe.status).toBe(200);
  });
});

describe('cerrarCajasAbiertas', () => {
  it('cierra la caja que nadie cerró, sin conteo y marcada como automática', async () => {
    await request(app).post('/api/caja/abrir').set(auth(admin.token))
      .send({ monto_inicial: 500, notas: 'fondo del día' });

    const cerradas = await cerrarCajasAbiertas();
    expect(cerradas).toHaveLength(1);

    const { rows } = await pool.query('SELECT * FROM cajas WHERE id = $1', [cerradas[0].id]);
    expect(rows[0].estado).toBe('cerrada');
    expect(rows[0].cierre_automatico).toBe(true);
    // Nadie contó el cajón: inventar un monto contado sería fabricar un corte.
    expect(rows[0].monto_contado).toBeNull();
    expect(rows[0].usuario_cierre_id).toBeNull();
    expect(rows[0].cerrada_at).not.toBeNull();
  });

  it('deja abrir caja al día siguiente (era el bloqueo que causaba el problema)', async () => {
    await request(app).post('/api/caja/abrir').set(auth(admin.token)).send({ monto_inicial: 500 });

    // Con la caja de ayer todavía abierta, nadie puede abrir la de hoy.
    const bloqueada = await request(app).post('/api/caja/abrir').set(auth(admin.token)).send({ monto_inicial: 300 });
    expect(bloqueada.status).toBe(409);

    await cerrarCajasAbiertas();

    const nueva = await request(app).post('/api/caja/abrir').set(auth(admin.token)).send({ monto_inicial: 300 });
    expect(nueva.status).toBe(201);
  });

  it('el corte automático aparece en el historial sin diferencia', async () => {
    await request(app).post('/api/caja/abrir').set(auth(admin.token)).send({ monto_inicial: 500 });
    await request(app).post('/api/caja/movimientos').set(auth(admin.token))
      .send({ tipo: 'salida', concepto: 'compra de jabón', monto: 100 });

    await cerrarCajasAbiertas();

    const hist = await request(app).get('/api/caja/historial').set(auth(admin.token));
    expect(hist.status).toBe(200);
    expect(hist.body).toHaveLength(1);
    const corte = hist.body[0];
    expect(corte.cierre_automatico).toBe(true);
    expect(corte.esperado).toBe(400);   // 500 de fondo - 100 de salida
    expect(corte.contado).toBeNull();
    // Sin conteo no hay faltante ni sobrante que reportar: inventar una
    // diferencia contra un cajón que nadie contó es peor que no tener dato.
    expect(corte.diferencia).toBeNull();
  });

  it('no hace nada si no hay cajas abiertas', async () => {
    expect(await cerrarCajasAbiertas()).toEqual([]);
  });

  it('congela las cifras: el corte cerrado no se reescribe pase lo que pase con la nota', async () => {
    // Como en el cierre manual, las ventas quedan congeladas: un movimiento
    // posterior no cambia un corte ya cerrado.
    await request(app).post('/api/caja/abrir').set(auth(admin.token)).send({ monto_inicial: 100 });
    const lavadoraId = await seedMaquina({ nombre: 'L9', tipo: 'lavadora_mediana' });
    const nota = await request(app).post('/api/notas').set(auth(admin.token)).send({
      tipo_servicio: 'AUTOSERVICIO', tipo_prenda: 'ROPA', estado_pago: 'PENDIENTE',
      cargas: [{ lavadora_tipo: 'mediana' }],
    });
    expect(nota.status).toBe(201);
    // La carga se tarifa al asignarle la máquina: entonces hay algo que cobrar.
    const asignada = await request(app).patch(`/api/notas/${nota.body.id}/asignar-carga-maquina`)
      .set(auth(admin.token))
      .send({ carga_id: nota.body.cargas[0].id, slot: 'lavadora', maquina_id: lavadoraId }).expect(200);
    await request(app).patch(`/api/notas/${nota.body.id}/estado-pago`).set(auth(admin.token))
      .send({ estado_pago: 'PAGADO', forma_pago: 'EFECTIVO' }).expect(200);
    const cobrado = Number(asignada.body.precio_total);
    expect(cobrado).toBeGreaterThan(0);

    await cerrarCajasAbiertas();

    const antes = await request(app).get('/api/caja/historial').set(auth(admin.token));
    expect(antes.body[0].ventas).toBe(cobrado);

    // Al día siguiente no se puede deshacer aquella nota: ni revertir el pago, ni
    // editarla, cancelarla o borrarla.
    const del = await request(app).delete(`/api/notas/${nota.body.id}`)
      .set(auth(adminMain.token));
    expect(del.status).toBe(409);
    expect(del.body.message).toMatch(/corte cerrado/i);

    // Y si la nota cambiara por cualquier otra vía, el corte tampoco se movería:
    // sus cifras son una copia de aquel día, no un cálculo en vivo.
    await pool.query(
      "UPDATE notas SET precio_total = 0, estado = 'CANCELADA' WHERE id = $1",
      [nota.body.id]
    );

    const despues = await request(app).get('/api/caja/historial').set(auth(admin.token));
    expect(despues.body[0].ventas).toBe(cobrado);        // el corte no se movió
    expect(despues.body[0].esperado).toBe(100 + cobrado);
    expect(lavadoraId).toBeDefined();
  });
});

describe('el cierre del día apaga los encendidos manuales', () => {
  it('borra la marca para que el reconciliador no deje la máquina prendida', async () => {
    // Si solo se soltara el estado, la marca de encendido manual seguiría viva y la
    // pantalla la mostraría libre con el Sonoff andando.
    const id = await seedMaquina({ nombre: 'L7', tipo: 'lavadora_mediana' });
    await pool.query(
      "UPDATE maquinas SET estado = 'en_uso', en_uso_desde = NOW(), encendida_manual_at = NOW() WHERE id = $1",
      [id]
    );

    await liberarMaquinasCierreDelDia();

    const { rows } = await pool.query('SELECT estado, encendida_manual_at FROM maquinas WHERE id = $1', [id]);
    expect(rows[0].estado).toBe('disponible');
    expect(rows[0].encendida_manual_at).toBeNull();
  });

  it('una máquina en mantenimiento sigue en mantenimiento', async () => {
    const id = await seedMaquina({ nombre: 'L6', tipo: 'lavadora_mediana', estado: 'mantenimiento' });
    await pool.query('UPDATE maquinas SET encendida_manual_at = NOW() WHERE id = $1', [id]);

    await liberarMaquinasCierreDelDia();

    const { rows } = await pool.query('SELECT estado, encendida_manual_at FROM maquinas WHERE id = $1', [id]);
    expect(rows[0].estado).toBe('mantenimiento');
    expect(rows[0].encendida_manual_at).toBeNull();
  });
});
