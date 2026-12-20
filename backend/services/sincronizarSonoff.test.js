import { describe, it, expect, beforeEach, afterEach, beforeAll, afterAll, vi } from 'vitest';

// La base y el driver se sustituyen: aquí se prueba la REGLA de sincronización,
// no Postgres ni la nube de eWeLink.
const filas = { maquina: null };
const consultas = [];
const notificaciones = [];
let hayNotaEnCurso = false;

vi.mock('../db/pool.js', () => ({
  default: {
    query: async (sql, params) => {
      consultas.push({ sql, params });
      const s = sql.trim();

      // ¿Una nota está usando la máquina? (antes de soltar un manual caducado)
      if (/FROM notas/.test(s)) return { rows: hayNotaEnCurso ? [{ uno: 1 }] : [] };
      if (/^SELECT/.test(s)) return { rows: filas.maquina ? [filas.maquina] : [] };
      if (/INSERT INTO notificaciones/.test(s)) {
        notificaciones.push(params);
        return { rows: [] };
      }

      // Reclamo atómico de las fichas del arranque.
      if (/SET fichas_para_uso = en_uso_desde/.test(s)) {
        const m = filas.maquina;
        if (m.estado !== 'en_uso' || !m.en_uso_desde || m.encendida_manual_at
            || m.fichas_para_uso === m.en_uso_desde) return { rows: [] };
        filas.maquina = { ...m, fichas_para_uso: m.en_uso_desde };
        return { rows: [{ id: m.id }] };
      }
      // Reclamo atómico del corte previo al arranque.
      if (/SET arranque_cortado_para = en_uso_desde/.test(s)) {
        const m = filas.maquina;
        if (m.estado !== 'en_uso' || !m.en_uso_desde || m.encendida_manual_at
            || m.arranque_cortado_para === m.en_uso_desde) return { rows: [], rowCount: 0 };
        filas.maquina = { ...m, arranque_cortado_para: m.en_uso_desde };
        return { rows: [], rowCount: 1 };
      }
      if (/sonoff_estado = 'error', sonoff_detalle = \$1/.test(s)) {
        filas.maquina = { ...filas.maquina, sonoff_estado: 'error', sonoff_detalle: params[0] };
        return { rows: [filas.maquina] };
      }

      // Los UPDATE del servicio, cada uno reconocible por lo que escribe.
      if (/sonoff_estado = \$1/.test(s)) {
        const rele = params[4];
        filas.maquina = {
          ...filas.maquina, sonoff_estado: params[0], sonoff_detalle: params[1],
          ...(rele == null ? {} : { rele_apagado_para: rele ? filas.maquina.en_uso_desde : null }),
        };
      } else if (/encendida_manual_at = COALESCE/.test(s)) {
        filas.maquina = {
          ...filas.maquina,
          encendida_manual_at: filas.maquina.encendida_manual_at ?? new Date().toISOString(),
          estado: filas.maquina.estado === 'disponible' ? 'en_uso' : filas.maquina.estado,
          sonoff_estado: 'enlazada',
        };
      } else if (/encendida_manual_at = NULL/.test(s)) {
        filas.maquina = {
          ...filas.maquina,
          encendida_manual_at: null,
          estado: filas.maquina.estado === 'en_uso' ? 'disponible' : filas.maquina.estado,
        };
      }
      return { rows: [filas.maquina] };
    },
  },
}));

const driver = {
  encender: vi.fn(async () => ({ ok: true, estado: 'on' })),
  apagar:   vi.fn(async () => ({ ok: true, estado: 'off' })),
  estado:   vi.fn(async () => ({ ok: true, estado: 'on' })),
  leidoEnLote: vi.fn(() => null),
  ordenReciente: vi.fn(() => false),
  tieneDispositivo: (m) => Boolean(m?.device_id),
  esSimulacion: () => false,
};
vi.mock('./dispositivos/index.js', () => ({
  encender: (...a) => driver.encender(...a),
  apagar:   (...a) => driver.apagar(...a),
  estado:   (...a) => driver.estado(...a),
  leidoEnLote: (...a) => driver.leidoEnLote(...a),
  ordenReciente: (...a) => driver.ordenReciente(...a),
  tieneDispositivo: (...a) => driver.tieneDispositivo(...a),
  esSimulacion: (...a) => driver.esSimulacion(...a),
}));

// Sin pausa entre fichas: las pruebas no esperan los 2 s del relé.
process.env.SONOFF_PAUSA_ENTRE_FICHAS_MS = '0';
process.env.SONOFF_PAUSA_REINTENTO_MS = '0';
process.env.SONOFF_PAUSA_CORTE_ARRANQUE_MS = '0';
const {
  sincronizarSonoff, HORAS_ENCENDIDO_MANUAL, fichasParaArranque, cancelarCortesProgramados,
} = await import('./sincronizarSonoff.js');

const maquinaEnUso = (sonoff_estado) => ({
  id: 1, nombre: 'L8', estado: 'en_uso', sucursal: 'centro',
  device_id: '1000adaa34', device_canal: null, sonoff_estado, encendida_manual_at: null,
});

const haceHoras = (h) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString();

