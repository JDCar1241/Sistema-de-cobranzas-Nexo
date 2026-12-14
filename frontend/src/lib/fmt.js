export const soles = (n) =>
  'S/ ' + Number(n || 0).toLocaleString('es-PE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const fecha = (f) => (f ? String(f).slice(0, 10).split('-').reverse().join('/') : '—');

const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto',
  'setiembre', 'octubre', 'noviembre', 'diciembre'];

// '2026-12-01' → '1 de diciembre de 2026'
export const fechaLarga = (f) => {
  if (!f) return '—';
  const [a, m, d] = String(f).slice(0, 10).split('-').map(Number);
  return `${d} de ${MESES[m - 1]} de ${a}`;
};

export const fechaHora = (f) =>
  f ? new Date(f).toLocaleString('es-PE', { timeZone: 'America/Lima', dateStyle: 'short', timeStyle: 'short' }) : '—';

// Días que se adelanta la fecha para probar (configuracion 'dias_simulados', 35_fecha_simulada.sql).
// Lo fija AuthContext al iniciar sesión; 0 = fecha real.
let diasSimulados = 0;
export const fijarDiasSimulados = (n) => { diasSimulados = Number(n) || 0; };

export const hoyLima = () =>
  new Date(Date.now() + diasSimulados * 86_400_000).toLocaleDateString('en-CA', { timeZone: 'America/Lima' });

// TCEA equivalente a una tasa efectiva mensual (12 periodos de 30 días = año de 360 días), en %
export const tceaDeMensual = (mensual) => (Math.pow(1 + Number(mensual) / 100, 12) - 1) * 100;

export const pct = (n) => `${Number(n).toLocaleString('es-PE', { maximumFractionDigits: 2 })} %`;

// Nombres de todos los medios de pago (tarjeta queda solo para mostrar pagos antiguos)
export const METODO = {
  efectivo: 'Efectivo', transferencia: 'Transferencia', mercado_pago: 'Yape (Mercado Pago)',
  tarjeta: 'Tarjeta', yape: 'Yape',
};
// Los que se registran en caja (Yape con el QR de la empresa); el link de Mercado Pago se registra solo
// Medios que se usan hoy, en el orden en que se muestran en reportes
export const METODOS_ACTUALES = ['efectivo', 'yape', 'transferencia', 'mercado_pago'];

// Lo que se recibió en un pago: lo aplicado a la cuota más la mora
export const cobrado = (p) => Number(p.importe) + Number(p.mora || 0);

// Texto del estado de un préstamo (los valores internos 'vencido' y 'extrajudicial' se muestran como moroso y judicial)
const ESTADO_TEXTO = { vencido: 'moroso', extrajudicial: 'judicial' };
export const estadoTexto = (e) => ESTADO_TEXTO[e] || e;

export const METODOS_CAJA = { efectivo: 'Efectivo', yape: 'Yape', transferencia: 'Transferencia' };

// Número para wa.me: los celulares peruanos de 9 dígitos llevan el 51 delante
export function numeroWhatsapp(tel) {
  const d = String(tel || '').replace(/\D/g, '');
  if (d.length < 9) return null;
  return d.length === 9 ? '51' + d : d;
}

export function descargarCsv(nombre, cabecera, filas) {
  const esc = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const texto = [cabecera, ...filas].map((f) => f.map(esc).join(',')).join('\r\n');
  const blob = new Blob(['\ufeff' + texto], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = nombre;
  a.click();
  URL.revokeObjectURL(a.href);
}

// Teléfono del cliente: obligatorio, de 7 a 15 dígitos (igual que la base)
// Teléfono peruano: exactamente 9 dígitos (la base guarda solo los dígitos)
export const telefonoValido = (t) => /^\d{9}$/.test(String(t || '').replace(/\D/g, ''));

// Número de boleta o factura: B001-00000012
export const numComprobante = (c) => (c ? `${c.serie}-${String(c.numero).padStart(8, '0')}` : '');
export const TIPO_COMPROBANTE = { boleta: 'Boleta', factura: 'Factura' };
