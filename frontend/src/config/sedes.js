// Datos públicos de cada sede para la landing (/sedes/:slug). El slug coincide con sedes.codigo en la BD.
// Proyecto académico: las direcciones y horarios son de ejemplo (ficticios).
// Teléfono y WhatsApp quedan vacíos a propósito para no enlazar números de personas reales.
// Mientras un dato sea null, la página no lo muestra (no se inventan datos de contacto).
//   whatsapp: solo dígitos con código de país, p. ej. '51999999999'
export const SEDES = [
  {
    slug: 'trujillo',
    ciudad: 'Trujillo',
    region: 'La Libertad',
    lema: 'Préstamos claros para la ciudad de la eterna primavera.',
    direccion: 'Av. España 1234, Trujillo (ejemplo)',
    telefono: null,
    whatsapp: null,
    horario: 'Lunes a viernes de 9:00 a 18:00 y sábados de 9:00 a 13:00',
  },
  {
    slug: 'piura',
    ciudad: 'Piura',
    region: 'Piura',
    lema: 'Financia tu negocio o tus planes, con cuotas que conoces desde el primer día.',
    direccion: 'Av. Grau 567, Piura (ejemplo)',
    telefono: null,
    whatsapp: null,
    horario: 'Lunes a viernes de 9:00 a 18:00 y sábados de 9:00 a 13:00',
  },
  {
    slug: 'chiclayo',
    ciudad: 'Chiclayo',
    region: 'Lambayeque',
    lema: 'Crédito para emprendedores y familias de la ciudad de la amistad.',
    direccion: 'Av. Balta 890, Chiclayo (ejemplo)',
    telefono: null,
    whatsapp: null,
    horario: 'Lunes a viernes de 9:00 a 18:00 y sábados de 9:00 a 13:00',
  },
  {
    slug: 'chimbote',
    ciudad: 'Chimbote',
    region: 'Áncash',
    lema: 'Tu préstamo con tasa fija y sin sorpresas, cerca de casa.',
    direccion: 'Av. José Pardo 345, Chimbote (ejemplo)',
    telefono: null,
    whatsapp: null,
    horario: 'Lunes a viernes de 9:00 a 18:00 y sábados de 9:00 a 13:00',
  },
  {
    slug: 'tumbes',
    ciudad: 'Tumbes',
    region: 'Tumbes',
    lema: 'Préstamos con cuota fija para crecer en la frontera norte.',
    direccion: 'Av. Tumbes 210, Tumbes (ejemplo)',
    telefono: null,
    whatsapp: null,
    horario: 'Lunes a viernes de 9:00 a 18:00 y sábados de 9:00 a 13:00',
  },
];

export const sedePorSlug = (slug) => SEDES.find((s) => s.slug === slug);