beforeEach(() => {
  consultas.length = 0;
  notificaciones.length = 0;
  hayNotaEnCurso = false;
  vi.clearAllMocks();
  driver.encender.mockReset().mockImplementation(async () => ({ ok: true, estado: 'on' }));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterEach(() => {
  cancelarCortesProgramados();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('el barrido no revive una máquina que alguien apagó', () => {
  it('máquina en uso, última orden aplicada y ahora apagada → NO la enciende', async () => {
    filas.maquina = maquinaEnUso('enlazada');
    driver.estado.mockResolvedValueOnce({ ok: true, estado: 'off' });

    await sincronizarSonoff(1, { reconciliando: true });

    expect(driver.estado).toHaveBeenCalled();
    expect(driver.encender).not.toHaveBeenCalled();
  });

  it('si sigue encendida, tampoco manda nada de más', async () => {
    filas.maquina = maquinaEnUso('enlazada');
    driver.estado.mockResolvedValueOnce({ ok: true, estado: 'on' });

    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.encender).not.toHaveBeenCalled();
  });

  it('si la última orden FALLÓ, el barrido sí reintenta encender', async () => {
    // Nunca llegó a encenderse (se cayó internet al arrancar la nota): para
    // eso existe el reconciliador.
    filas.maquina = maquinaEnUso('error');

    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.encender).toHaveBeenCalledTimes(1);
  });

  it('el evento de la nota SÍ enciende, aunque la última orden se aplicara', async () => {
    // Arrancar una carga es una orden explícita de una persona.
    filas.maquina = maquinaEnUso('enlazada');

    await sincronizarSonoff(1);
    expect(driver.encender).toHaveBeenCalledTimes(1);
    expect(driver.estado).not.toHaveBeenCalled();
  });
});

// El espejo de lo anterior: el barrido no apaga una máquina sin nota que
// alguien acaba de prender.
describe('el barrido no apaga una máquina que alguien prendió', () => {
  it('libre, última orden aplicada y ahora encendida → la adopta en vez de apagarla', async () => {
    filas.maquina = { ...maquinaEnUso('enlazada'), estado: 'disponible' };
    driver.estado.mockResolvedValueOnce({ ok: true, estado: 'on' });

    const res = await sincronizarSonoff(1, { reconciliando: true });

    expect(driver.apagar).not.toHaveBeenCalled();
    expect(res.estado).toBe('en_uso');           // ocupada: no se ofrece en notas
    expect(res.encendida_manual_at).toBeTruthy(); // y el barrido la respeta
  });

  it('recién finalizada (orden de apagado hace segundos) y la lectura dice encendida → NO la adopta', async () => {
    /* Caso L4 Retiro 2026-12-02: el barrido leyó el relé antes del apagado de Finalizar. */
    filas.maquina = { ...maquinaEnUso('enlazada'), estado: 'disponible' };
    driver.estado.mockResolvedValueOnce({ ok: true, estado: 'on' });
    driver.ordenReciente.mockReturnValueOnce(true);

    const res = await sincronizarSonoff(1, { reconciliando: true });

    expect(res.estado).toBe('disponible');
    expect(res.encendida_manual_at).toBeFalsy();
    expect(notificaciones).toHaveLength(0);
  });

  it('al adoptarla avisa una sola vez en la campana', async () => {
    filas.maquina = { ...maquinaEnUso('enlazada'), estado: 'disponible' };
    driver.estado.mockResolvedValue({ ok: true, estado: 'on' });

    await sincronizarSonoff(1, { reconciliando: true });
    expect(notificaciones).toHaveLength(1);

    // Segunda pasada del barrido: ya está marcada, no se repite el aviso.
    await sincronizarSonoff(1, { reconciliando: true });
    expect(notificaciones).toHaveLength(1);
  });

  it('libre y de verdad apagada → la deja como está', async () => {
    filas.maquina = { ...maquinaEnUso('enlazada'), estado: 'disponible' };
    driver.estado.mockResolvedValueOnce({ ok: true, estado: 'off' });

    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.apagar).not.toHaveBeenCalled();
    expect(driver.encender).not.toHaveBeenCalled();
  });

  it('si la última orden FALLÓ, el apagado sí se reintenta', async () => {
    // El apagado nunca llegó a ocurrir: sigue andando por eso, no porque
    // alguien la prendiera.
    filas.maquina = { ...maquinaEnUso('error'), estado: 'disponible' };

    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.apagar).toHaveBeenCalledTimes(1);
  });

  it('el evento de la nota SÍ apaga sin preguntar', async () => {
    filas.maquina = { ...maquinaEnUso('enlazada'), estado: 'disponible' };

    await sincronizarSonoff(1);
    expect(driver.apagar).toHaveBeenCalledTimes(1);
    expect(driver.estado).not.toHaveBeenCalled();
  });
});

// Cada llamada a eWeLink gasta del límite de 50,000 al mes.
describe('el barrido no gasta llamadas de más', () => {
  it('usa lo leído en lote en vez de preguntar al Sonoff', async () => {
    filas.maquina = { ...maquinaEnUso('enlazada'), estado: 'disponible' };
    driver.leidoEnLote.mockReturnValueOnce({ ok: true, estado: 'off' });

    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.estado).not.toHaveBeenCalled();
    expect(driver.apagar).not.toHaveBeenCalled();
  });

  it('Sonoff fuera de línea con la orden fallida: no reintenta en cada vuelta', async () => {
    filas.maquina = { ...maquinaEnUso('error'), estado: 'disponible' };
    driver.leidoEnLote.mockReturnValueOnce({ ok: false, estado: null, motivo: 'fuera_de_linea' });

    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.apagar).not.toHaveBeenCalled();
    expect(filas.maquina.sonoff_estado).toBe('error');
  });

  it('sin lectura en lote sí reintenta la orden fallida', async () => {
    filas.maquina = { ...maquinaEnUso('error'), estado: 'disponible' };

    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.apagar).toHaveBeenCalledTimes(1);
  });
});

