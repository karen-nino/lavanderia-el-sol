// Agregar varias máquinas a la vez desde Salidas: en Autoservicio y Por Encargo
// cada máquina va en su propio renglón (una_por_renglon); sin la bandera se
// sigue emparejando lavadora + secadora en una carga.
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../../app.js';
import { pool, limpiarBase, seedSucursal, seedUsuario, seedCliente, seedMaquina, seedAjustes, auth } from '../helpers.js';

let admin;
beforeEach(async () => {
  await limpiarBase();
  await seedSucursal('centro');
  admin = await seedUsuario({ rol: 'admin', sucursal: 'centro' });
  await seedAjustes({
    tiempo_carga_mediana: 30, tiempo_carga_jumbo: 45, tiempo_carga_secadora: 40,
    precio_carga_mediana: 70, precio_carga_jumbo: 100,
  });
});
const api = (m, url, body) => request(app)[m](url).set(auth(admin.token)).send(body);

/** Cargas agregadas (es_adicional) con su lavadora y secadora, en orden. */
const extras = async (notaId) => (await pool.query(
  `SELECT lavadora_id, secadora_id, precio_lavadora::float AS pl
     FROM nota_cargas WHERE nota_id = $1 AND es_adicional ORDER BY orden`,
  [notaId]
)).rows;

async function notaDe(tipo) {
  const cli = await seedCliente();
  const n = await api('post', '/api/notas', {
    tipo_servicio: tipo, ...(tipo === 'POR_ENCARGO' ? { cliente_id: cli } : {}), tipo_prenda: 'ROPA',
    estado_pago: 'PENDIENTE', cargas: [{ lavadora_tipo: 'mediana' }],
  });
  expect(n.status).toBe(201);
  return n.body.id;
}

describe.each(['AUTOSERVICIO', 'POR_ENCARGO'])('%s: varias máquinas a la vez', (tipo) => {
  it('con una_por_renglon cada máquina abre su renglón', async () => {
    const id = await notaDe(tipo);
    const l1 = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana', tamano: 'mediana' });
    const l2 = await seedMaquina({ nombre: 'L2', tipo: 'lavadora_jumbo', tamano: 'jumbo' });
    const s1 = await seedMaquina({ nombre: 'S1', tipo: 'secadora', tamano: 'mediana' });

    const r = await api('patch', `/api/notas/${id}/asignar-maquina`, {
      maquina_ids: [l2, s1, l1], cobrar: tipo === 'AUTOSERVICIO', una_por_renglon: true,
    });
    expect(r.status).toBe(200);

    const filas = await extras(id);
    /* Lavadoras primero, en el orden elegido; luego las secadoras. */
    expect(filas.map(f => [f.lavadora_id, f.secadora_id])).toEqual([[l2, null], [l1, null], [null, s1]]);
    if (tipo === 'AUTOSERVICIO') expect(filas.map(f => f.pl)).toEqual([100, 70, 0]);
    else expect(filas.every(f => f.pl === 0)).toBe(true);
  });
});

it('sin la bandera se emparejan lavadora y secadora (como antes)', async () => {
  const id = await notaDe('AUTOSERVICIO');
  const l1 = await seedMaquina({ nombre: 'L1', tipo: 'lavadora_mediana', tamano: 'mediana' });
  const s1 = await seedMaquina({ nombre: 'S1', tipo: 'secadora', tamano: 'mediana' });

  await api('patch', `/api/notas/${id}/asignar-maquina`, { maquina_ids: [l1, s1], cobrar: true }).expect(200);
  expect((await extras(id)).map(f => [f.lavadora_id, f.secadora_id])).toEqual([[l1, s1]]);
});
