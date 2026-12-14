import { lazy, Suspense } from 'react';
import { Routes, Route, Navigate } from 'react-router-dom';
import PrivateRoute from './components/PrivateRoute.jsx';
import Layout from './components/Layout.jsx';
import AvisoServidor from './components/AvisoServidor.jsx';
import { RUTAS } from './config/rutas.js';

// Cada pantalla se descarga recién cuando se abre (carga inicial más liviana)
const Login = lazy(() => import('./pages/Login.jsx'));
const Landing = lazy(() => import('./pages/Landing.jsx'));
const Inicio = lazy(() => import('./pages/Inicio.jsx'));
const ClientesLista = lazy(() => import('./pages/ClientesLista.jsx'));
const ClienteNuevo = lazy(() => import('./pages/ClienteNuevo.jsx'));
const ClienteDetalle = lazy(() => import('./pages/ClienteDetalle.jsx'));
const PrestamosLista = lazy(() => import('./pages/PrestamosLista.jsx'));
const PrestamoNuevo = lazy(() => import('./pages/PrestamoNuevo.jsx'));
const PrestamoDetalle = lazy(() => import('./pages/PrestamoDetalle.jsx'));
const Pagos = lazy(() => import('./pages/Pagos.jsx'));
const Constancia = lazy(() => import('./pages/Constancia.jsx'));
const Comprobante = lazy(() => import('./pages/Comprobante.jsx'));
const Cobranza = lazy(() => import('./pages/Cobranza.jsx'));
const Indicadores = lazy(() => import('./pages/Indicadores.jsx'));
const Reportes = lazy(() => import('./pages/Reportes.jsx'));
const Usuarios = lazy(() => import('./pages/Usuarios.jsx'));
const UsuarioNuevo = lazy(() => import('./pages/UsuarioNuevo.jsx'));
const Solicitudes = lazy(() => import('./pages/Solicitudes.jsx'));
const Contrato = lazy(() => import('./pages/Contrato.jsx'));
const PagoResultado = lazy(() => import('./pages/PagoResultado.jsx'));
const LibroReclamaciones = lazy(() => import('./pages/LibroReclamaciones.jsx'));
const Reclamos = lazy(() => import('./pages/Reclamos.jsx'));
// Pantalla de cada ruta del menú
const PANTALLAS = {
  'clientes': ClientesLista,
  'clientes/nuevo': ClienteNuevo,
  'prestamos': PrestamosLista,
  'prestamos/nuevo': PrestamoNuevo,
  'solicitudes': Solicitudes,
  'reclamos': Reclamos,
  'pagos': Pagos,
  'cobranza': Cobranza,
  'indicadores': Indicadores,
  'reportes': Reportes,
  'usuarios': Usuarios,
  'usuarios/nuevo': UsuarioNuevo,
};

const TODOS = ['administrador', 'asesor', 'cobranzas', 'gerente'];
const VEN_PAGOS = ['administrador', 'cobranzas', 'gerente'];

const Cargando = () => <p className="estado-pantalla" role="status">Cargando…</p>;

export default function App() {
  return (
    <>
    <AvisoServidor />
    <Suspense fallback={<Cargando />}>
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/sedes" element={<Landing />} />
      <Route path="/sedes/:slug" element={<Landing />} />
      <Route path="/pago/resultado" element={<PagoResultado />} />
      <Route path="/libro-de-reclamaciones" element={<LibroReclamaciones />} />

      <Route element={<PrivateRoute><Layout /></PrivateRoute>}>
        <Route index element={<Inicio />} />

        {RUTAS.map((r) => {
          const Pantalla = PANTALLAS[r.path];
          return (
            <Route
              key={r.path}
              path={r.path}
              element={
                <PrivateRoute roles={r.roles}>
                  <Pantalla />
                </PrivateRoute>
              }
            />
          );
        })}

        <Route path="clientes/:id" element={<PrivateRoute roles={TODOS}><ClienteDetalle /></PrivateRoute>} />
        <Route path="prestamos/:id" element={<PrivateRoute roles={TODOS}><PrestamoDetalle /></PrivateRoute>} />
        <Route path="prestamos/:id/contrato" element={<PrivateRoute roles={TODOS}><Contrato /></PrivateRoute>} />
        <Route path="prestamos/contrato-previo" element={<PrivateRoute roles={['administrador', 'asesor']}><Contrato /></PrivateRoute>} />
        <Route path="pagos/:id/constancia" element={<PrivateRoute roles={VEN_PAGOS}><Constancia /></PrivateRoute>} />
        <Route path="comprobantes/:id" element={<PrivateRoute roles={VEN_PAGOS}><Comprobante /></PrivateRoute>} />
      </Route>

      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
    </Suspense>
    </>
  );
}