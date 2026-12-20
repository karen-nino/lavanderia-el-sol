import { describe, it, expect } from 'vitest';
import { armarMensajeWhatsapp, cierreDeHoy, hayMensajeWhatsapp, telefonoWhatsapp } from './mensajeWhatsapp';

// Plantilla de WhatsApp de Por Encargo: los comodines se sustituyen, uno
// inventado no se borra (sería un hueco silencioso) y las negritas de WhatsApp
// siguen funcionando.
describe('armarMensajeWhatsapp', () => {
  const nota = {
    cliente_nombre: 'Ana López',
    // 26/09/2026 14:30 hora local.
    created_at: new Date(2026, 8, 26, 14, 30).toISOString(),
    id: 1796,
    folio: '1796-260926',
  };

  it('sustituye *Nombre* y *Tiempo*', () => {
    expect(armarMensajeWhatsapp('Hola *Nombre*, tu ropa de las *Tiempo* ya está.', nota))
      .toBe('Hola Ana, tu ropa de las 02:30 pm ya está.');
  });

  // Se saluda por el nombre de pila: "Hola Ana".
  it('*Nombre* es solo el nombre de pila, sin apellidos', () => {
    expect(armarMensajeWhatsapp('*Nombre*', { cliente_nombre: 'María José García López' }))
      .toBe('María');
    expect(armarMensajeWhatsapp('*Nombre*', { cliente_nombre: '  Ana   López  ' }))
      .toBe('Ana');
  });

  // Mostrador: se saluda con el nombre que se le puso a la nota.
  it('*Nombre* sin cliente registrado usa el nombre de Mostrador', () => {
    expect(armarMensajeWhatsapp('Hola *Nombre*', { cliente_nombre: null, referencia: 'Don Pepe' }))
      .toBe('Hola Don Pepe');
    expect(armarMensajeWhatsapp('Hola *Nombre*', { cliente_nombre: 'Ana', referencia: 'Otra' }))
      .toBe('Hola Ana');
  });

  // La clave con la que el cliente recoge: el folio sin la fecha.
  it('*Clave* es el número de la nota, sin lo que va tras el guion', () => {
    expect(armarMensajeWhatsapp('Tu clave es *Clave*.', nota)).toBe('Tu clave es *１７９６*.');
  });

  it('*Clave* se cae al id cuando la nota todavía no tiene folio', () => {
    expect(armarMensajeWhatsapp('*Clave*', { id: 42 })).toBe('*４２*');
    expect(armarMensajeWhatsapp('*Clave*', {})).toBe('');
  });

  it('no distingue mayúsculas ni acentos en el nombre del comodín', () => {
    expect(armarMensajeWhatsapp('*nombre* / *NOMBRE* / *Nombre*', nota))
      .toBe('Ana / Ana / Ana');
  });

  it('deja intacto un comodín que no existe, para que el error se vea', () => {
    expect(armarMensajeWhatsapp('Hola *Nombre*, pasa a *Direccion*.', nota))
      .toBe('Hola Ana, pasa a *Direccion*.');
  });

  it('respeta las negritas de WhatsApp: *ya está* no es un comodín', () => {
    expect(armarMensajeWhatsapp('*Nombre*, tu ropa *ya está lista*', nota))
      .toBe('Ana, tu ropa *ya está lista*');
  });

  it('un comodín conocido sin dato se va en blanco, no con sus asteriscos', () => {
    expect(armarMensajeWhatsapp('Hola *Nombre*.', { created_at: nota.created_at }))
      .toBe('Hola .');
  });

  it('sin plantilla devuelve cadena vacía', () => {
    expect(armarMensajeWhatsapp('', nota)).toBe('');
    expect(armarMensajeWhatsapp(null, nota)).toBe('');
  });

  it('no cruza renglones: un asterisco suelto no se come el mensaje', () => {
    expect(armarMensajeWhatsapp('Son las 3*\nHola *Nombre*', nota))
      .toBe('Son las 3*\nHola Ana');
  });
});

describe('hayMensajeWhatsapp', () => {
  it('solo espacios cuenta como vacío', () => {
    expect(hayMensajeWhatsapp('   \n ')).toBe(false);
    expect(hayMensajeWhatsapp('Hola')).toBe(true);
    expect(hayMensajeWhatsapp(null)).toBe(false);
  });
});

describe('telefonoWhatsapp', () => {
  it('pone la lada de México a un celular de 10 dígitos y limpia el formato', () => {
    expect(telefonoWhatsapp('33-1323-6789')).toBe('523313236789');
  });

  it('no la duplica si ya viene con 52', () => {
    expect(telefonoWhatsapp('523313236789')).toBe('523313236789');
  });

  it('sin teléfono devuelve cadena vacía', () => {
    expect(telefonoWhatsapp('')).toBe('');
    expect(telefonoWhatsapp(null)).toBe('');
  });
});

// *Horario*: la hora a la que cierra hoy la sucursal de la nota.
describe('*Horario*', () => {
  const semana = Array.from({ length: 7 }, (_, dia) => (
    dia === 2 ? { dia, abierto: false, abre: null, cierra: null }
      : { dia, abierto: true, abre: '09:00', cierra: dia === 6 ? '15:00' : '19:00' }
  ));
  const nota = { cliente_nombre: 'Ana', sucursal_horario_semana: semana };
  // Mediodía en México: el mismo día en cualquier zona del equipo.
  const martes = new Date('2026-10-13T18:00:00Z');
  const miercoles = new Date('2026-10-14T18:00:00Z');
  const domingo = new Date('2026-10-11T18:00:00Z');

  it('un martes dice 7:00 pm y un domingo 3:00 pm', () => {
    expect(armarMensajeWhatsapp('Hoy cerramos a las *Horario*.', nota, martes)).toBe('Hoy cerramos a las 7:00 pm.');
    expect(armarMensajeWhatsapp('Hoy cerramos a las *Horario*.', nota, domingo)).toBe('Hoy cerramos a las 3:00 pm.');
  });

  it('el día que no abre, o sin horario, se va en blanco', () => {
    expect(cierreDeHoy(semana, miercoles)).toBe('');
    expect(cierreDeHoy(null, martes)).toBe('');
  });

  it('el día es el de México, no el del equipo (domingo 11 pm en México = lunes UTC)', () => {
    expect(cierreDeHoy(semana, new Date('2026-10-12T05:00:00Z'))).toBe('3:00 pm');
  });
});

describe('*ClaveEmoji*', () => {
  it('pone la clave con emojis de números y deja *Clave* con números anchos', () => {
    const nota = { folio: '1545-111026' };
    expect(armarMensajeWhatsapp('*ClaveEmoji* / *Clave*', nota)).toBe('1️⃣5️⃣4️⃣5️⃣ / *１５４５*');
  });
});

describe('*Clave* en negritas', () => {
  const nota = { folio: '1545-111026' };
  it('sola sale en negritas de WhatsApp', () => {
    expect(armarMensajeWhatsapp('Clave: *Clave*', nota)).toBe('Clave: *１５４５*');
  });
  it('con **Clave** en la plantilla no duplica los asteriscos', () => {
    expect(armarMensajeWhatsapp('Clave: **Clave**.', nota)).toBe('Clave: *１５４５*.');
  });
});
