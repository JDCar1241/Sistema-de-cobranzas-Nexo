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

// Cuotas impagas consecutivas tras las cuales se puede exigir todo el saldo
export const CUOTAS_PARA_VENCIMIENTO_ANTICIPADO = 2;

export const empresaCompleta = () =>
  ['razonSocial', 'ruc', 'domicilio', 'representante', 'dniRepresentante'].every((k) => EMPRESA[k].trim());
