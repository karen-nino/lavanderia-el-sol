import { useEffect, useRef, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { toBlob } from 'html-to-image';
import { etiquetaProducto, ordenProducto, seVendePorUnidad, esPolvo } from '../lib/formatoInventario';
import { api } from '../lib/api';
import { ES_DEMO } from '../lib/entorno';
import { maquinasDeCarga, cargaVisibleEnTicket } from '../lib/ticketCargas';
import { notaAlPieDeTicket } from '../lib/ticketNotaPie';
import { formaPagoLabel } from '../lib/formasPago';
import { cobroAparteEncargo } from '../lib/cobroProductos';
import CargandoPagina from '../components/CargandoPagina';

const BADGE_TIPO_SERVICIO = {
  AUTOSERVICIO: 'Autoservicio',
  EDREDON:      'Edredón',
  POR_ENCARGO:  'Por encargo',
  PRODUCTOS:    'Productos',
};


// Tamaño de la carga tal como se nombra al cliente.
const TAMANO_CARGA_LABEL = { chico: 'Chico', mediano: 'Mediano', grande: 'Grande', jumbo: 'Jumbo' };

function fmtMonto(n) {
  return n != null ? `$${Number(n).toFixed(2)}` : '—';
}

/** Lo que el cliente ve de una carga Por Encargo: su tamaño (o el del edredón). */
function tamanoCargaTxt(cg) {
  if (String(cg.tipo_prenda ?? '').toUpperCase() === 'EDREDON') {
    return cg.tamano_edredon ? `Edredón · ${cg.tamano_edredon}` : 'Edredón';
  }
  return TAMANO_CARGA_LABEL[cg.tamano] ?? null;
}

/** Nombre del renglón: en Autoservicio "Máquina", en los demás "Carga". */
const etiquetaCarga = (cg, tipoServicio) =>
  `${tipoServicio === 'AUTOSERVICIO' ? 'Máquina' : 'Carga'} ${cg.orden}`;

/** Costo real de la carga: máquinas (con fichas de más) + productos + ajuste. */
function costoDeCarga(cg) {
  const prods = (cg.productos ?? []).reduce((s, p) => s + Number(p.subtotal ?? 0), 0);
  return Number(cg.precio_lavadora) + Number(cg.precio_secadora)
    + Number(cg.precio_fichas_extra ?? 0) + Number(cg.ajuste ?? 0) + prods;
}

/**
 * Abonos vivos de la nota, solo si todavía debe (una nota liquidada no tiene
 * saldo que explicar).
 */
function abonosDeNota(nota) {
  if (nota.estado_pago === 'PAGADO') return [];
  return (nota.abonos ?? []).filter(a => a.revertido_at == null);
}
function totalAbonado(nota) {
  return abonosDeNota(nota).reduce((s, a) => s + Number(a.monto), 0);
}

/**
 * Productos que se venden por unidad (marca y polvo): se cobran encima del
 * servicio y se listan aparte; el granel y la bolsa van dentro.
 */
function marcaDeCarga(cg) {
  return (cg.productos ?? [])
    .filter(seVendePorUnidad)
    .reduce((s, p) => s + Number(p.subtotal ?? 0), 0);
}

/**
 * Lo que el cliente paga por la carga: en Por Encargo con precio de servicio,
 * ese precio más lo que se vende por unidad (el ajuste va aparte); si no, el
 * costo real.
 */
function precioDeCarga(cg, esEncargo) {
  if (esEncargo && cg.tope_carga != null) {
    return Number(cg.tope_carga) + Number(cg.ajuste ?? 0) + marcaDeCarga(cg);
  }
  return costoDeCarga(cg);
}

/** Unidad de un producto en texto ("2 botellas", "3 medidas"). */
function unidadProdTxt(p) {
  const n = Number(p.cantidad);
  if (p.unidad === 'pieza') return n === 1 ? 'pieza' : 'piezas';
  if (p.unidad === 'botella') {
    // Marca y polvo, por pieza; el granel líquido, por botella.
    if (seVendePorUnidad(p)) return n === 1 ? 'pieza' : 'piezas';
    return n === 1 ? 'botella' : 'botellas';
  }
  return n === 1 ? 'medida' : 'medidas';
}
function nombreProd(p) {
  return etiquetaProducto(p) + (p.tipo_liquido === 'granel' && !esPolvo(p) ? ' · Granel' : '');
}

/** Fecha como en un recibo impreso: 04/09/2026 14:08 (24 h). */
function fmtFecha(iso) {
  if (!iso) return '—';
  return new Date(iso).toLocaleDateString('es-MX', {
    day: '2-digit', month: '2-digit', year: 'numeric',
  });
}

function fmtFechaHora(iso) {
  if (!iso) return '—';
  // hourCycle 'h23' y no hour12: false, que puede imprimir 24:00.
  const hora = new Date(iso).toLocaleTimeString('es-MX', {
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  return `${fmtFecha(iso)} ${hora}`;
}

// El recibo imita un ticket de caja: monoespaciado, mayúsculas, guiones y
// columnas alineadas. La fuente es la del sistema (`font-mono`): el PNG se
// rasteriza con skipFonts y una fuente web saldría cambiada.

/** Renglón de dos columnas: rótulo a la izquierda, dato a la derecha. */
function Linea({ label, value, fuerte }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <span className="uppercase">{label}</span>
      <span className={`text-right whitespace-nowrap ${fuerte ? 'font-bold' : ''}`}>{value}</span>
    </div>
  );
}

/** Sello del pago bajo el total: PAGADA en verde, PENDIENTE en ámbar, CANCELADA en gris. */
function SelloPago({ nota }) {
  const [texto, color] = nota.estado === 'CANCELADA'
    ? ['CANCELADA', 'text-gray-500']
    : nota.estado_pago === 'PAGADO'
      ? ['PAGADA', 'text-green-600']
      : ['PENDIENTE', 'text-amber-600'];
  return (
    <div className="flex justify-end px-1.5 pt-3">
      <span className={`-rotate-6 rounded border-2 border-current px-2.5 py-1.5 text-[14px] font-bold leading-none tracking-[0.14em] outline outline-1 outline-current outline-offset-2 opacity-[.85] ${color}`}>
        {texto}
      </span>
    </div>
  );
}

/** Línea de guiones entre bloques. */
function Corte() {
  return <div className="my-2 border-t border-dashed border-black/70" />;
}

/** Hilera de asteriscos que cierra el total, recortada al ancho del papel. */
function Asteriscos() {
  return (
    <p className="my-2 overflow-hidden whitespace-nowrap text-center leading-none" aria-hidden="true">
      {'*'.repeat(80)}
    </p>
  );
}

/**
 * Productos sueltos que se cobran. En Por Encargo solo lo cobrado encima del
 * servicio: marca, polvo y las bolsas de más (con su cantidad e importe); el
 * granel y las bolsas incluidas los paga el servicio y no se listan.
 */
function sueltosCobrados(nota, productos) {
  if (nota.tipo_servicio !== 'POR_ENCARGO') return productos;
  return productos
    .map(p => {
      const cobrado = cobroAparteEncargo(nota, p);
      if (cobrado === Number(p.subtotal)) return p;
      return { ...p, cantidad: Math.round(cobrado / Number(p.precio_unitario)) || 0, subtotal: cobrado };
    })
    .filter(p => Number(p.subtotal) > 0);
}

/** Texto plano del ticket para WhatsApp, con el mismo desglose que el recibo. */
function armarTextoTicket(nota, rfc, notaPie) {
  const L = ['*Lavandería El Sol*'];
  const porDefinir = nota.estado !== 'CANCELADA' && (nota.cargas ?? []).some(cg => cg.secadora_por_definir);
  // Misma cabecera que el recibo: dirección de la sucursal y R.F.C. (texto libre).
  if (nota.sucursal_direccion) L.push(nota.sucursal_direccion);
  if (rfc) L.push(rfc);
  L.push(`Nota: ${nota.folio ?? `#${nota.id}`}`);

  if (nota.cliente_nombre) {
    const apellido = nota.cliente_apellido ? ` ${nota.cliente_apellido}` : '';
    L.push(`Cliente: ${nota.cliente_nombre}${apellido}`);
  } else if (nota.tipo_servicio === 'POR_ENCARGO' && nota.referencia) {
    // Mostrador con nombre: se imprime para reconocer la nota al entregar.
    L.push(`Cliente: ${nota.referencia}`);
  }
  // En Por Encargo el tipo no se repite: cada línea del desglose lo nombra.
  const esEncargo = nota.tipo_servicio === 'POR_ENCARGO';
  if (!esEncargo) {
    L.push(`Tipo: ${BADGE_TIPO_SERVICIO[nota.tipo_servicio] ?? nota.tipo_servicio}`);
  }
  L.push(`Método de pago: ${formaPagoLabel(nota.forma_pago) || 'Pendiente'}`);

  // Líneas de una carga (máquinas, productos y ajuste). En Autoservicio sin
  // encabezado: cada máquina es una línea con su precio.
  const volcarCarga = cg => {
    const conEncabezado = nota.tipo_servicio !== 'AUTOSERVICIO';
    if (conEncabezado) L.push(`${etiquetaCarga(cg, nota.tipo_servicio)}:`);
    const vineta = conEncabezado ? '  • ' : '';
    maquinasDeCarga(cg, nota.tipo_servicio).forEach(m => {
      L.push(`${vineta}${m.cantidad ?? 1} x ${m.nombre}${m.tipo ? ` (${m.tipo})` : ''} — ${m.porDefinir && porDefinir ? 'Por definir' : fmtMonto(m.precio)}`);
    });
    // Las medidas son internas: no salen en el ticket.
    (cg.productos ?? []).filter(p => p.unidad !== 'medida')
      .sort((a, b) => ordenProducto(a) - ordenProducto(b)).forEach(p => {
      const monto = p.es_por_medida && Number(p.subtotal) === 0 ? 'Incluido' : fmtMonto(p.subtotal);
      L.push(`  • ${nombreProd(p)} x${p.cantidad} ${unidadProdTxt(p)} — ${monto}`);
    });
    if (Number(cg.ajuste)) {
      L.push(`  • Ajuste: ${Number(cg.ajuste) > 0 ? '+' : ''}${fmtMonto(cg.ajuste)}`);
    }
  };

  // Las cargas sin nada que cobrar no se listan (como en el recibo).
  const cargas      = (nota.cargas ?? []).filter(cg => cargaVisibleEnTicket(cg, nota.tipo_servicio));
  // En Autoservicio todas las máquinas van en una lista; en los demás, lo
  // agregado después va en un bloque aparte.
  const unaSolaLista = nota.tipo_servicio === 'AUTOSERVICIO';
  const originales  = unaSolaLista ? cargas : cargas.filter(cg => !cg.es_adicional);
  const adicionales = unaSolaLista ? []     : cargas.filter(cg => cg.es_adicional);

  // Por Encargo: una línea por servicio cobrado; los demás, carga por carga.
  const volcarBloque = lista => {
    if (esEncargo) {
      lista.forEach(cg => {
        const tam = tamanoCargaTxt(cg);
        // Sin los productos de marca: llevan su propia línea.
        L.push(`1 x Servicio por encargo${tam ? ` · ${tam}` : ''}`
             + ` — ${fmtMonto(precioDeCarga(cg, true) - marcaDeCarga(cg))}`);
        (cg.productos ?? []).filter(seVendePorUnidad).forEach(p => {
          L.push(`${p.cantidad} x ${nombreProd(p)} — ${fmtMonto(p.subtotal)}`);
        });
      });
      return;
    }
    lista.forEach(volcarCarga);
  };

  if (originales.length > 0) {
    L.push('', '*Desglose*');
    volcarBloque(originales);
  }
  if (adicionales.length > 0) {
    L.push('', '*Adicional*');
    volcarBloque(adicionales);
  }

  // Como el recibo (prodsNota): en Por Encargo solo lo cobrado encima.
  const productos = sueltosCobrados(nota, (nota.productos ?? []).filter(p => p.unidad !== 'medida'))
    .sort((a, b) => ordenProducto(a) - ordenProducto(b));
  if (productos.length > 0) {
    L.push('', '*Productos*');
    productos.forEach(p => {
      const monto = p.es_por_medida && Number(p.subtotal) === 0 ? 'Incluido' : fmtMonto(p.subtotal);
      L.push(`  • ${nombreProd(p)} x${p.cantidad} ${unidadProdTxt(p)} — ${monto}`);
    });
  }

  if (Number(nota.ajuste)) {
    L.push('', `Ajuste: ${Number(nota.ajuste) > 0 ? '+' : ''}${fmtMonto(nota.ajuste)}`);
  }

  L.push('', `*Total: ${fmtMonto(nota.precio_total)}*`);
  if (porDefinir) L.push('+ secadora por definir');
  // Lo abonado y lo que resta.
  const abonos = abonosDeNota(nota);
  if (abonos.length > 0) {
    abonos.forEach(ab => {
      L.push(`Abono ${fmtFecha(ab.created_at)} (${formaPagoLabel(ab.forma_pago)}): ${fmtMonto(ab.monto)}`);
    });
    const abonado = totalAbonado(nota);
    L.push(`Abonado: ${fmtMonto(abonado)}`);
    L.push(`*Resta: ${fmtMonto(Math.max(0, Number(nota.precio_total) - abonado))}*`);
  }
  L.push('', '¡Gracias por su preferencia!');
  if (notaPie) L.push('', notaPie);
  return L.join('\n');
}

export default function TicketNota() {
  const { id } = useParams();
  const navigate = useNavigate();

  const [nota, setNota]       = useState(null);
  // R.F.C. (encabezado) y notas al pie (Ajustes); vacíos no se muestran.
  const [rfcNegocio, setRfcNegocio] = useState('');
  // Una nota al pie por tipo de servicio.
  const [notasPie, setNotasPie] = useState({ autoservicio: '', encargo: '', productos: '' });
  const [loading, setLoading] = useState(true);
  const [error, setError]     = useState('');
  // Teléfono capturado a mano para mandar el ticket (sin cliente).
  const [telefonoManual, setTelefonoManual] = useState('');
  // El recibo que se convierte en imagen para mandar por WhatsApp.
  const reciboRef = useRef(null);
  const [enviando, setEnviando] = useState(false);
  const [avisoEnvio, setAvisoEnvio] = useState('');
  // Demo: a quién se "mandó" el ticket, que no sale (los teléfonos de la demo
  // podrían ser de alguien).
  const [envioSimulado, setEnvioSimulado] = useState('');
  // Sin cliente, el teléfono se pide en un modal al tocar WhatsApp.
  const [pidiendoTelefono, setPidiendoTelefono] = useState(false);

  const notaPie = notaAlPieDeTicket(nota?.tipo_servicio, notasPie);

  useEffect(() => {
    let activo = true;
    // Los ajustes son secundarios: si fallan, el ticket se muestra igual.
    api.get('/ajustes')
      .then(cfg => {
        if (!activo) return;
        setRfcNegocio(cfg?.rfc ?? '');
        setNotasPie({
          autoservicio: cfg?.ticket_nota_autoservicio ?? '',
          encargo:      cfg?.ticket_nota_encargo ?? '',
          productos:    cfg?.ticket_nota_productos ?? '',
        });
      })
      .catch(() => {});
    api.get(`/notas/${id}`)
      .then(data => {
        if (!activo) return;
        setNota(data);
        // El teléfono ya guardado en la nota, si lo hay.
        if (data?.telefono) setTelefonoManual(String(data.telefono));
      })
      .catch(err => { if (activo) setError(err.message); })
      .finally(() => { if (activo) setLoading(false); });
    return () => { activo = false; };
  }, [id]);

  // Guarda el teléfono en la nota (sin bloquear el envío).
  async function guardarTelefonoEnNota() {
    const digits = String(telefonoManual || '').replace(/\D/g, '');
    if (nota?.cliente_telefono || digits === String(nota?.telefono ?? '')) return;
    try {
      await api.patch(`/notas/${id}/telefono`, { telefono: digits });
      setNota(prev => (prev ? { ...prev, telefono: digits || null } : prev));
    } catch { /* no bloquear por esto */ }
  }

  // El del cliente o el capturado a mano.
  const telefonoDestino = nota?.cliente_telefono || telefonoManual;
  const telefonoDigits  = String(telefonoDestino || '').replace(/\D/g, '');
  const puedeEnviar     = telefonoDigits.length >= 10;
  // Sin cliente, primero se pide el número.
  const pideTelefono    = !nota?.cliente_telefono;

  // Los dos botones de WhatsApp: con cliente manda directo; sin él, abre el modal.
  function pedirEnvio() {
    if (enviando) return;
    if (pideTelefono) { setAvisoEnvio(''); setPidiendoTelefono(true); return; }
    enviarPorWhatsapp();
  }

  // El recibo como PNG, a escala 2 para que se lea al ampliarlo.
  async function ticketComoPng() {
    const nodo = reciboRef.current;
    if (!nodo) return null;
    // skipFonts: la hoja de Google Fonts es de otro origen (SecurityError).
    const blob = await toBlob(nodo, {
      pixelRatio: 2, backgroundColor: '#ffffff', cacheBust: true, skipFonts: true,
    });
    if (!blob) return null;
    return new File([blob], `ticket-${nota.folio ?? nota.id}.png`, { type: 'image/png' });
  }

  // Manda el ticket como imagen. En el celular abre la hoja de compartir con el
  // PNG (wa.me no lleva imágenes). En escritorio descarga el PNG y abre el chat
  // con el ticket en texto.
  async function enviarPorWhatsapp() {
    if (!puedeEnviar || enviando) return;
    setPidiendoTelefono(false);
    setEnviando(true);
    setAvisoEnvio('');
    guardarTelefonoEnNota(); // best-effort, no bloquea el envío
    if (ES_DEMO) {
      setEnvioSimulado(nota.cliente_nombre || telefonoDestino);
      setEnviando(false);
      return;
    }
    try {
      const archivo = await ticketComoPng();
      if (archivo && navigator.canShare?.({ files: [archivo] })) {
        await navigator.share({ files: [archivo], title: `Ticket ${nota.folio ?? `#${nota.id}`}` });
        return;
      }
      if (archivo) {
        const url = URL.createObjectURL(archivo);
        const a = document.createElement('a');
        a.href = url;
        a.download = archivo.name;
        a.click();
        URL.revokeObjectURL(url);
        setAvisoEnvio('Se descargó el ticket en imagen: adjúntalo en el chat que se abrió.');
      }
      const phone = telefonoDigits.startsWith('52') ? telefonoDigits : `52${telefonoDigits}`;
      const texto = encodeURIComponent(armarTextoTicket(nota, rfcNegocio, notaPie));
      window.open(`https://wa.me/${phone}?text=${texto}`, '_blank', 'noopener,noreferrer');
    } catch (err) {
      // Cancelar la hoja de compartir no es un error que reportar.
      if (err?.name !== 'AbortError') setAvisoEnvio('No se pudo generar la imagen del ticket.');
    } finally {
      setEnviando(false);
    }
  }

  if (loading) {
    return <CargandoPagina />;
  }

  if (error) {
    return (
      <div className="p-6">
        <div className="bg-red-50 border border-red-200 text-red-700 text-sm rounded-lg p-4">{error}</div>
      </div>
    );
  }

  if (!nota) return null;

  const cargas      = nota.cargas ?? [];
  const productos   = [...(nota.productos ?? [])].sort((a, b) => ordenProducto(a) - ordenProducto(b));
  // Productos que se imprimen: sin medidas, y en Por Encargo solo lo cobrado encima.
  const prodsNota   = sueltosCobrados(nota, productos.filter(p => p.unidad !== 'medida'));
  // Cargas del alta (originales) y las agregadas después (adicionales).
  const visibles    = cargas.filter(cg => cargaVisibleEnTicket(cg, nota.tipo_servicio));
  // Autoservicio no usa el bloque "ADICIONAL".
  const unaSolaLista = nota.tipo_servicio === 'AUTOSERVICIO';
  const originales  = unaSolaLista ? visibles : visibles.filter(cg => !cg.es_adicional);
  const adicionales = unaSolaLista ? []       : visibles.filter(cg => cg.es_adicional);
  const esEncargo   = nota.tipo_servicio === 'POR_ENCARGO';

  // Por Encargo: una línea por servicio con su tamaño y su precio.
  const renderBloqueCargas = lista => (
    esEncargo
      ? lista.map(cg => {
          const tam = tamanoCargaTxt(cg);
          // Los de marca, en su propio renglón.
          const marca = (cg.productos ?? []).filter(seVendePorUnidad);
          return (
            <div key={cg.id} className="space-y-2">
              <div className="flex items-baseline justify-between gap-2">
                <span className="flex-1">
                  <span className="inline-block w-9">1</span>
                  SERVICIO POR ENCARGO{tam && ` ${tam.toUpperCase()}`}
                </span>
                <span className="whitespace-nowrap">
                  {fmtMonto(precioDeCarga(cg, true) - marcaDeCarga(cg))}
                </span>
              </div>
              {marca.map(p => (
                <div key={p.id} className="flex items-baseline justify-between gap-2">
                  <span className="flex-1">
                    <span className="inline-block w-9">{p.cantidad}</span>
                    {nombreProd(p).toUpperCase()}
                  </span>
                  <span className="whitespace-nowrap font-bold">{fmtMonto(p.subtotal)}</span>
                </div>
              ))}
            </div>
          );
        })
      : lista.map(renderCarga)
  );

  // Una carga: encabezado con su total y detalle de máquinas, productos y ajuste.
  const renderCarga = cg => {
    const maquinas   = maquinasDeCarga(cg, nota.tipo_servicio);
    const prods      = [...(cg.productos ?? [])].sort((a, b) => ordenProducto(a) - ordenProducto(b));
    const totalCarga = costoDeCarga(cg);

    return (
      <div key={cg.id} className="space-y-2">
        {/* En Autoservicio la máquina es el renglón: sin encabezado. */}
        {nota.tipo_servicio !== 'AUTOSERVICIO' && (
          <div className="flex items-baseline justify-between gap-2 font-bold text-blue">
            <span className="uppercase whitespace-nowrap">{etiquetaCarga(cg, nota.tipo_servicio)}</span>
            <span className="whitespace-nowrap font-bold">{fmtMonto(totalCarga)}</span>
          </div>
        )}
        {maquinas.map((m, i) => (
          <div key={i} className="flex items-baseline justify-between gap-2">
            {/* Cada carga usa a lo más una lavadora y una secadora: de ahí el 1 (las fichas extra llevan las suyas). */}
            <span className="flex-1">
              <span className="inline-block w-9">{m.cantidad ?? 1}</span>
              {m.nombre.toUpperCase()}{m.tipo && ` ${m.tipo.toUpperCase()}`}
            </span>
            <span className="whitespace-nowrap font-bold">{m.porDefinir && nota.estado !== 'CANCELADA' ? 'POR DEFINIR' : fmtMonto(m.precio)}</span>
          </div>
        ))}
        {/* Las medidas son internas. */}
        {prods.filter(p => p.unidad !== 'medida').map(p => (
          <div key={p.id} className="flex items-baseline justify-between gap-2">
            <span className="flex-1">
              <span className="inline-block w-9">{p.cantidad}</span>
              {nombreProd(p).toUpperCase()}
            </span>
            {p.es_por_medida && Number(p.subtotal) === 0
              ? <span className="whitespace-nowrap font-bold">INCLUIDO</span>
              : <span className="whitespace-nowrap font-bold">{fmtMonto(p.subtotal)}</span>}
          </div>
        ))}
        {Number(cg.ajuste) !== 0 && (
          <div className="flex items-baseline justify-between gap-2">
            <span className="flex-1"><span className="inline-block w-9" />AJUSTE</span>
            <span className="whitespace-nowrap font-bold">{Number(cg.ajuste) > 0 ? '+' : ''}{fmtMonto(cg.ajuste)}</span>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="min-h-full bg-slate-100">

      {/* Cabecera */}
      <div className="bg-white border-b-2 border-gray-200">
        <div className="max-w-movil md:max-w-2xl mx-auto px-6 pt-10 md:pt-6 pb-4 flex items-center justify-between gap-4">
          <div className="flex items-center gap-2 min-w-0">
            <button
              onClick={() => navigate(`/notas/${id}`)}
              aria-label="Volver"
              className="flex-shrink-0 w-11 h-11 rounded-full border border-gray-300 bg-white text-gray-800 hover:bg-gray-50 flex items-center justify-center transition duration-200 ease-out active:scale-[1.3] active:bg-white active:shadow-md"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M15 19l-7-7 7-7" />
              </svg>
            </button>
            <h1 className="text-xl font-bold text-gray-900 leading-tight">Ticket</h1>
          </div>
          {/* Atajo para mandar el ticket, igual que el botón del final. */}
          <div className="flex items-center gap-1 flex-shrink-0">
            <button
              onClick={pedirEnvio}
              disabled={enviando || (!pideTelefono && !puedeEnviar)}
              aria-label="Enviar por WhatsApp"
              title="Mandar el ticket en imagen"
              className={`w-11 h-11 hover:opacity-80 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center transition-opacity${enviando ? ' animate-pulse' : ''}`}
            >
              <svg className="w-6 h-6" fill="none" viewBox="0 0 19 19">
                <path d="M16.2312 2.76454C15.3557 1.88495 14.313 1.18752 13.164 0.712894C12.0149 0.238271 10.7823 -0.00405 9.53819 5.12002e-05C4.32513 5.12002e-05 0.0763821 4.22754 0.0763821 9.41453C0.0763821 11.077 0.515578 12.692 1.33668 14.117L0 19L5.01256 17.689C6.39698 18.4395 7.95327 18.8385 9.53819 18.8385C14.7513 18.8385 19 14.611 19 9.42403C19 6.90653 18.0166 4.54104 16.2312 2.76454ZM9.53819 17.2425C8.12512 17.2425 6.7407 16.8625 5.52814 16.15L5.24171 15.979L2.26281 16.758L3.05528 13.87L2.86432 13.5755C2.07907 12.3282 1.66219 10.8863 1.66131 9.41453C1.66131 5.10154 5.19397 1.58655 9.52864 1.58655C11.6291 1.58655 13.6055 2.40354 15.0854 3.88554C15.8183 4.61121 16.3991 5.47445 16.7941 6.4252C17.1891 7.37594 17.3904 8.39526 17.3864 9.42403C17.4055 13.737 13.8729 17.2425 9.53819 17.2425ZM13.8538 11.3905C13.6151 11.2765 12.4503 10.7065 12.2402 10.621C12.0206 10.545 11.8678 10.507 11.7055 10.735C11.5432 10.9725 11.0945 11.5045 10.9608 11.6565C10.8271 11.818 10.6839 11.837 10.4452 11.7135C10.2065 11.5995 9.44271 11.343 8.54523 10.545C7.83869 9.91803 7.37085 9.14853 7.22764 8.91103C7.09397 8.67353 7.20854 8.55003 7.33266 8.42653C7.43769 8.32203 7.57136 8.15103 7.68593 8.01803C7.8005 7.88503 7.84824 7.78053 7.92462 7.62853C8.001 7.46703 7.96281 7.33403 7.90553 7.22003C7.84824 7.10603 7.37085 5.94704 7.1799 5.47204C6.98894 5.01604 6.78844 5.07304 6.64523 5.06354H6.18693C6.02462 5.06354 5.77638 5.12054 5.55678 5.35804C5.34673 5.59554 4.73568 6.16554 4.73568 7.32453C4.73568 8.48353 5.58543 9.60453 5.7 9.75653C5.81457 9.91803 7.37085 12.293 9.73869 13.3095C10.302 13.5565 10.7412 13.699 11.0849 13.8035C11.6482 13.984 12.1638 13.9555 12.5744 13.8985C13.0327 13.832 13.9779 13.3285 14.1688 12.7775C14.3693 12.2265 14.3693 11.761 14.3025 11.6565C14.2357 11.552 14.0925 11.5045 13.8538 11.3905Z" fill="#27A910" />
              </svg>
            </button>
          </div>
        </div>
      </div>

      {/* Contenido */}
      <div className="max-w-movil md:max-w-2xl mx-auto px-6 py-6 space-y-6">

        {/* Recibo (es lo que se manda por WhatsApp como imagen) */}
        {/* Angosto como el papel térmico; este nodo es el que se rasteriza. */}
        {/* El centrado va fuera del nodo que se rasteriza: dentro, el PNG sale
            cortado por la derecha. */}
        <div className="mx-auto w-full max-w-[20rem]">
        <div
          ref={reciboRef}
          className="w-full bg-white border-l-[6px] border-blue px-4 py-6 font-mono text-[12px] leading-relaxed text-black shadow-sm"
        >
          {/* Encabezado del negocio */}
          <div className="text-center pt-3.5 pb-2.5 mb-5">
            <p className="mb-1 text-[15px] font-bold tracking-[0.15em] text-dark-blue">LAVANDERÍA EL SOL</p>
            {/* Dirección de la sucursal donde se hizo la nota (si la tiene). */}
            {nota.sucursal_direccion && (
              <p className="mt-1">{nota.sucursal_direccion.toUpperCase()}</p>
            )}
            {/* El R.F.C. tal cual se capturó. */}
            {rfcNegocio && <p className="mt-1">R.F.C. {rfcNegocio}</p>}
            <p className="mt-1">{fmtFechaHora(nota.created_at).toUpperCase()}</p>
          </div>

          <Corte />

          {/* Datos generales: primero el número de nota (con él se reclama la ropa).
              Sin cliente no se imprime esa línea. */}
          <div className="space-y-1 py-1">
            <Linea label="Nota" value={nota.folio ?? `#${nota.id}`} fuerte />
            {nota.cliente_nombre && (
              <Linea
                label="Cliente"
                value={`${nota.cliente_nombre}${nota.cliente_apellido ? ' ' + nota.cliente_apellido : ''}`.toUpperCase()}
              />
            )}
            {/* Mostrador con nombre (Por Encargo): se imprime como el cliente. */}
            {!nota.cliente_nombre && esEncargo && nota.referencia && (
              <Linea label="Cliente" value={nota.referencia.toUpperCase()} />
            )}
            {nota.cliente_telefono && <Linea label="Teléfono" value={nota.cliente_telefono} />}
            {!esEncargo && (
              <Linea
                label="Tipo de servicio"
                value={(BADGE_TIPO_SERVICIO[nota.tipo_servicio] ?? nota.tipo_servicio).toUpperCase()}
              />
            )}
            {/* Forma de pago (o PENDIENTE), al cierre del bloque. */}
            <Linea
              label="Método de pago"
              value={(formaPagoLabel(nota.forma_pago) || 'Pendiente').toUpperCase()}
            />
          </div>

          <Corte />

          <div className="my-5 space-y-4">
            {/* Desglose de las cargas del alta. */}
            {originales.length > 0 && (
              <div>
                <p className="mb-2 font-bold tracking-wider text-blue">SERVICIOS</p>
                <div className={unaSolaLista ? 'space-y-2' : 'space-y-4'}>
                  {renderBloqueCargas(originales)}
                </div>
              </div>
            )}

            {/* Cargas adicionales (agregadas después de crear la nota) */}
            {adicionales.length > 0 && (
              <>
              <div>
                <p className="mb-2 font-bold tracking-wider text-blue">ADICIONAL</p>
                <div className="space-y-4">{renderBloqueCargas(adicionales)}</div>
              </div>
              </>
            )}

            {/* Productos sueltos de la nota, con su subtotal. */}
            {prodsNota.length > 0 && (
              <div className="space-y-2">
                <div className="flex items-baseline justify-between gap-2 font-bold">
                  <span className="uppercase whitespace-nowrap tracking-wider text-blue">Productos</span>
                  <span className="whitespace-nowrap">
                    {fmtMonto(prodsNota.reduce((s, p) => s + Number(p.subtotal ?? 0), 0))}
                  </span>
                </div>
                {prodsNota.map(p => (
                  <div key={p.id} className="flex items-baseline justify-between gap-2">
                    <span className="flex-1">
                      <span className="inline-block w-9">{p.cantidad}</span>
                      {nombreProd(p).toUpperCase()}
                    </span>
                    {p.es_por_medida && Number(p.subtotal) === 0
                      ? <span className="whitespace-nowrap font-bold">INCLUIDO</span>
                      : <span className="whitespace-nowrap font-bold">{fmtMonto(p.subtotal)}</span>}
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Totales */}
          <div className="mb-5">
            {Number(nota.ajuste) !== 0 && nota.ajuste != null && (
              <Linea label="Ajuste" value={`${Number(nota.ajuste) > 0 ? '+' : ''}${fmtMonto(nota.ajuste)}`} />
            )}
            <div className="-mx-4 px-4 py-2 bg-light-blue flex items-baseline justify-between gap-2 text-[15px] font-bold">
              <span>TOTAL M.N.</span>
              <span className="whitespace-nowrap text-blue">{fmtMonto(nota.precio_total)}</span>
            </div>
            {nota.estado !== 'CANCELADA' && (nota.cargas ?? []).some(cg => cg.secadora_por_definir) && (
              <p className="text-right text-[13px] font-bold mt-1">+ SECADORA POR DEFINIR</p>
            )}
            <SelloPago nota={nota} />

            {/* Abonos, si los hay: fecha, forma y lo que resta (quién lo recibió es interno). */}
            {abonosDeNota(nota).length > 0 && (() => {
              const abonos = abonosDeNota(nota);
              const abonado = totalAbonado(nota);
              const resta = Math.max(0, Number(nota.precio_total) - abonado);
              return (
                <div className="mt-2 pt-2 border-t border-dashed border-black/40 space-y-1">
                  {abonos.map(ab => (
                    <div key={ab.id} className="flex items-baseline justify-between gap-2">
                      <span className="flex-1 uppercase">
                        ABONO {fmtFecha(ab.created_at)} · {formaPagoLabel(ab.forma_pago).toUpperCase()}
                      </span>
                      <span className="whitespace-nowrap">{fmtMonto(ab.monto)}</span>
                    </div>
                  ))}
                  <div className="flex items-baseline justify-between gap-2">
                    <span>ABONADO</span>
                    <span className="whitespace-nowrap">{fmtMonto(abonado)}</span>
                  </div>
                  <div className="flex items-baseline justify-between gap-2 font-bold">
                    <span>RESTA</span>
                    <span className="whitespace-nowrap">{fmtMonto(resta)}</span>
                  </div>
                </div>
              );
            })()}
          </div>

          <Asteriscos />

          {/* Pie */}
          <div className="pt-2.5 pb-1.5 space-y-3">
            <p className="text-center">¡GRACIAS POR SU PREFERENCIA!</p>

            {/* Nota al pie (Ajustes → Ticket) */}
            {notaPie && (
              <p className="whitespace-pre-line text-center text-[11px] leading-relaxed">
                {notaPie}
              </p>
            )}
          </div>
        </div>
        </div>

        {avisoEnvio && (
          <p className="text-sm text-gray-500 text-center">{avisoEnvio}</p>
        )}
        {envioSimulado && (
        <div className="rounded-xl border border-green-200 bg-green-50 px-4 py-3" role="status">
          <p className="text-sm font-semibold text-green-900">Ticket enviado por WhatsApp a {envioSimulado}</p>
          <p className="text-sm text-green-800 mt-0.5">En la demostración no se abre WhatsApp.</p>
        </div>
        )}
      </div>

      {/* Modal del teléfono (cuando la nota no tiene cliente). */}
      {pidiendoTelefono && (
        <div
          className="fixed inset-0 bg-black/40 flex items-center justify-center z-50 p-4"
          onClick={() => setPidiendoTelefono(false)}
        >
          <div
            className="bg-white rounded-2xl shadow-xl w-full max-w-sm max-h-modal overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-5 pt-5 pb-4 border-b border-gray-100">
              <h2 className="text-base font-semibold text-gray-900">Enviar por WhatsApp</h2>
              <button
                type="button"
                onClick={() => setPidiendoTelefono(false)}
                aria-label="Cerrar"
                className="text-gray-400 hover:text-gray-600"
              >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <form
              onSubmit={(e) => { e.preventDefault(); enviarPorWhatsapp(); }}
              className="p-5 space-y-4"
            >
              <div>
                <label htmlFor="telefono-ticket" className="block text-sm font-medium text-gray-700 mb-1.5">
                  Teléfono del cliente
                </label>
                <input
                  id="telefono-ticket"
                  type="tel"
                  inputMode="numeric"
                  autoFocus
                  value={telefonoManual}
                  onChange={(e) => setTelefonoManual(e.target.value)}
                  placeholder="33-1234-5678"
                  maxLength={12}
                  className="w-full px-4 py-3.5 border border-gray-300 rounded-lg text-base focus:outline-none focus:ring-2 focus:ring-blue focus:border-transparent transition"
                />
                <p className="mt-1.5 text-sm text-gray-500">10 dígitos, sin lada internacional.</p>
              </div>
              <div className="flex gap-3 pt-1">
                <button
                  type="button"
                  onClick={() => setPidiendoTelefono(false)}
                  className="flex-1 border border-gray-300 text-gray-700 font-medium py-3.5 rounded-lg text-base hover:bg-gray-50 transition-colors"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={!puedeEnviar || enviando}
                  className="flex-1 bg-[#27A910] hover:bg-[#218f0d] disabled:opacity-50 disabled:cursor-not-allowed text-white font-medium py-3.5 rounded-lg text-base transition-colors"
                >
                  {enviando ? 'Preparando…' : 'Enviar'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
