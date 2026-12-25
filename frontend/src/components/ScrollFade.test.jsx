import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import ScrollFade from './ScrollFade';

/** Le da a la fila medidas falsas: jsdom no calcula el layout. */
function medir(fila, { scrollWidth, clientWidth, scrollLeft = 0 }) {
  Object.defineProperty(fila, 'scrollWidth', { configurable: true, value: scrollWidth });
  Object.defineProperty(fila, 'clientWidth', { configurable: true, value: clientWidth });
  fila.scrollLeft = scrollLeft;
}

function montar() {
  render(<ScrollFade className="fila"><button>Todos</button></ScrollFade>);
  const fila = screen.getByRole('button', { name: 'Todos' }).parentElement;
  const degradado = screen.getByTestId('scroll-fade');
  return { fila, degradado };
}

describe('ScrollFade', () => {
  it('pasa la clase a la fila y no bloquea los clics', () => {
    const { fila, degradado } = montar();
    expect(fila).toHaveClass('fila');
    expect(degradado).toHaveClass('pointer-events-none');
  });

  it('enseña el degradado si queda contenido a la derecha', () => {
    const { fila, degradado } = montar();
    medir(fila, { scrollWidth: 600, clientWidth: 300 });
    fireEvent.scroll(fila);
    expect(degradado).toHaveClass('opacity-100');
  });

  it('lo oculta al llegar al final y cuando todo cabe', () => {
    const { fila, degradado } = montar();
    medir(fila, { scrollWidth: 600, clientWidth: 300, scrollLeft: 300 });
    fireEvent.scroll(fila);
    expect(degradado).toHaveClass('opacity-0');

    medir(fila, { scrollWidth: 300, clientWidth: 300 });
    fireEvent(window, new Event('resize'));
    expect(degradado).toHaveClass('opacity-0');
  });
});