describe('el encendido manual caduca', () => {
  it('vigente: la máquina se mantiene encendida aunque no tenga nota', async () => {
    filas.maquina = {
      ...maquinaEnUso('error'), estado: 'disponible', encendida_manual_at: haceHoras(1),
    };

    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.apagar).not.toHaveBeenCalled();
    expect(driver.encender).toHaveBeenCalledTimes(1);
  });

  it('caducado: la suelta y la apaga', async () => {
    filas.maquina = {
      ...maquinaEnUso('enlazada'), estado: 'en_uso',
      encendida_manual_at: haceHoras(HORAS_ENCENDIDO_MANUAL + 1),
    };

    const res = await sincronizarSonoff(1, { reconciliando: true });
    expect(res.encendida_manual_at).toBeNull();
    expect(res.estado).toBe('disponible');
    expect(driver.apagar).toHaveBeenCalledTimes(1);
  });

  it('la apagaron a mano antes de caducar: se suelta en el acto', async () => {
    // Prendieron la lavadora desde eWeLink (la app la adoptó y la dejó ocupada)
    // y al rato la apagaron desde ahí mismo. Sin esto se quedaba apartada las
    // 3 h del permiso: una lavadora libre que el mostrador no podía usar.
    filas.maquina = {
      ...maquinaEnUso('enlazada'), estado: 'en_uso', encendida_manual_at: haceHoras(1),
    };
    driver.estado.mockResolvedValueOnce({ ok: true, estado: 'off' });

    const res = await sincronizarSonoff(1, { reconciliando: true });

    expect(res.encendida_manual_at).toBeNull();
    expect(res.estado).toBe('disponible');
    expect(driver.encender).not.toHaveBeenCalled(); // no se le lleva la contraria
  });

  it('recién encendida a mano (orden hace segundos) y la lectura dice apagada → NO la suelta', async () => {
    filas.maquina = {
      ...maquinaEnUso('enlazada'), estado: 'en_uso', encendida_manual_at: new Date().toISOString(),
    };
    driver.estado.mockResolvedValueOnce({ ok: true, estado: 'off' });
    driver.ordenReciente.mockReturnValueOnce(true);

    const res = await sincronizarSonoff(1, { reconciliando: true });

    expect(res.encendida_manual_at).toBeTruthy();
    expect(res.estado).toBe('en_uso');
    expect(driver.encender).not.toHaveBeenCalled();
  });

  it('la apagaron a mano pero una nota la está usando: NO la suelta', async () => {
    // Aquí el estado lo manda el flujo de la nota, no el relé: soltarla
    // ofrecería una máquina cargada.
    hayNotaEnCurso = true;
    filas.maquina = {
      ...maquinaEnUso('enlazada'), estado: 'en_uso', encendida_manual_at: haceHoras(1),
    };
    driver.estado.mockResolvedValueOnce({ ok: true, estado: 'off' });

    const res = await sincronizarSonoff(1, { reconciliando: true });

    expect(res.estado).toBe('en_uso');
    expect(res.encendida_manual_at).toBeTruthy();
    expect(driver.encender).not.toHaveBeenCalled();
  });

  it('apagada con nota en curso (Apagar, apagón): anota el relé apagado de esta carga', async () => {
    // Con eso el menú de la máquina ofrece Encender en vez de Apagar.
    hayNotaEnCurso = true;
    const desde = haceHoras(1);
    filas.maquina = { ...maquinaEnUso('enlazada'), en_uso_desde: desde };
    driver.estado.mockResolvedValueOnce({ ok: true, estado: 'off' });

    const res = await sincronizarSonoff(1, { reconciliando: true });

    expect(res.rele_apagado_para).toBe(desde);
    expect(driver.encender).not.toHaveBeenCalled();
  });

  it('en uso y el relé se lee prendido: se borra la marca de apagado', async () => {
    const desde = haceHoras(1);
    filas.maquina = { ...maquinaEnUso('enlazada'), en_uso_desde: desde, rele_apagado_para: desde };
    driver.estado.mockResolvedValueOnce({ ok: true, estado: 'on' });

    const res = await sincronizarSonoff(1, { reconciliando: true });

    expect(res.rele_apagado_para).toBeNull();
  });

  it('caducado pero con una nota usándola: NO la suelta', async () => {
    // Entre el encendido a mano y la caducidad, una nota se quedó la máquina.
    // Soltarla la ofrecería estando cargada.
    hayNotaEnCurso = true;
    filas.maquina = {
      ...maquinaEnUso('enlazada'), estado: 'en_uso',
      encendida_manual_at: haceHoras(HORAS_ENCENDIDO_MANUAL + 1),
    };

    const res = await sincronizarSonoff(1, { reconciliando: true });
    expect(res.estado).toBe('en_uso');
    expect(driver.apagar).not.toHaveBeenCalled();
  });
});

