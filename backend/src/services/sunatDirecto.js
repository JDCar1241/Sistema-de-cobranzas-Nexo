// Emisión electrónica DIRECTA a SUNAT (SEE - Del contribuyente), sin proveedor: gratis.
// 1. Arma el XML UBL 2.1 de la boleta o factura.
// 2. Lo firma (XMLDSig) con el certificado digital del emisor.
// 3. Lo envía comprimido en ZIP al servicio sendBill de SUNAT.
// 4. Lee la Constancia de Recepción (CDR) que devuelve SUNAT.
//
// Modo beta (por defecto): entorno de pruebas de SUNAT, sin efecto tributario. Usa el
// usuario MODDATOS y un certificado de prueba que se genera solo.
// Modo producción: RUC real, usuario SOL secundario y el certificado del emisor
// (por ejemplo el Certificado Digital Tributario gratuito de SUNAT, archivo .pfx).
import forge from 'node-forge';
import JSZip from 'jszip';
import { SignedXml } from 'xml-crypto';
import { env } from '../config/env.js';

const URL_SUNAT = {
  beta: 'https://e-beta.sunat.gob.pe/ol-ti-itcpfegem-beta/billService',
  produccion: 'https://e-factura.sunat.gob.pe/ol-ti-itcpfegem/billService',
};
const COD_TIPO = { factura: '01', boleta: '03' };   // catálogo 01
const COD_DOC = { RUC: '6', DNI: '1' };              // catálogo 06

const dos = (n) => Number(n).toFixed(2);
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
const monto = (n) => `currencyID="PEN">${dos(n)}`;

export const sunatDirectoActivo = () => !!env.sunat.modo;

// ---------- Certificado ----------
let certificado = null;

// Certificado de prueba autofirmado (solo vale para el entorno beta)
function certificadoDePrueba() {
  const claves = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = claves.publicKey;
  cert.serialNumber = '01';
  cert.validity.notBefore = new Date(Date.now() - 864e5);
  cert.validity.notAfter = new Date(Date.now() + 3 * 365 * 864e5);
  const sujeto = [{ name: 'commonName', value: `${env.sunat.ruc} PRUEBAS` }, { name: 'countryName', value: 'PE' }];
  cert.setSubject(sujeto);
  cert.setIssuer(sujeto);
  cert.sign(claves.privateKey, forge.md.sha256.create());
  return { clave: forge.pki.privateKeyToPem(claves.privateKey), cert: forge.pki.certificateToPem(cert) };
}

// Certificado del emisor: archivo .pfx en base64 (SUNAT_CERT_PFX) con su contraseña (SUNAT_CERT_CLAVE)
function certificadoPfx() {
  const der = forge.util.decode64(env.sunat.certPfx);
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), env.sunat.certClave || '');
  const bolsaClave = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0]
    ?? p12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag]?.[0];
  const bolsaCert = p12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag]?.[0];
  if (!bolsaClave?.key || !bolsaCert?.cert) throw new Error('El certificado .pfx no tiene clave privada o certificado');
  return { clave: forge.pki.privateKeyToPem(bolsaClave.key), cert: forge.pki.certificateToPem(bolsaCert.cert) };
}

function obtenerCertificado() {
  if (!certificado) {
    if (env.sunat.certPfx) certificado = certificadoPfx();
    else if (env.sunat.modo === 'beta') certificado = certificadoDePrueba();
    else throw new Error('Falta el certificado digital (SUNAT_CERT_PFX) para emitir en producción');
  }
  return certificado;
}

