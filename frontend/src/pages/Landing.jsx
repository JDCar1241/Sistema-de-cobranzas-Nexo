import { useEffect, useState } from 'react';
import { Link, Navigate, NavLink, useParams } from 'react-router-dom';
import Logo from '../components/Logo.jsx';
import { SEDES, sedePorSlug } from '../config/sedes';
import { calcular, TASA_MENSUAL_PCT, TCEA_PCT, MORA_DIARIA_PCT, PLAZO_MIN, PLAZO_MAX, MONTO_MIN, TOPE_CLIENTE, textoPlazo } from '../lib/simulador';
import { soles, pct } from '../lib/fmt';
import '../styles/landing.css';

const PLAZOS_RAPIDOS = [3, 6, 12, 24, 36, 60];

const PASOS = [
  ['Acércate a tu sede', 'Trae tu DNI. Si es para tu empresa, el RUC y el DNI del representante legal.'],
  ['Revisamos y firmas', 'Te mostramos el cronograma completo y firmas tu contrato antes del desembolso.'],
  ['Pagas cada 30 días', 'Cuota fija en efectivo, transferencia o Yape. Recibes tu boleta o factura por cada pago.'],
];

// Ejemplo representativo obligatorio para transparencia de la TCEA
const EJEMPLO = { monto: 1000, plazo: 12 };

function Simulador() {
  const [monto, setMonto] = useState(3000);
  const [plazo, setPlazo] = useState(12);
  const r = calcular(monto, plazo, TASA_MENSUAL_PCT);

  const cambiarMonto = (v) => {
    const n = Math.round(Number(v) || 0);
    setMonto(Math.min(Math.max(n, MONTO_MIN), TOPE_CLIENTE));
  };

  return (
    <section className="ld-sim" aria-labelledby="sim-titulo">
      <h2 id="sim-titulo">Simula tu préstamo</h2>

      <div className="ld-campo">
        <div className="ld-campo-cab">
          <label htmlFor="sim-monto">¿Cuánto necesitas?</label>
          <strong>{soles(monto)}</strong>
        </div>
        <input id="sim-monto" type="range" min={MONTO_MIN} max={TOPE_CLIENTE} step={100}
          value={monto} onChange={(e) => cambiarMonto(e.target.value)} />
        <div className="ld-rango"><span>{soles(MONTO_MIN)}</span><span>{soles(TOPE_CLIENTE)}</span></div>
      </div>

      <div className="ld-campo">
        <div className="ld-campo-cab">
          <label htmlFor="sim-plazo">¿En cuánto tiempo?</label>
          <strong>{textoPlazo(plazo)}</strong>
        </div>
        <input id="sim-plazo" type="range" min={PLAZO_MIN} max={PLAZO_MAX} step={1}
          value={plazo} onChange={(e) => setPlazo(Number(e.target.value))} />
        <div className="ld-chips" role="group" aria-label="Plazos frecuentes">
          {PLAZOS_RAPIDOS.map((p) => (
            <button key={p} type="button" className={p === plazo ? 'activo' : ''}
              aria-pressed={p === plazo} onClick={() => setPlazo(p)}>{textoPlazo(p)}</button>
          ))}
        </div>
      </div>

      <div className="ld-resultado" aria-live="polite">
        <div className="ld-cuota">
          <span>Cuota cada 30 días</span>
          <strong>{soles(r.cuota)}</strong>
        </div>
        <dl>
          <div><dt>Total a pagar</dt><dd>{soles(r.total)}</dd></div>
          <div><dt>Intereses</dt><dd>{soles(r.interes)}</dd></div>
          <div><dt>Tasa fija mensual</dt><dd>{pct(TASA_MENSUAL_PCT)}</dd></div>
          <div><dt>TCEA</dt><dd>{pct(TCEA_PCT)}</dd></div>
        </dl>
      </div>
      <p className="ld-nota">
        Simulación referencial, sujeta a evaluación. Sin comisiones ni gastos adicionales.
      </p>
    </section>
  );
}

