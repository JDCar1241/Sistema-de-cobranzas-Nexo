// Datos de la empresa que presta (EL MUTUANTE) para el contrato de préstamo.
// Complétalos antes de imprimir contratos reales: los campos vacíos salen
// en el contrato como una línea en blanco para llenar a mano.
export const EMPRESA = {
  razonSocial: '',        // ej. 'Nexo Préstamos S.A.C.'
  ruc: '',                // 11 dígitos
  domicilio: '',          // domicilio fiscal completo
  representante: '',      // nombre de quien firma por la empresa
  dniRepresentante: '',
  partidaRepresentante: '', // partida electrónica donde constan sus poderes (SUNARP)
};

// Cuotas impagas consecutivas tras las cuales se puede exigir todo el saldo
export const CUOTAS_PARA_VENCIMIENTO_ANTICIPADO = 2;

export const empresaCompleta = () =>
  ['razonSocial', 'ruc', 'domicilio', 'representante', 'dniRepresentante'].every((k) => EMPRESA[k].trim());