// ---------- XML UBL 2.1 ----------
function linea(n, { descripcion, codigo, base, igv, precio, afectacion }) {
  const gravada = afectacion === '10';
  const esquema = gravada ? ['1000', 'IGV', 'VAT'] : ['9998', 'INA', 'FRE'];
  return `
  <cac:InvoiceLine>
    <cbc:ID>${n}</cbc:ID>
    <cbc:InvoicedQuantity unitCode="ZZ">1</cbc:InvoicedQuantity>
    <cbc:LineExtensionAmount ${monto(base)}</cbc:LineExtensionAmount>
    <cac:PricingReference>
      <cac:AlternativeConditionPrice>
        <cbc:PriceAmount ${monto(precio)}</cbc:PriceAmount>
        <cbc:PriceTypeCode>01</cbc:PriceTypeCode>
      </cac:AlternativeConditionPrice>
    </cac:PricingReference>
    <cac:TaxTotal>
      <cbc:TaxAmount ${monto(igv)}</cbc:TaxAmount>
      <cac:TaxSubtotal>
        <cbc:TaxableAmount ${monto(base)}</cbc:TaxableAmount>
        <cbc:TaxAmount ${monto(igv)}</cbc:TaxAmount>
        <cac:TaxCategory>
          <cbc:Percent>${gravada ? '18.00' : '0.00'}</cbc:Percent>
          <cbc:TaxExemptionReasonCode>${afectacion}</cbc:TaxExemptionReasonCode>
          <cac:TaxScheme>
            <cbc:ID>${esquema[0]}</cbc:ID>
            <cbc:Name>${esquema[1]}</cbc:Name>
            <cbc:TaxTypeCode>${esquema[2]}</cbc:TaxTypeCode>
          </cac:TaxScheme>
        </cac:TaxCategory>
      </cac:TaxSubtotal>
    </cac:TaxTotal>
    <cac:Item>
      <cbc:Description><![CDATA[${descripcion}]]></cbc:Description>
      <cac:SellersItemIdentification>
        <cbc:ID>${codigo}</cbc:ID>
      </cac:SellersItemIdentification>
    </cac:Item>
    <cac:Price>
      <cbc:PriceAmount ${monto(base)}</cbc:PriceAmount>
    </cac:Price>
  </cac:InvoiceLine>`;
}

function subtotalImpuesto(base, igv, [id, nombre, tipo]) {
  return `
    <cac:TaxSubtotal>
      <cbc:TaxableAmount ${monto(base)}</cbc:TaxableAmount>
      <cbc:TaxAmount ${monto(igv)}</cbc:TaxAmount>
      <cac:TaxCategory>
        <cac:TaxScheme>
          <cbc:ID>${id}</cbc:ID>
          <cbc:Name>${nombre}</cbc:Name>
          <cbc:TaxTypeCode>${tipo}</cbc:TaxTypeCode>
        </cac:TaxScheme>
      </cac:TaxCategory>
    </cac:TaxSubtotal>`;
}

