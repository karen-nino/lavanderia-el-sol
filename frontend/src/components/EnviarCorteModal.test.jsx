import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const logout = vi.fn();
const navigate = vi.fn();
vi.mock('../context/AuthContext', () => ({ useAuth: () => ({ logout }) }));
vi.mock('react-router-dom', async (orig) => ({ ...(await orig()), useNavigate: () => navigate }));
import EnviarCorteModal from './EnviarCorteModal';

const corte = {
  abierta_at: '2026-12-18T15:00:00Z', cerrada_at: '2026-12-18T23:00:00Z', usuario_apertura: 'Ana',
  usuario_cierre: 'Ana', monto_inicial: 500, ventas: 0, ventas_desglose: { total: 0, efectivo: 0, transferencia: 0, tarjeta: 0 },
  ingresos: {}, entradas: 0, salidas: 0, esperado: 500, contado: 500, diferencia: 0, caja_final: 500, sobre: 0,
  spe_debe: 0, movimientos: [],
};

/** Simula que la app se va (WhatsApp) o vuelve. */
function visibilidad(estado) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => estado });
  act(() => { document.dispatchEvent(new Event('visibilitychange')); });
}

const onCerrar = vi.fn();
const renderModal = () => render(
  <MemoryRouter><EnviarCorteModal corte={corte} telefono="9615791159" sucursal="Zapopan" onCerrar={onCerrar} /></MemoryRouter>
);

beforeEach(() => { logout.mockReset(); navigate.mockReset(); onCerrar.mockReset(); visibilidad('visible'); });
afterEach(() => { vi.useRealTimers(); });

describe('EnviarCorteModal', () => {
  it('al principio solo ofrece Enviar, con el número', () => {
    renderModal();
    expect(screen.getByText('Caja cerrada')).toBeInTheDocument();
    expect(screen.getByText('96 1579 1159')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Enviar' }).getAttribute('href')).toContain('api.whatsapp.com/send');
    expect(screen.queryByRole('button', { name: /Cerrar sesión/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Listo' })).toBeNull();
  });

  it('al volver de WhatsApp dice Corte listo y deja cerrar sesión', () => {
    renderModal();
    fireEvent.click(screen.getByRole('link', { name: 'Enviar' }));
    visibilidad('hidden');
    visibilidad('visible');
    expect(screen.getByText('Corte listo')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Abrir WhatsApp de nuevo' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Cerrar sesión/ }));
    expect(logout).toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith('/login');
  });

  it('si la app nunca se fue, a los 5 s igual deja cerrar sesión', () => {
    vi.useFakeTimers();
    renderModal();
    fireEvent.click(screen.getByRole('link', { name: 'Enviar' }));
    expect(screen.queryByRole('button', { name: /Cerrar sesión/ })).toBeNull();
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.getByRole('button', { name: /Cerrar sesión/ })).toBeInTheDocument();
  });

  it('la X cierra sin cerrar sesión', () => {
    renderModal();
    fireEvent.click(screen.getByRole('button', { name: 'Cerrar' }));
    expect(onCerrar).toHaveBeenCalled();
    expect(logout).not.toHaveBeenCalled();
  });
});
