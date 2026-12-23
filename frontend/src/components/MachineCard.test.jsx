import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import MachineCard from './MachineCard';

describe('MachineCard', () => {
  it('máquina disponible muestra su nombre y "Disponible"', () => {
    render(<MachineCard maquina={{ nombre: 'L1', estado: 'disponible' }} />);
    expect(screen.getByText('L1')).toBeInTheDocument();
    expect(screen.getByText('Disponible')).toBeInTheDocument();
  });

  it('solo dice el nombre: ni marca, ni tamaño, ni modelo', () => {
    render(<MachineCard maquina={{ nombre: 'L1', estado: 'disponible', marca: 'LG', modelo: 'WM22WV26SR', tamano: 'mediana' }} />);
    expect(screen.getByText('L1')).toBeInTheDocument();
    expect(screen.queryByText(/LG/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Mediana/)).not.toBeInTheDocument();
    expect(screen.queryByText(/WM22WV26SR/)).not.toBeInTheDocument();
  });

  it('sin marca ni tamaño no agrega nada debajo del nombre', () => {
    render(<MachineCard maquina={{ nombre: 'L1', estado: 'disponible' }} />);
    expect(screen.queryByText(/·/)).not.toBeInTheDocument();
  });

  it('máquina en mantenimiento lo indica', () => {
    render(<MachineCard maquina={{ nombre: 'L2', estado: 'mantenimiento' }} />);
    expect(screen.getByText('Mantenimiento')).toBeInTheDocument();
  });

  it('en uso muestra el folio y el cliente con apellido abreviado', () => {
    render(
      <MachineCard
        maquina={{ nombre: 'L1', estado: 'en_uso', tipo: 'lavadora_mediana', tiempo_restante: '12:00' }}
        nota={{ folio: '0123-080726', tipo_servicio: 'POR_ENCARGO', cliente_nombre: 'Ana', cliente_apellido: 'López' }}
      />
    );
    expect(screen.getByText('#0123')).toBeInTheDocument();
    expect(screen.getByText('Ana L.')).toBeInTheDocument();
  });

  it('en uso con Por Encargo de Mostrador muestra el nombre que se le puso', () => {
    render(
      <MachineCard
        maquina={{ nombre: 'L1', estado: 'en_uso', tipo: 'lavadora_mediana' }}
        nota={{ folio: '0124-080726', tipo_servicio: 'POR_ENCARGO', cliente_nombre: null, referencia: 'Don Pepe' }}
      />
    );
    expect(screen.getByText('Don Pepe')).toBeInTheDocument();
  });

  it('en uso con autoservicio sin referencia muestra "Mostrador"', () => {
    render(
      <MachineCard
        maquina={{ nombre: 'L1', estado: 'en_uso', tipo: 'lavadora_mediana' }}
        nota={{ folio: '0200-080726', tipo_servicio: 'AUTOSERVICIO' }}
      />
    );
    expect(screen.getByText('Mostrador')).toBeInTheDocument();
  });

  it('en uso con autoservicio y referencia muestra la referencia', () => {
    render(
      <MachineCard
        maquina={{ nombre: 'L1', estado: 'en_uso', tipo: 'lavadora_mediana' }}
        nota={{ folio: '0200-080726', tipo_servicio: 'AUTOSERVICIO', referencia: 'Gorra' }}
      />
    );
    expect(screen.getByText('Gorra')).toBeInTheDocument();
    expect(screen.queryByText('Mostrador')).not.toBeInTheDocument();
  });

  // El siguiente paso lo marca el servidor en `lavadoras_con_secado_ids`: son
  // las lavadoras que encadenan el secado. Hoy solo las de Autoservicio; una
  // nota Por Encargo nunca las trae, su lavadora finaliza la carga.
  const lavadoraTerminada = {
    id: 7, nombre: 'L1', estado: 'en_uso', tipo: 'lavadora_mediana', necesita_terminar_ciclo: true,
  };

  it('una lavadora cuya carga aún debe secar ofrece iniciar el secado y avisa al hacer clic', async () => {
    const onTerminarCiclo = vi.fn();
    render(
      <MachineCard
        maquina={lavadoraTerminada}
        nota={{ folio: '0123-080726', tipo_servicio: 'AUTOSERVICIO', lavadoras_con_secado_ids: [7] }}
        onTerminarCiclo={onTerminarCiclo}
      />
    );

    const boton = screen.getByRole('button', { name: 'INICIAR SECADO' });
    await userEvent.click(boton);
    expect(onTerminarCiclo).toHaveBeenCalledWith(lavadoraTerminada);
  });

  // Por Encargo: la ropa se queda en el local, así que la lavadora cierra su
  // carga y la secadora se asigna y arranca aparte, desde Salidas. El servidor
  // no marca sus lavadoras, y la tarjeta no ofrece pasar a secado.
  it('una lavadora de Por Encargo finaliza la carga en vez de pasar a secado', () => {
    render(
      <MachineCard
        maquina={lavadoraTerminada}
        nota={{ folio: '0123-080726', tipo_servicio: 'POR_ENCARGO', lavadoras_con_secado_ids: [] }}
      />
    );
    expect(screen.getByRole('button', { name: 'FINALIZAR CARGA' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'INICIAR SECADO' })).not.toBeInTheDocument();
  });

  // Segundo ciclo de la misma carga: la ropa necesita dos ciclos de 15 min y al
  // terminar el primero la máquina se queda sin corriente hasta re-armarla.
  const nota = { folio: '0123-080726', tipo_servicio: 'AUTOSERVICIO' };

  // El siguiente ciclo repite los pasos del primero: la máquina se quedó sin
  // corriente al terminar, así que primero se enciende y solo después se
  // arranca el cronómetro. Por eso la tarjeta de "finalizó" NO ofrece
  // "Iniciar ciclo": primero hay que darle corriente.
  it('al terminar un ciclo con ciclos por correr, ofrece encender la máquina', async () => {
    const onEncender = vi.fn();
    render(
      <MachineCard
        maquina={{ ...lavadoraTerminada, puede_otro_ciclo: true, espera_otro_ciclo: 0,
                   ciclos_carga: 1, ciclos_max: 2 }}
        nota={nota}
        onEncender={onEncender}
      />
    );

    expect(screen.getByText('Ciclo 1 de 2')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'ENCENDER MÁQUINA' }));
    expect(onEncender).toHaveBeenCalled();
  });

  it('ya encendida, el botón pasa a Iniciar ciclo y pide que la arranquen', async () => {
    const onOtroCiclo = vi.fn();
    render(
      <MachineCard
        maquina={{ id: 7, nombre: 'L1', estado: 'en_uso', tipo: 'lavadora_mediana',
                   esperando_arranque: true, ciclos_carga: 1, ciclos_max: 2 }}
        nota={nota}
        onOtroCiclo={onOtroCiclo}
      />
    );

    expect(screen.getByText('Encendida')).toBeInTheDocument();
    expect(screen.getByText(/Arráncala con su botón/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'INICIAR CICLO' }));
    expect(onOtroCiclo).toHaveBeenCalled();
  });

  it('durante la pausa sin corriente el botón cuenta atrás y no se puede pulsar', async () => {
    const onEncender = vi.fn();
    render(
      <MachineCard
        maquina={{ ...lavadoraTerminada, puede_otro_ciclo: true, espera_otro_ciclo: 7,
                   ciclos_carga: 1, ciclos_max: 2 }}
        nota={nota}
        onEncender={onEncender}
      />
    );

    const boton = screen.getByRole('button', { name: 'ENCENDER EN 7s' });
    expect(boton).toBeDisabled();
    await userEvent.click(boton);
    expect(onEncender).not.toHaveBeenCalled();
  });

  // Con el ciclo en marcha el contador también se ve: saber si la máquina va a
  // repetir sirve mientras lava, no solo cuando ya terminó.
  it('la tarjeta con el temporizador en marcha dice en qué ciclo va', () => {
    render(
      <MachineCard
        maquina={{ id: 7, nombre: 'L1', estado: 'en_uso', tipo: 'lavadora_mediana',
                   progreso: 0.4, tiempo_restante: '07:12', ciclos_carga: 2, ciclos_max: 2 }}
        nota={nota}
      />
    );

    expect(screen.getByText('07:12')).toBeInTheDocument();
    expect(screen.getByText('Ciclo 2 de 2')).toBeInTheDocument();
  });

  it('lavando con un único ciclo tampoco enseña el contador', () => {
    render(
      <MachineCard
        maquina={{ id: 8, nombre: 'S1', estado: 'en_uso', tipo: 'secadora',
                   progreso: 0.4, tiempo_restante: '07:12', ciclos_carga: 1, ciclos_max: 1 }}
        nota={nota}
      />
    );

    expect(screen.queryByText(/^Ciclo /)).not.toBeInTheDocument();
  });

  // Una lavadora sin tiempo de marca corre un ciclo (`ciclos_max: 1`): no hay contador.
  it('con un único ciclo no enseña el contador: "Ciclo 1 de 1" no dice nada', () => {
    render(
      <MachineCard
        maquina={{ ...lavadoraTerminada, puede_otro_ciclo: false, ciclos_carga: 1, ciclos_max: 1 }}
        nota={nota}
      />
    );

    expect(screen.queryByText(/^Ciclo /)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'FINALIZAR CARGA' })).toBeInTheDocument();
  });

  it('agotados los ciclos, el MISMO botón pasa a finalizar: nunca hay dos', () => {
    render(
      <MachineCard maquina={{ ...lavadoraTerminada, puede_otro_ciclo: false }} nota={nota} />
    );

    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.queryByRole('button', { name: /INICIAR CICLO/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'FINALIZAR CARGA' })).toBeInTheDocument();
  });

  it('en el primer ciclo hay un solo botón, y es el de encender', () => {
    render(
      <MachineCard
        maquina={{ ...lavadoraTerminada, puede_otro_ciclo: true, espera_otro_ciclo: 0,
                   ciclos_carga: 1, ciclos_max: 2 }}
        nota={nota}
      />
    );

    expect(screen.getAllByRole('button')).toHaveLength(1);
    expect(screen.getByRole('button', { name: 'ENCENDER MÁQUINA' })).toBeInTheDocument();
  });

  // Una carga que aún debe secar pasa a la secadora en lugar de finalizar, pero
  // el segundo ciclo va antes que el secado.
  it('con secado pendiente y ciclos agotados, el botón lleva al secado', () => {
    render(
      <MachineCard
        maquina={{ ...lavadoraTerminada, puede_otro_ciclo: false }}
        nota={{ ...nota, tipo_servicio: 'AUTOSERVICIO', lavadoras_con_secado_ids: [7] }}
      />
    );

    expect(screen.getByRole('button', { name: 'INICIAR SECADO' })).toBeInTheDocument();
  });

  it('con secado pendiente pero ciclos por correr, primero el segundo ciclo', () => {
    render(
      <MachineCard
        maquina={{ ...lavadoraTerminada, puede_otro_ciclo: true, espera_otro_ciclo: 0,
                   ciclos_carga: 1, ciclos_max: 2 }}
        nota={{ ...nota, lavadoras_con_secado_ids: [7] }}
      />
    );

    expect(screen.getByRole('button', { name: 'ENCENDER MÁQUINA' })).toBeInTheDocument();
  });

  it('muestra el error del servidor si el siguiente ciclo no se pudo iniciar', () => {
    render(
      <MachineCard
        maquina={{ ...lavadoraTerminada, puede_otro_ciclo: true, espera_otro_ciclo: 0 }}
        nota={nota}
        errorOtroCiclo="Esta carga ya corrió sus 2 ciclos."
      />
    );

    expect(screen.getByText('Esta carga ya corrió sus 2 ciclos.')).toBeInTheDocument();
  });

  it('un AUTOSERVICIO con secadora también pasa a secado, no finaliza la carga', () => {
    render(
      <MachineCard
        maquina={lavadoraTerminada}
        nota={{ folio: '0200-080726', tipo_servicio: 'AUTOSERVICIO', lavadoras_con_secado_ids: [7] }}
      />
    );
    expect(screen.getByRole('button', { name: 'INICIAR SECADO' })).toBeInTheDocument();
  });

  it('una lavadora cuya carga no lleva secado finaliza la carga', () => {
    render(
      <MachineCard
        maquina={lavadoraTerminada}
        nota={{ folio: '0200-080726', tipo_servicio: 'AUTOSERVICIO', lavadoras_con_secado_ids: [] }}
      />
    );
    expect(screen.getByRole('button', { name: 'FINALIZAR CARGA' })).toBeInTheDocument();
  });

  it('con onClick es un botón accionable y no dispara el ciclo', async () => {
    const onClick = vi.fn();
    render(<MachineCard maquina={{ nombre: 'L1', estado: 'disponible' }} onClick={onClick} />);
    await userEvent.click(screen.getByRole('button'));
    expect(onClick).toHaveBeenCalledTimes(1);
  });
  // Con cronómetro: cuenta hacia arriba y Finalizar siempre está a la vista.
  describe('con cronómetro', () => {
    const lg = { id: 7, nombre: 'L1', estado: 'en_uso', tipo: 'lavadora_mediana', cronometro: true, tiempo_restante: '03:20', progreso: 0.1 };

    it('muestra el tiempo que lleva y el botón de finalizar', async () => {
      const onTerminarCiclo = vi.fn();
      render(<MachineCard maquina={lg} nota={{ id: 1, tipo_servicio: 'POR_ENCARGO' }} onTerminarCiclo={onTerminarCiclo} />);
      expect(screen.getByText('03:20')).toBeInTheDocument();
      await userEvent.click(screen.getByRole('button', { name: 'FINALIZAR' }));
      expect(onTerminarCiclo).toHaveBeenCalledTimes(1);
    });

    it('si su carga encadena secado, el botón lleva al secado', () => {
      render(<MachineCard maquina={lg} nota={{ id: 1, tipo_servicio: 'AUTOSERVICIO', lavadoras_con_secado_ids: [7] }} />);
      expect(screen.getByRole('button', { name: 'INICIAR SECADO' })).toBeInTheDocument();
    });

    it('al llegar al tope avisa que se finaliza sola', () => {
      render(<MachineCard maquina={{ ...lg, tope_alcanzado: true }} nota={{ id: 1, tipo_servicio: 'POR_ENCARGO' }} />);
      expect(screen.getByText(/se finaliza sola/)).toBeInTheDocument();
    });
  });

  it('con onNombreClick, tocar el nombre lleva al uso y no abre la nota', async () => {
    const onNombreClick = vi.fn();
    const onClick = vi.fn();
    render(
      <MachineCard
        maquina={{ id: 7, nombre: 'L1 SAM', estado: 'en_uso' }}
        nota={{ id: 1, folio: '0762', tipo_servicio: 'AUTOSERVICIO' }}
        onClick={onClick}
        onNombreClick={onNombreClick}
      />,
    );
    await userEvent.click(screen.getByRole('button', { name: 'Ver el uso de L1 SAM' }));
    expect(onNombreClick).toHaveBeenCalledWith(expect.objectContaining({ id: 7 }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it('sin onNombreClick, el nombre es solo texto', () => {
    render(<MachineCard maquina={{ nombre: 'L1', estado: 'disponible' }} />);
    expect(screen.queryByRole('button', { name: /Ver el uso/ })).toBeNull();
  });
});
