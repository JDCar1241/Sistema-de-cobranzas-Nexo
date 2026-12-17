// Datos de la empresa que presta (EL MUTUANTE) para el contrato de préstamo.
// Proyecto académico: la empresa es FICTICIA. RUC, DNI, domicilio y partida son
// inventados a propósito (el repositorio es público: no poner datos personales reales).
// Si un campo queda vacío, el contrato lo muestra como una línea en blanco.
export const EMPRESA = {
  razonSocial: 'Préstamos Castillo S.A.C.',
  ruc: '20000000001',                                   // ficticio, con dígito verificador válido (módulo 11)
  domicilio: 'Av. España 1234, Trujillo, La Libertad',  // ficticio
  representante: 'Jairo Cardenas',
  dniRepresentante: '00000000',                         // ficticio
  partidaRepresentante: '00000000',                     // ficticio (SUNARP)
};

export const empresaCompleta = () =>
  ['razonSocial', 'ruc', 'domicilio', 'representante', 'dniRepresentante'].every((k) => EMPRESA[k].trim());