describe('corte por fin de ciclo', () => {
  // Una máquina que lleva `min` minutos en uso, con un ciclo sellado de
  // `ciclo` minutos. El resto igual que cualquier máquina trabajando.
  const enUsoDesdeHace = (min, ciclo, extra = {}) => ({
    ...maquinaEnUso('enlazada'),
    en_uso_desde: new Date(Date.now() - min * 60 * 1000).toISOString(),
    ciclo_minutos: ciclo,
    ...extra,
  });

  // Igual, en segundos: con un margen de 10 s, "justo dentro" y "justo fuera" no
  // caben en minutos.
  const enUsoDesdeHaceSeg = (seg, ciclo, extra = {}) => ({
    ...maquinaEnUso('enlazada'),
    en_uso_desde: new Date(Date.now() - seg * 1000).toISOString(),
    ciclo_minutos: ciclo,
    ...extra,
  });

  it('ciclo terminado hace más del margen → corta la corriente', async () => {
    // Ciclo de 45 (una LG) + 10 s de margen. Lleva 70 min: pasadísima.
    filas.maquina = enUsoDesdeHace(70, 45);

    await sincronizarSonoff(1, { reconciliando: true });

    expect(driver.apagar).toHaveBeenCalledTimes(1);
    expect(driver.encender).not.toHaveBeenCalled();
  });

  it('dentro del margen NO la corta: son unos segundos de gracia', async () => {
    // El margen existe porque `ciclo_minutos` es una estimación: la máquina
    // física puede ir unos segundos por detrás. Ciclo de 45 + 5 s de margen =
    // 45:05, y lleva 45:02, así que todavía no se toca.
    filas.maquina = enUsoDesdeHaceSeg(45 * 60 + 2, 45);

    await sincronizarSonoff(1, { reconciliando: true });

    expect(driver.apagar).not.toHaveBeenCalled();
  });

  it('la nota y el estado de la máquina NO se tocan: solo se va la luz', async () => {
    filas.maquina = enUsoDesdeHace(70, 45);

    await sincronizarSonoff(1, { reconciliando: true });

    // Sigue en uso: cerrar la carga (y decidir a qué secadora pasa) le toca a
    // una persona. Aquí solo se quita la corriente.
    expect(filas.maquina.estado).toBe('en_uso');
    const suelta = consultas.some(c => /encendida_manual_at = NULL/.test(c.sql));
    expect(suelta).toBe(false);
  });

  it('no la adopta como encendido manual aunque el relé siga cerrado', async () => {
    // Es el caso que rompería el corte: la máquina está encendida porque la
    // encendimos nosotros, no porque alguien la prendiera.
    filas.maquina = enUsoDesdeHace(70, 45);
    driver.estado.mockResolvedValue({ ok: true, estado: 'on' });

    await sincronizarSonoff(1, { reconciliando: true });

    expect(driver.apagar).toHaveBeenCalledTimes(1);
    expect(filas.maquina.encendida_manual_at).toBeNull();
    expect(notificaciones).toHaveLength(0);
  });

  it('sin ciclo sellado no corta nada: mejor dejarla encendida que cortar a ciegas', async () => {
    filas.maquina = enUsoDesdeHace(600, null);

    await sincronizarSonoff(1, { reconciliando: true });

    expect(driver.apagar).not.toHaveBeenCalled();
  });

  it('un encendido manual vigente manda sobre el ciclo: tiene su propia caducidad', async () => {
    // La prendió una persona hace poco; que el ciclo de su nota anterior
    // hubiera vencido no es razón para cortarle.
    filas.maquina = enUsoDesdeHace(70, 45, { encendida_manual_at: haceHoras(1) });

    await sincronizarSonoff(1, { reconciliando: true });

    expect(driver.apagar).not.toHaveBeenCalled();
  });

  it('el corte también ocurre fuera del barrido, no solo en la pasada periódica', async () => {
    filas.maquina = enUsoDesdeHace(70, 45);

    await sincronizarSonoff(1);

    expect(driver.apagar).toHaveBeenCalledTimes(1);
  });
});

describe('interruptor del corte', () => {
  it('CORTE_CICLO_ACTIVO refleja SONOFF_CORTE_CICLO y por defecto viene encendido', async () => {
    // Se lee al importar el módulo, así que aquí solo se comprueba el valor por
    // defecto; apagarlo en producción es `fly secrets set SONOFF_CORTE_CICLO=off`.
    const { CORTE_CICLO_ACTIVO, MARGEN_CORTE_SEGUNDOS } = await import('./sincronizarSonoff.js');
    expect(CORTE_CICLO_ACTIVO).toBe(true);
    // El margen va en segundos (5 por defecto): la máquina se apaga casi al terminar.
    expect(MARGEN_CORTE_SEGUNDOS).toBe(5);
  });
});

