// Datos públicos de cada sede para la landing (/sedes/:slug). El slug coincide con sedes.codigo en la BD.
// TODO (equipo): completar dirección, teléfono y WhatsApp reales de cada sede.
// Mientras un dato sea null, la página no lo muestra (no se inventan datos de contacto).
//   whatsapp: solo dígitos con código de país, p. ej. '51999999999'
export const SEDES = [
  {
    slug: 'trujillo',
    ciudad: 'Trujillo',
    region: 'La Libertad',
    lema: 'Préstamos claros para la ciudad de la eterna primavera.',
    direccion: null,
    telefono: null,
    whatsapp: null,
    horario: null,
  },
  {
    slug: 'piura',
    ciudad: 'Piura',
    region: 'Piura',
    lema: 'Financia tu negocio o tus planes, con cuotas que conoces desde el primer día.',
    direccion: null,
    telefono: null,
    whatsapp: null,
    horario: null,
  },
  {
    slug: 'chiclayo',
    ciudad: 'Chiclayo',
    region: 'Lambayeque',
    lema: 'Crédito para emprendedores y familias de la ciudad de la amistad.',
    direccion: null,
    telefono: null,
    whatsapp: null,
    horario: null,
  },
  {
    slug: 'chimbote',
    ciudad: 'Chimbote',
    region: 'Áncash',
    lema: 'Tu préstamo con tasa fija y sin sorpresas, cerca de casa.',
    direccion: null,
    telefono: null,
    whatsapp: null,
    horario: null,
  },
];

export const sedePorSlug = (slug) => SEDES.find((s) => s.slug === slug);