// Comprobante del sistema (fila de comprobantes con prestamos y pagos) → XML UBL 2.1 sin firmar
export function xmlComprobante(c, hora = '00:00:00') {
  const e = env.sunat;
  const pagos = (c.comprobante_pagos || []).map((x) => x.pagos).filter(Boolean);
  const cuota = pagos[0]?.cuotas?.numero ?? '-';
  const cobradoCuota = Number(c.interes) + Number(c.capital || 0);
  const lineas = [];
  if (cobradoCuota > 0) {
    lineas.push(linea(lineas.length + 1, {
      descripcion: esc(`Cuota N° ${cuota} del préstamo ${c.prestamos?.codigo ?? ''}: interés S/ ${dos(c.interes)} + amortización de capital S/ ${dos(c.capital || 0)}`),
      codigo: 'CUOTA', base: c.gravado, igv: c.igv, precio: cobradoCuota, afectacion: '10',
    }));
  }
  if (Number(c.inafecto) > 0) {
    lineas.push(linea(lineas.length + 1, {
      descripcion: esc(`Mora por pago atrasado de la cuota N° ${cuota}`),
      codigo: 'MORA', base: c.inafecto, igv: 0, precio: c.inafecto, afectacion: '30',
    }));
  }

  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" xmlns:ext="urn:oasis:names:specification:ubl:schema:xsd:CommonExtensionComponents-2">
  <ext:UBLExtensions>
    <ext:UBLExtension>
      <ext:ExtensionContent></ext:ExtensionContent>
    </ext:UBLExtension>
  </ext:UBLExtensions>
  <cbc:UBLVersionID>2.1</cbc:UBLVersionID>
  <cbc:CustomizationID>2.0</cbc:CustomizationID>
  <cbc:ID>${c.serie}-${c.numero}</cbc:ID>
  <cbc:IssueDate>${String(c.fecha_emision).slice(0, 10)}</cbc:IssueDate>
  <cbc:IssueTime>${hora}</cbc:IssueTime>
  <cbc:InvoiceTypeCode listID="0101">${COD_TIPO[c.tipo]}</cbc:InvoiceTypeCode>
  <cbc:DocumentCurrencyCode>PEN</cbc:DocumentCurrencyCode>
  <cac:Signature>
    <cbc:ID>${e.ruc}</cbc:ID>
    <cac:SignatoryParty>
      <cac:PartyIdentification>
        <cbc:ID>${e.ruc}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyName>
        <cbc:Name><![CDATA[${esc(e.razonSocial)}]]></cbc:Name>
      </cac:PartyName>
    </cac:SignatoryParty>
    <cac:DigitalSignatureAttachment>
      <cac:ExternalReference>
        <cbc:URI>#FIRMA-CASTILLO</cbc:URI>
      </cac:ExternalReference>
    </cac:DigitalSignatureAttachment>
  </cac:Signature>
  <cac:AccountingSupplierParty>
    <cac:Party>
      <cac:PartyIdentification>
        <cbc:ID schemeID="6">${e.ruc}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyName>
        <cbc:Name><![CDATA[${esc(e.razonSocial)}]]></cbc:Name>
      </cac:PartyName>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName><![CDATA[${esc(e.razonSocial)}]]></cbc:RegistrationName>
        <cac:RegistrationAddress>
          <cbc:ID>${e.ubigeo}</cbc:ID>
          <cbc:AddressTypeCode>0000</cbc:AddressTypeCode>
          <cac:AddressLine>
            <cbc:Line><![CDATA[${esc(e.direccion)}]]></cbc:Line>
          </cac:AddressLine>
          <cac:Country>
            <cbc:IdentificationCode>PE</cbc:IdentificationCode>
          </cac:Country>
        </cac:RegistrationAddress>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty>
    <cac:Party>
      <cac:PartyIdentification>
        <cbc:ID schemeID="${COD_DOC[c.doc_tipo]}">${esc(c.doc_numero)}</cbc:ID>
      </cac:PartyIdentification>
      <cac:PartyLegalEntity>
        <cbc:RegistrationName><![CDATA[${esc(c.cliente_nombre)}]]></cbc:RegistrationName>
      </cac:PartyLegalEntity>
    </cac:Party>
  </cac:AccountingCustomerParty>
  <cac:PaymentTerms>
    <cbc:ID>FormaPago</cbc:ID>
    <cbc:PaymentMeansID>Contado</cbc:PaymentMeansID>
  </cac:PaymentTerms>
  <cac:TaxTotal>
    <cbc:TaxAmount ${monto(c.igv)}</cbc:TaxAmount>${Number(c.gravado) > 0 ? subtotalImpuesto(c.gravado, c.igv, ['1000', 'IGV', 'VAT']) : ''}${Number(c.inafecto) > 0 ? subtotalImpuesto(c.inafecto, 0, ['9998', 'INA', 'FRE']) : ''}
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal>
    <cbc:LineExtensionAmount ${monto(Number(c.gravado) + Number(c.inafecto))}</cbc:LineExtensionAmount>
    <cbc:TaxInclusiveAmount ${monto(c.total)}</cbc:TaxInclusiveAmount>
    <cbc:PayableAmount ${monto(c.total)}</cbc:PayableAmount>
  </cac:LegalMonetaryTotal>${lineas.join('')}
</Invoice>
`;
}

// ---------- Firma ----------
export function firmar(xml) {
  const { clave, cert } = obtenerCertificado();
  const firma = new SignedXml({ privateKey: clave, publicCert: cert });
  firma.addReference({
    xpath: '/*',
    transforms: ['http://www.w3.org/2000/09/xmldsig#enveloped-signature'],
    digestAlgorithm: 'http://www.w3.org/2000/09/xmldsig#sha1',
    isEmptyUri: true,
  });
  firma.canonicalizationAlgorithm = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
  firma.signatureAlgorithm = 'http://www.w3.org/2000/09/xmldsig#rsa-sha1';
  firma.computeSignature(xml, {
    prefix: 'ds',
    attrs: { Id: 'FIRMA-CASTILLO' },
    location: { reference: "//*[local-name(.)='ExtensionContent']", action: 'append' },
  });
  const firmado = firma.getSignedXml();
  const hash = firmado.match(/<ds:DigestValue>([^<]+)<\/ds:DigestValue>/)?.[1] ?? '';
  return { firmado, hash };
}

// ---------- Envío ----------
const entre = (txt, etiqueta) => txt.match(new RegExp(`<(?:\\w+:)?${etiqueta}[^>]*>([\\s\\S]*?)</(?:\\w+:)?${etiqueta}>`))?.[1]?.trim() ?? null;
const textoXml = (s) => (s ?? '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

async function sendBill(nombre, xmlFirmado) {
  const zip = new JSZip();
  zip.file(`${nombre}.xml`, xmlFirmado);
  const contenido = await zip.generateAsync({ type: 'base64', compression: 'DEFLATE' });
  const sobre = `<?xml version="1.0" encoding="UTF-8"?>
<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:ser="http://service.sunat.gob.pe" xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd">
  <soapenv:Header>
    <wsse:Security>
      <wsse:UsernameToken>
        <wsse:Username>${esc(env.sunat.ruc + env.sunat.usuario)}</wsse:Username>
        <wsse:Password>${esc(env.sunat.clave)}</wsse:Password>
      </wsse:UsernameToken>
    </wsse:Security>
  </soapenv:Header>
  <soapenv:Body>
    <ser:sendBill>
      <fileName>${nombre}.zip</fileName>
      <contentFile>${contenido}</contentFile>
    </ser:sendBill>
  </soapenv:Body>
</soapenv:Envelope>`;

  let resp;
  try {
    resp = await fetch(URL_SUNAT[env.sunat.modo], {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=utf-8', SOAPAction: 'urn:sendBill' },
      body: sobre,
      signal: AbortSignal.timeout(30000),
    });
  } catch {
    return { red: true, mensaje: 'No se pudo conectar con SUNAT. Se reintentará.' };
  }
  const texto = await resp.text();

  const falla = entre(texto, 'faultstring');
  if (falla) {
    const codigo = (entre(texto, 'faultcode') ?? '').replace(/^.*?(\d+)$/, '$1');
    const detalle = entre(texto, 'message');
    return { falla: true, codigo, mensaje: textoXml([falla, detalle].filter(Boolean).join(' · ')) };
  }
  const respuesta = entre(texto, 'applicationResponse');
  if (!respuesta) return { red: true, mensaje: `SUNAT respondió ${resp.status} sin constancia. Se reintentará.` };

  const cdrZip = await JSZip.loadAsync(respuesta, { base64: true });
  const archivo = Object.values(cdrZip.files).find((f) => f.name.toLowerCase().endsWith('.xml'));
  const cdr = archivo ? await archivo.async('string') : '';
  return {
    cdrBase64: respuesta,
    codigo: entre(cdr, 'ResponseCode'),
    mensaje: textoXml(entre(cdr, 'Description')),
    notas: [...cdr.matchAll(/<cbc:Note>([^<]*)<\/cbc:Note>/g)].map((m) => textoXml(m[1])),
  };
}

// Firma y envía un comprobante. Devuelve la fila para comprobantes_sunat (sin comprobante_id).
export async function emitirDirecto(c) {
  const hora = new Date(c.created_at || Date.now()).toLocaleTimeString('en-GB', { timeZone: 'America/Lima', hour12: false });
  const { firmado, hash } = firmar(xmlComprobante(c, hora));
  const nombre = `${env.sunat.ruc}-${COD_TIPO[c.tipo]}-${c.serie}-${c.numero}`;
  const r = await sendBill(nombre, firmado);
  const qr = [env.sunat.ruc, COD_TIPO[c.tipo], c.serie, c.numero, dos(c.igv), dos(c.total),
    String(c.fecha_emision).slice(0, 10), COD_DOC[c.doc_tipo], c.doc_numero, hash].join('|') + '|';

  const base = {
    proveedor: 'sunat', serie: c.serie, numero: c.numero, codigo_hash: hash, cadena_qr: qr, xml_firmado: firmado,
    // SUNAT no da enlaces: se borran los de un envío anterior por Nubefact
    enlace: null, enlace_pdf: null, enlace_xml: null, enlace_cdr: null, cdr_base64: null,
  };
  if (r.red) return { ...base, estado: 'pendiente', mensaje: r.mensaje };
  if (r.falla) {
    // 1033: ya fue informado antes con el mismo número (SUNAT ya lo tiene registrado)
    if (r.codigo === '1033') return { ...base, estado: 'aceptado', mensaje: `SUNAT ya tenía registrado este comprobante (${r.mensaje})` };
    return { ...base, estado: Number(r.codigo) >= 2000 && Number(r.codigo) < 4000 ? 'rechazado' : 'error', mensaje: `${r.mensaje} (código ${r.codigo})` };
  }
  const codigo = Number(r.codigo);
  const notas = r.notas.length ? ` Observaciones: ${r.notas.join('; ')}` : '';
  return {
    ...base,
    cdr_base64: r.cdrBase64,
    estado: codigo === 0 || codigo >= 4000 ? 'aceptado' : 'rechazado',
    mensaje: `${r.mensaje ?? ''}${notas}`.trim() || null,
  };
}