describe('relojes del ciclo (mig. 108)', () => {
  const maq = (minutosEnUso, ciclo, extra = {}) => ({
    id: 1,
    estado: 'en_uso',
    en_uso_desde: new Date(Date.now() - minutosEnUso * 60 * 1000).toISOString(),
    ciclo_minutos: ciclo,
    ...extra,
  });

  it('finCiclo no mira el corte: es solo el reloj de la carga', async () => {
    const { finCiclo } = await import('./sincronizarSonoff.js');
    const m = maq(10, 15);
    // Arrancó hace 10 min con ciclo de 15: le faltan 5.
    expect(Math.round((finCiclo(m) - Date.now()) / 60000)).toBe(5);
  });

  it('finCiclo es null sin ciclo sellado o si la máquina no está en uso', async () => {
    const { finCiclo } = await import('./sincronizarSonoff.js');
    expect(finCiclo(maq(10, null))).toBeNull();
    expect(finCiclo(maq(10, 15, { estado: 'disponible' }))).toBeNull();
    expect(finCiclo(null)).toBeNull();
  });

  it('instanteCorte suma el margen al fin del ciclo', async () => {
    const { instanteCorte, finCiclo, MARGEN_CORTE_SEGUNDOS } = await import('./sincronizarSonoff.js');
    const m = maq(10, 15);
    expect(instanteCorte(m) - finCiclo(m)).toBe(MARGEN_CORTE_SEGUNDOS * 1000);
  });

  it('un encendido manual vigente cancela el corte pero no el reloj', async () => {
    const { instanteCorte, finCiclo } = await import('./sincronizarSonoff.js');
    const m = maq(10, 15, { encendida_manual_at: new Date().toISOString() });
    expect(instanteCorte(m)).toBeNull();
    expect(finCiclo(m)).not.toBeNull();
  });

  it('instanteOtroCiclo espera el margen Y la pausa sin corriente', async () => {
    const { instanteOtroCiclo, finCiclo, MARGEN_CORTE_SEGUNDOS, PAUSA_OTRO_CICLO_SEGUNDOS } =
      await import('./sincronizarSonoff.js');
    const m = maq(10, 15);
    expect(instanteOtroCiclo(m) - finCiclo(m)).toBe(
      (MARGEN_CORTE_SEGUNDOS + PAUSA_OTRO_CICLO_SEGUNDOS) * 1000
    );
  });

  it('la pausa por defecto son 5 s y el tope, 2 ciclos', async () => {
    const { PAUSA_OTRO_CICLO_SEGUNDOS, MAX_CICLOS_POR_CARGA } = await import('./sincronizarSonoff.js');
    expect(PAUSA_OTRO_CICLO_SEGUNDOS).toBe(5);
    expect(MAX_CICLOS_POR_CARGA).toBe(2);
  });

  it('margen y pausa suman los 10 s de la cuenta atrás del botón', async () => {
    // Es el número que se ve en la tarjeta: "ENCENDER EN 10s" al terminar el
    // ciclo. Si alguno de los dos sube, sube la espera del mostrador.
    const { instanteOtroCiclo, finCiclo } = await import('./sincronizarSonoff.js');
    const m = maq(10, 15);
    expect((instanteOtroCiclo(m) - finCiclo(m)) / 1000).toBe(10);
  });
});

describe('tope de ciclos por máquina', () => {
  const cargar = () => import('./sincronizarSonoff.js');
  // Los dos ciclos son del temporizador (con cronómetro la carga corre uno): aquí
  // se prueba con el interruptor apagado.
  let antes;
  beforeAll(() => { antes = process.env.MAQUINAS_CRONOMETRO; process.env.MAQUINAS_CRONOMETRO = 'off'; });
  afterAll(() => {
    if (antes === undefined) delete process.env.MAQUINAS_CRONOMETRO;
    else process.env.MAQUINAS_CRONOMETRO = antes;
  });

  it('con el cronómetro encendido, ninguna carga corre dos ciclos', async () => {
    const { maxCiclosDeMaquina } = await cargar();
    process.env.MAQUINAS_CRONOMETRO = 'on';
    expect(maxCiclosDeMaquina({ tipo: 'lavadora_mediana', minutos_ciclo: 15, marca_opciones: { dos_ciclos: true } })).toBe(1);
    process.env.MAQUINAS_CRONOMETRO = 'off';
  });

  it('una lavadora sin tiempo de marca corre un solo ciclo', async () => {
    const { maxCiclosDeMaquina } = await cargar();
    expect(maxCiclosDeMaquina({ tipo: 'lavadora_mediana', minutos_ciclo: null })).toBe(1);
    expect(maxCiclosDeMaquina({ tipo: 'lavadora_jumbo', minutos_ciclo: null })).toBe(1);
  });

  // Los dos ciclos los declara el modelo: con tiempo configurado pero sin esa
  // marca, la lavadora corre uno.
  it('con tiempo de marca, pero sin el modelo marcado, corre un ciclo', async () => {
    const { maxCiclosDeMaquina } = await cargar();
    expect(maxCiclosDeMaquina({ tipo: 'lavadora_mediana', minutos_ciclo: 45 })).toBe(1);
    expect(maxCiclosDeMaquina({
      tipo: 'lavadora_mediana', minutos_ciclo: 45, marca_opciones: { dos_ciclos: false },
    })).toBe(1);
  });

  it('el modelo marcado con dos ciclos sube al tope normal', async () => {
    const { maxCiclosDeMaquina, MAX_CICLOS_POR_CARGA } = await cargar();
    expect(maxCiclosDeMaquina({
      tipo: 'lavadora_mediana', minutos_ciclo: 45, marca_opciones: { dos_ciclos: true },
    })).toBe(MAX_CICLOS_POR_CARGA);
  });

  it('la vuelta extra corre un solo ciclo aunque el modelo dé para dos', async () => {
    const { maxCiclosDeMaquina } = await cargar();
    // Misma lavadora y mismo modelo: lo que cambia es la pasada.
    const dos = { tipo: 'lavadora_mediana', minutos_ciclo: 45, marca_opciones: { dos_ciclos: true } };
    expect(maxCiclosDeMaquina({ ...dos, ciclo_unico: false })).toBe(2);
    expect(maxCiclosDeMaquina({ ...dos, ciclo_unico: true })).toBe(1);
  });

  it('una secadora corre un ciclo aunque tenga tiempo de marca', async () => {
    // Regla del negocio, no de la configuración: un secado es uno. Por eso el
    // tipo se mira antes que los minutos.
    const { maxCiclosDeMaquina } = await cargar();
    expect(maxCiclosDeMaquina({ tipo: 'secadora', minutos_ciclo: null })).toBe(1);
    expect(maxCiclosDeMaquina({ tipo: 'secadora', minutos_ciclo: 30 })).toBe(1);
  });

  it('sin fila no inventa ciclos de más', async () => {
    const { maxCiclosDeMaquina } = await cargar();
    expect(maxCiclosDeMaquina(null)).toBe(1);
    expect(maxCiclosDeMaquina(undefined)).toBe(1);
  });
});