export default function Landing() {
  const { slug } = useParams();
  const sede = slug ? sedePorSlug(slug) : null;

  useEffect(() => {
    document.title = sede ? `Préstamos Castillo ${sede.ciudad} · Préstamos con tasa fija` : 'Préstamos Castillo · Préstamos en el norte del Perú';
    return () => { document.title = 'Préstamos Castillo · Cobranzas y préstamos'; };
  }, [sede]);

  if (slug && !sede) return <Navigate to="/sedes" replace />;

  const ej = calcular(EJEMPLO.monto, EJEMPLO.plazo, TASA_MENSUAL_PCT);
  const otras = SEDES.filter((s) => s.slug !== sede?.slug);
  const tieneContacto = sede && (sede.direccion || sede.telefono || sede.whatsapp || sede.horario);
  const waLink = sede?.whatsapp
    ? `https://wa.me/${sede.whatsapp}?text=${encodeURIComponent(`Hola, quiero información sobre un préstamo en la sede ${sede.ciudad}.`)}`
    : null;

  return (
    <div className="ld">
      <header className="ld-nav">
        <Link to="/sedes" className="ld-nav-logo" aria-label="Préstamos Castillo, inicio"><Logo tamano={32} /></Link>
        <nav aria-label="Sedes" className="ld-nav-sedes">
          {SEDES.map((s) => (
            <NavLink key={s.slug} to={`/sedes/${s.slug}`}>{s.ciudad}</NavLink>
          ))}
        </nav>
        <Link to="/login" className="ld-nav-acceso">Acceso personal</Link>
      </header>

      <main>
        <section className="ld-hero">
          <div className="ld-hero-txt">
            <span className="ld-etiqueta">{sede ? `Sede ${sede.ciudad} · ${sede.region}` : 'Norte del Perú'}</span>
            <h1>{sede ? `Préstamos en ${sede.ciudad}` : 'Préstamos claros, cuotas fijas'}</h1>
            <p className="ld-lema">
              {sede ? sede.lema : `Atendemos en ${SEDES.map((s) => s.ciudad).join(', ').replace(/, ([^,]*)$/, ' y $1')}.`}
            </p>
            <ul className="ld-beneficios">
              <li><strong>TCEA {pct(TCEA_PCT)} anual</strong><span>No cambia durante el préstamo</span></li>
              <li><strong>1 mes a 5 años</strong><span>Tú eliges el plazo</span></li>
              <li><strong>Hasta {soles(TOPE_CLIENTE)}</strong><span>Personas y empresas. Montos mayores, con aprobación del gerente</span></li>
            </ul>
            {waLink && (
              <a className="ld-btn" href={waLink} target="_blank" rel="noopener noreferrer">
                Escríbenos por WhatsApp
              </a>
            )}
          </div>
          <Simulador />
        </section>

        <section className="ld-bloque" aria-labelledby="pasos-titulo">
          <h2 id="pasos-titulo">Cómo funciona</h2>
          <ol className="ld-pasos">
            {PASOS.map(([t, d], i) => (
              <li key={t}><span className="ld-num">{i + 1}</span><strong>{t}</strong><p>{d}</p></li>
            ))}
          </ol>
        </section>

        <section className="ld-bloque ld-dos" aria-label="Requisitos y sede">
          <div className="ld-tarjeta">
            <h2>Requisitos</h2>
            <h3>Persona natural</h3>
            <ul><li>DNI vigente</li><li>Teléfono de contacto</li></ul>
            <h3>Empresa</h3>
            <ul><li>RUC activo (empieza con 20)</li><li>DNI del representante legal</li></ul>
          </div>

          {sede ? (
            <div className="ld-tarjeta">
              <h2>Sede {sede.ciudad}</h2>
              {tieneContacto ? (
                <dl className="ld-contacto">
                  {sede.direccion && <div><dt>Dirección</dt><dd>{sede.direccion}</dd></div>}
                  {sede.horario && <div><dt>Horario</dt><dd>{sede.horario}</dd></div>}
                  {sede.telefono && <div><dt>Teléfono</dt><dd><a href={`tel:${sede.telefono.replace(/\s/g, '')}`}>{sede.telefono}</a></dd></div>}
                  {waLink && <div><dt>WhatsApp</dt><dd><a href={waLink} target="_blank" rel="noopener noreferrer">Enviar mensaje</a></dd></div>}
                </dl>
              ) : (
                <p className="ld-suave">Muy pronto publicaremos la dirección, el horario y los teléfonos de esta sede.</p>
              )}
            </div>
          ) : (
            <div className="ld-tarjeta">
              <h2>Elige tu sede</h2>
              <p className="ld-suave">Cada sede atiende a su ciudad y alrededores.</p>
            </div>
          )}
        </section>

        <section className="ld-bloque" aria-labelledby="sedes-titulo">
          <h2 id="sedes-titulo">{sede ? 'Otras sedes' : 'Nuestras sedes'}</h2>
          <div className="ld-sedes">
            {otras.map((s) => (
              <Link key={s.slug} to={`/sedes/${s.slug}`} className="ld-sede">
                <strong>{s.ciudad}</strong>
                <span>{s.region}</span>
              </Link>
            ))}
          </div>
        </section>
      </main>

      <footer className="ld-pie">
        <p>
          <strong>Ejemplo:</strong> préstamo de {soles(EJEMPLO.monto)} a {textoPlazo(EJEMPLO.plazo)}, {EJEMPLO.plazo} cuotas
          de {soles(ej.cuota)} cada 30 días. Total a pagar {soles(ej.total)}. Tasa efectiva mensual {pct(TASA_MENSUAL_PCT)}.
          TCEA {pct(TCEA_PCT)} (tasa de costo efectivo anual, año de 360 días). TEA {pct(TCEA_PCT)}. Sin comisiones ni gastos.
          Si una cuota se paga tarde, se cobra una mora de {MORA_DIARIA_PCT} % diario sobre lo que falta pagar de esa cuota más la mora acumulada; si amortizas una parte de la cuota, la mora se detiene hasta el vencimiento de la cuota siguiente y luego corre solo sobre lo que quede.
        </p>
        <p>
          La información de esta página es referencial. El otorgamiento está sujeto a evaluación y a la firma del
          contrato, donde constan todas las condiciones.
        </p>
                <p><Link to="/libro-de-reclamaciones">Libro de Reclamaciones</Link></p>
        <p className="ld-pie-marca">Préstamos Castillo · Norte del Perú · {new Date().getFullYear()}</p>
      </footer>
    </div>
  );
}
