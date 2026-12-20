import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import CargandoPagina from './CargandoPagina';

describe('CargandoPagina', () => {
  it('avisa que está cargando y gira el arco en el azul de la app', () => {
    const { container } = render(<CargandoPagina />);
    expect(screen.getByRole('status')).toHaveTextContent('Cargando…');
    expect(container.querySelector('svg')).toHaveClass('text-blue');
    expect(container.querySelector('path[class*="spin"]')).not.toBeNull();
  });

  it('dentro de una tarjeta (llenar={false}) no agrega relleno ni centra en la pantalla', () => {
    const { container } = render(<main><CargandoPagina llenar={false} /></main>);
    const raiz = container.querySelector('main > div');
    expect(raiz.className).toBe('');
    expect(raiz.style.minHeight).toBe('');
  });
});