// Secadoras de fichas: S4 (Sec49) da 10 min por ficha y pregunta el programa;
// S2 (Sec50) da 30 y usa su tope.
describe('secadoras de fichas', () => {
  const desde = '2026-10-06T18:00:00.000Z';
  const secadora = (extra = {}) => ({
    ...maquinaEnUso('enlazada'), nombre: 'S4', tipo: 'secadora',
    en_uso_desde: desde, ciclo_minutos: 40, ciclo_elegido_minutos: 30,
    minutos_por_ficha: 10, fichas_para_uso: null, ...extra,
  });

  it('cuántas fichas: programa elegido hacia arriba; tope hacia abajo', () => {
    expect(fichasParaArranque({ minutos_por_ficha: 10, ciclo_elegido_minutos: 10, ciclo_minutos: 40 })).toBe(1);
    expect(fichasParaArranque({ minutos_por_ficha: 10, ciclo_elegido_minutos: 20, ciclo_minutos: 40 })).toBe(2);
    expect(fichasParaArranque({ minutos_por_ficha: 10, ciclo_elegido_minutos: 30, ciclo_minutos: 40 })).toBe(3);
    // Sin programa elegido manda las que caben en el tope, hacia abajo
    // (Sec50: tope 35 con fichas de 30 → una sola).
    expect(fichasParaArranque({ minutos_por_ficha: 30, ciclo_elegido_minutos: null, ciclo_minutos: 30 })).toBe(1);
    expect(fichasParaArranque({ minutos_por_ficha: 30, ciclo_elegido_minutos: null, ciclo_minutos: 35 })).toBe(1);
    expect(fichasParaArranque({ minutos_por_ficha: 30, ciclo_elegido_minutos: null, ciclo_minutos: 60 })).toBe(2);
    // Un tope menor que una ficha igual mete una.
    expect(fichasParaArranque({ minutos_por_ficha: 30, ciclo_elegido_minutos: null, ciclo_minutos: 20 })).toBe(1);
    expect(fichasParaArranque({ minutos_por_ficha: null, ciclo_minutos: 30 })).toBe(0);
  });

  it('al arrancar mete una ficha por pulso, y nunca manda apagar', async () => {
    filas.maquina = secadora();
    await sincronizarSonoff(1);
    expect(driver.encender).toHaveBeenCalledTimes(3);
    expect(driver.apagar).not.toHaveBeenCalled();
  });

  it('el mismo arranque no vuelve a meter fichas aunque se sincronice otra vez', async () => {
    filas.maquina = secadora();
    await sincronizarSonoff(1);
    await sincronizarSonoff(1);
    expect(driver.encender).toHaveBeenCalledTimes(3);
  });

  it('un arranque nuevo sí lleva sus fichas', async () => {
    filas.maquina = secadora({ fichas_para_uso: '2026-10-06T17:00:00.000Z', ciclo_elegido_minutos: 10 });
    await sincronizarSonoff(1);
    expect(driver.encender).toHaveBeenCalledTimes(1);
  });

  it('libre, o esperando arranque sin cronómetro, no se le manda nada', async () => {
    filas.maquina = secadora({ estado: 'disponible', en_uso_desde: null });
    await sincronizarSonoff(1);
    filas.maquina = secadora({ en_uso_desde: null });
    await sincronizarSonoff(1);
    expect(driver.encender).not.toHaveBeenCalled();
    expect(driver.apagar).not.toHaveBeenCalled();
  });

  it('el barrido solo lee: no la adopta como encendida a mano ni le manda órdenes', async () => {
    filas.maquina = secadora({ estado: 'disponible', en_uso_desde: null });
    driver.estado.mockResolvedValueOnce({ ok: true, estado: 'on' });
    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.encender).not.toHaveBeenCalled();
    expect(driver.apagar).not.toHaveBeenCalled();
    expect(filas.maquina.encendida_manual_at).toBeFalsy();
    expect(filas.maquina.estado).toBe('disponible');
  });

  it('si una ficha falla, se detiene y avisa cuántas entraron', async () => {
    filas.maquina = secadora();
    driver.encender
      .mockResolvedValueOnce({ ok: true, estado: 'on' })
      .mockResolvedValueOnce({ ok: false, estado: null, motivo: 'error_red' });
    await sincronizarSonoff(1);
    expect(driver.encender).toHaveBeenCalledTimes(2);
    expect(filas.maquina.sonoff_estado).toBe('error');
    expect(filas.maquina.sonoff_detalle).toMatch(/^Solo entraron 1 de 3 fichas/);
  });
});

