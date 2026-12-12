// Datos de la empresa que presta (EL MUTUANTE) para el contrato de préstamo.
// Proyecto académico: la empresa es FICTICIA. RUC, DNI, domicilio y partida son
// inventados a propósito (el repositorio es público: no poner datos personales reales).
// Si un campo queda vacío, el contrato lo muestra como una línea en blanco.
export const EMPRESA = {
  razonSocial: 'Nexo Préstamos S.A.C.',
  ruc: '20000000000',                                   // ficticio
  domicilio: 'Av. España 1234, Trujillo, La Libertad',  // ficticio
  representante: 'Jairo Cardenas',
  dniRepresentante: '00000000',                         // ficticio
  partidaRepresentante: '00000000',                     // ficticio (SUNARP)
};

// Medios para que el cliente pague. Proyecto académico: datos FICTICIOS de prueba.
// Para usar el Yape real, reemplaza public/yape-qr.svg por la imagen del QR de la
// cuenta (app Yape → Mi QR) y pon aquí su número y titular.
export const YAPE = {
  titular: 'Nexo Préstamos S.A.C.',
  numero: '999 888 777',   // ficticio
  qr: '/yape-qr.svg',      // QR de prueba
  prueba: true,
};

export const CUENTAS_TRANSFERENCIA = [   // ficticias
  { banco: 'BCP', cuenta: '570-0000000-0-00', cci: '002-570-000000000000-00' },
  { banco: 'Interbank', cuenta: '200-0000000000', cci: '003-200-000000000000-00' },
];

// Cuotas impagas consecutivas tras las cuales se puede exigir todo el saldo
export const CUOTAS_PARA_VENCIMIENTO_ANTICIPADO = 2;

export const empresaCompleta = () =>
  ['razonSocial', 'ruc', 'domicilio', 'representante', 'dniRepresentante'].every((k) => EMPRESA[k].trim());