describe('límite de eWeLink y avisos', () => {
  it('en el barrido no repite la orden si la lectura en lote ya la muestra como debe', async () => {
    filas.maquina = { ...maquinaEnUso('error'), estado: 'disponible' };
    driver.leidoEnLote.mockReturnValueOnce({ ok: true, estado: 'off' });

    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.apagar).not.toHaveBeenCalled();
    expect(filas.maquina.sonoff_estado).toBe('enlazada');
  });

  it('si una máquina con nota no enciende al primer intento, no avisa todavía', async () => {
    filas.maquina = { ...maquinaEnUso('enlazada'), en_uso_desde: new Date().toISOString(), ciclo_minutos: 22 };
    driver.encender.mockResolvedValueOnce({ ok: false, estado: null, motivo: 'ewelink_limite' });

    await sincronizarSonoff(1);
    expect(notificaciones).toHaveLength(0);
    expect(filas.maquina.sonoff_estado).toBe('error');
  });

  it('si el reintento del barrido enciende, no avisa', async () => {
    filas.maquina = { ...maquinaEnUso('enlazada'), en_uso_desde: new Date().toISOString(), ciclo_minutos: 22 };
    driver.encender.mockResolvedValueOnce({ ok: false, estado: null, motivo: 'error_red' });

    await sincronizarSonoff(1);
    await sincronizarSonoff(1, { reconciliando: true });
    expect(notificaciones).toHaveLength(0);
    expect(filas.maquina.sonoff_estado).toBe('enlazada');
  });

  it('reintenta cada 10 s y, si prende dentro del minuto, no avisa', async () => {
    vi.useFakeTimers();
    filas.maquina = { ...maquinaEnUso('enlazada'), en_uso_desde: new Date().toISOString(), ciclo_minutos: 22 };
    driver.encender
      .mockResolvedValueOnce({ ok: false, estado: null, motivo: 'error_red' })
      .mockResolvedValueOnce({ ok: false, estado: null, motivo: 'error_red' });

    await sincronizarSonoff(1);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(driver.encender).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(driver.encender).toHaveBeenCalledTimes(3);
    expect(filas.maquina.sonoff_estado).toBe('enlazada');

    await vi.advanceTimersByTimeAsync(60_000);
    expect(driver.encender).toHaveBeenCalledTimes(3);
    expect(notificaciones).toHaveLength(0);
  });

  it('si sigue sin prender al acabarse el minuto, avisa una vez', async () => {
    vi.useFakeTimers();
    filas.maquina = { ...maquinaEnUso('enlazada'), en_uso_desde: new Date().toISOString(), ciclo_minutos: 22 };
    driver.encender.mockResolvedValue({ ok: false, estado: null, motivo: 'ewelink_limite' });

    await sincronizarSonoff(1);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(notificaciones).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(notificaciones).toHaveLength(1);
    expect(notificaciones[0][0]).toMatch(/A L8 no le llegó la orden de encender: no se sabe si arrancó\. .*límite de llamadas/);

    /* Se acabó la ventana: no sigue reintentando cada 10 s. */
    const llamadas = driver.encender.mock.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(driver.encender.mock.calls.length).toBe(llamadas);
  });

  it('el barrido no avisa mientras corre la ventana de reintentos', async () => {
    filas.maquina = { ...maquinaEnUso('enlazada'), en_uso_desde: new Date().toISOString(), ciclo_minutos: 22 };
    driver.encender.mockResolvedValue({ ok: false, estado: null, motivo: 'error_red' });

    await sincronizarSonoff(1);
    await sincronizarSonoff(1, { reconciliando: true });
    expect(notificaciones).toHaveLength(0);
  });

  it('si un reintento se cae a medias, el barrido avisa al vencer la ventana', async () => {
    vi.useFakeTimers();
    filas.maquina = { ...maquinaEnUso('enlazada'), en_uso_desde: new Date().toISOString(), ciclo_minutos: 22 };
    driver.encender.mockResolvedValueOnce({ ok: false, estado: null, motivo: 'error_red' });
    await sincronizarSonoff(1);

    /* El reintento agendado sale antes de llegar al final y no agenda otro. */
    const esSimulacion = driver.esSimulacion;
    driver.esSimulacion = () => true;
    await vi.advanceTimersByTimeAsync(10_000);
    driver.esSimulacion = esSimulacion;

    driver.encender.mockResolvedValueOnce({ ok: false, estado: null, motivo: 'error_red' });
    await vi.advanceTimersByTimeAsync(60_000);
    filas.maquina.sonoff_estado = 'error';
    await sincronizarSonoff(1, { reconciliando: true });
    expect(notificaciones).toHaveLength(1);
  });

  it('una falla vieja sin ventana (tras un reinicio) avisa en el barrido', async () => {
    filas.maquina = { ...maquinaEnUso('error'), en_uso_desde: new Date().toISOString(), ciclo_minutos: 22 };
    driver.encender.mockResolvedValueOnce({ ok: false, estado: null, motivo: 'error_red' });

    await sincronizarSonoff(1, { reconciliando: true });
    expect(notificaciones).toHaveLength(1);
  });

  it('si al reintentar el lote la muestra fuera de línea, avisa', async () => {
    filas.maquina = { ...maquinaEnUso('error'), en_uso_desde: new Date().toISOString(), ciclo_minutos: 22 };
    driver.leidoEnLote.mockReturnValueOnce({ ok: false, estado: null, motivo: 'fuera_de_linea' });

    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.encender).not.toHaveBeenCalled();
    expect(notificaciones).toHaveLength(1);
    expect(notificaciones[0][0]).toMatch(/A L8 no le llegó la orden de encender: no se sabe si arrancó\. .*no tiene conexión/);
  });

  it('si el Sonoff no contesta a tiempo (4002), reintenta en el acto', async () => {
    filas.maquina = { ...maquinaEnUso('enlazada'), en_uso_desde: new Date().toISOString(), ciclo_minutos: 22 };
    driver.encender.mockResolvedValueOnce({ ok: false, estado: null, motivo: 'ewelink_4002' });

    await sincronizarSonoff(1);
    expect(driver.encender).toHaveBeenCalledTimes(2);
    expect(filas.maquina.sonoff_estado).toBe('enlazada');
    expect(notificaciones).toHaveLength(0);
  });

  it('otros errores no se reintentan en el acto', async () => {
    filas.maquina = { ...maquinaEnUso('enlazada'), en_uso_desde: new Date().toISOString(), ciclo_minutos: 22 };
    driver.encender.mockResolvedValueOnce({ ok: false, estado: null, motivo: 'error_red' });

    await sincronizarSonoff(1);
    expect(driver.encender).toHaveBeenCalledTimes(1);
  });

  it('si enciende bien, no avisa', async () => {
    filas.maquina = { ...maquinaEnUso('enlazada'), en_uso_desde: new Date().toISOString(), ciclo_minutos: 22 };

    await sincronizarSonoff(1);
    expect(notificaciones).toHaveLength(0);
  });
});

describe('arranca con corriente: corte antes de prender', () => {
  const girbau = (extra = {}) => ({
    ...maquinaEnUso('enlazada'), nombre: 'GIRBAU', arranca_con_corriente: true,
    en_uso_desde: new Date().toISOString(), ...extra,
  });

  it('al iniciar apaga y luego prende', async () => {
    filas.maquina = girbau();
    const orden = [];
    driver.apagar.mockImplementationOnce(async () => { orden.push('off'); return { ok: true, estado: 'off' }; });
    driver.encender.mockImplementationOnce(async () => { orden.push('on'); return { ok: true, estado: 'on' }; });

    await sincronizarSonoff(1);
    expect(orden).toEqual(['off', 'on']);
  });

  it('solo una vez por arranque: otro evento a media carga no la corta', async () => {
    filas.maquina = girbau();
    await sincronizarSonoff(1);
    await sincronizarSonoff(1);
    expect(driver.apagar).toHaveBeenCalledTimes(1);
    expect(driver.encender).toHaveBeenCalledTimes(2);
  });

  it('un arranque nuevo (otro en_uso_desde) vuelve a cortar', async () => {
    filas.maquina = girbau({ en_uso_desde: '2026-12-20T16:00:00.000Z' });
    await sincronizarSonoff(1);
    filas.maquina = { ...filas.maquina, en_uso_desde: '2026-12-20T17:00:00.000Z' };
    await sincronizarSonoff(1);
    expect(driver.apagar).toHaveBeenCalledTimes(2);
  });

  it('el barrido nunca corta', async () => {
    filas.maquina = girbau({ sonoff_estado: 'error' });
    await sincronizarSonoff(1, { reconciliando: true });
    expect(driver.apagar).not.toHaveBeenCalled();
  });

  it('sin la casilla del modelo no corta', async () => {
    filas.maquina = girbau({ arranca_con_corriente: false });
    await sincronizarSonoff(1);
    expect(driver.apagar).not.toHaveBeenCalled();
    expect(driver.encender).toHaveBeenCalledTimes(1);
  });

  it('encendido a mano desde Gestión no corta', async () => {
    filas.maquina = girbau({ encendida_manual_at: new Date().toISOString() });
    await sincronizarSonoff(1);
    expect(driver.apagar).not.toHaveBeenCalled();
  });

  it('otra sincronización a media pausa no manda su on (no acorta el corte)', async () => {
    filas.maquina = girbau();
    let soltarApagado;
    driver.apagar.mockImplementationOnce(() => new Promise((r) => { soltarApagado = () => r({ ok: true, estado: 'off' }); }));

    const primera = sincronizarSonoff(1);
    await vi.waitFor(() => expect(driver.apagar).toHaveBeenCalledTimes(1));
    await sincronizarSonoff(1);
    expect(driver.encender).not.toHaveBeenCalled();

    soltarApagado();
    await primera;
    expect(driver.encender).toHaveBeenCalledTimes(1);
  });

  it('si el corte falla, igual la prende', async () => {
    filas.maquina = girbau();
    driver.apagar.mockResolvedValueOnce({ ok: false, estado: null, motivo: 'ewelink_4002' });
    await sincronizarSonoff(1);
    expect(driver.encender).toHaveBeenCalledTimes(1);
  });
});
