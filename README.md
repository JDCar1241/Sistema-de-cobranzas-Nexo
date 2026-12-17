# Préstamos Castillo · Sistema de préstamos y cobranzas

Sistema web para una financiera con cinco sedes en el norte del Perú. Registra clientes, otorga préstamos con cronograma de cuotas, cobra en caja o por link de Mercado Pago y muestra la cartera vencida a cada sede.

Proyecto académico: las direcciones de las sedes y los datos de la empresa son ficticios.

- **Web:** https://nexocobranzas.onrender.com
- **Página pública de sedes:** https://nexocobranzas.onrender.com/sedes

## Qué hace

| Módulo | Qué permite |
| --- | --- |
| Página de sedes | Página pública por sede con un simulador de préstamo |
| Clientes | Registrar personas (DNI) y empresas (RUC), con autocompletado de nombres |
| Préstamos | Crear el préstamo con su cronograma de cuotas y generar el contrato (no a clientes con préstamos vencidos o en cobranza judicial) |
| Solicitudes | Pedir al gerente que apruebe un préstamo que supera el límite diario o el tope del cliente |
| Pagos | Registrar el pago de cuotas en efectivo, Yape (QR de la empresa en pantalla) o transferencia, en uno o varios pagos por cuota, y emitir su boleta o factura. Los últimos pagos se ven de 10 en 10. Se cobran también préstamos de otras sedes |
| Link y QR de pago (Mercado Pago) | Enviar al cliente un link de pago por WhatsApp, o mostrarle un QR con el monto fijo (cuota + mora) que escanea con la cámara para pagar con Yape; el pago se registra solo. En Pagos, el medio Transferencia muestra este QR y link por el importe de ese medio (también abonos parciales) |
| Yape en caja | En Pagos, el medio Yape cobra al momento con el celular del cliente y el código de aprobación de su app Yape (Mercado Pago); el pago se registra solo |
| Transferencia con voucher | En Pagos, el medio Transferencia pide el N.º de operación y una foto del voucher. Una IA (Claude Haiku 5.5) lee la foto y el backend compara N.º, monto, fecha (hasta 3 días antes) y beneficiario (Préstamos Castillo): si todo coincide, el pago se registra al instante; si no, muestra el motivo. La foto queda en un bucket privado como respaldo |
| Por cobrar | Lista de cuotas vencidas y registro de gestiones de cobranza |
| Indicadores y Reportes | Situación de la cartera por sede y reporte de pagos en CSV |
| Usuarios | Personal de cada sede con su cargo |

Las pantallas se actualizan en tiempo real: cuando entra un pago, las demás pantallas abiertas lo muestran sin recargar.

## Reglas de negocio

| Regla | Valor |
| --- | --- |
| Tasa | TCEA de 30 % anual (año de 360 días, sin comisiones), fija: tasa efectiva de cada 30 días de 2,2104 %. Ej.: S/ 1 000 en 12 cuotas de S/ 95.79. Los préstamos anteriores conservan su tasa (30 % mensual) |
| Cuotas | Sistema francés, una cada 30 días, de 1 a 60 cuotas (1 mes a 5 años) |
| Monto mínimo | No hay: basta que sea mayor que cero |
| Tope por cliente | S/ 10 000 de capital activo; si necesita más, el gerente aprueba una solicitud |
| Límite diario por asesor | S/ 50 000; por encima, el gerente debe aprobar una solicitud |
| Pago de una cuota | Cualquier cantidad de pagos por cuota, con el mismo medio o distintos, hasta completarla. Siempre la cuota pendiente más antigua; un pago no cubre varias cuotas |
| Fecha del pago | No puede ser futura, ni anterior al préstamo o al último pago |
| Pago adelantado | No existe: se paga cuota por cuota (los adelantos anteriores a `21` se ven en el historial) |
| Sedes | Trujillo, Piura, Chiclayo, Chimbote y Tumbes; cada persona solo ve los datos de su sede |
| Medios de pago | Efectivo, Yape con el QR de la empresa y transferencia en caja (Yape y transferencia con N.º de operación); a distancia, link de Mercado Pago. Tarjeta ya no se acepta. El QR y las cuentas están en `frontend/src/config/empresa.js` (de prueba) |
| Teléfono del cliente | Obligatorio (7 a 15 dígitos), para cobranza y links de pago |
| Contrato | Muestra las condiciones firmadas; un adelanto posterior no lo cambia |
| Comprobantes | Después de pagar, el cliente pide boleta o factura (empresa: con su RUC; persona: con el RUC 10 que da en caja), serie única B001 / F001; si no elige al momento, se emite luego desde el historial. Lo cobrado de la cuota (interés + capital) va en una sola línea gravada que ya incluye el IGV (18 %); la mora es inafecta: el total es todo lo pagado. Cada pago se aplica a mora → interés → capital. Representación impresa simulada: no se envía a SUNAT |

Los pagos no se pueden editar ni borrar, para que el historial de caja sea confiable.

## Cargos y permisos

| Pantalla | Administrador | Gerente | Asesor |
| --- | --- | --- | --- |
| Ver clientes y préstamos | Sí | Sí | Sí |
| Registrar cliente o préstamo | Sí | No | Sí |
| Solicitudes | Sí | Sí (aprueba) | Sí (envía) |
| Pagos y Por cobrar | Sí | No | Sí |
| Indicadores y Reportes | Sí | Sí | No |
| Usuarios | Sí | No | No |

Administrador y gerente ven todas las sedes; los asesores, solo la suya. Los permisos se aplican en la base de datos (RLS de Supabase), no solo en las pantallas.

## Pruebas automáticas

`pruebas/correr.sh` crea una base nueva en un PostgreSQL local, carga los SQL de `supabase/` en orden imitando Supabase y comprueba más de 130 reglas: permisos por cargo y sede, clientes, préstamos, límite diario, solicitudes, pagos parciales, sin pago adelantado, links de Mercado Pago, indicadores e integridad de saldos.

```bash
PGHOST=localhost PGPORT=5432 PGUSER=postgres PGPASSWORD=... bash pruebas/correr.sh
```

Necesita los roles de Supabase en el servidor local (una sola vez):

```sql
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
```

En GitHub corren solas en cada PR y en cada push a `main` (`.github/workflows/pruebas.yml`), junto con el linter (`npm run lint`) y la compilación del frontend. Si algo falla, el PR aparece en rojo antes del merge.

## Datos de demostración

Para presentar el sistema con datos, ejecuta `supabase/demo/datos_demo.sql` en el SQL Editor (después de 01..20). Carga 13 clientes **ficticios** en Trujillo, Piura y Chiclayo, cada uno con un caso distinto:

| Caso | Dónde se ve |
|---|---|
| Préstamos al día, con cuotas pagadas | Préstamos, Indicadores |
| Préstamos vencidos con mora y contactos de cobranza | Por cobrar |
| Préstamo con más de 360 días sin pagar (cobranza judicial) | Préstamos → buscar «Mendoza Arce» |
| Préstamos cancelados | Préstamos → Cancelados |
| Cuota pagada por partes (efectivo, Yape y transferencia) y cuota pagada con Yape | Detalle del préstamo |
| Empresa con representante legal | Clientes |
| Solicitud que supera el tope, pendiente | Solicitudes (gerente) |

Las fechas se calculan desde el día en que se ejecuta. Los préstamos y pagos se crean con las mismas funciones del sistema, así que respetan todas las reglas. Los préstamos y pagos quedan a nombre del asesor de cada sede (si no hay, del administrador). Todo va marcado con correo `@demo.nexo.test` y se borra con `supabase/demo/borrar_demo.sql`, sin tocar los datos reales. Las pruebas automáticas cargan y borran la demo en cada PR.

## Tecnologías

- **Frontend:** React 18 + Vite, en `frontend/`.
- **Backend:** Node.js 20 + Express, en `backend/`. Consulta DNI/RUC, administra usuarios y conecta con Mercado Pago.
- **Base de datos:** Supabase (PostgreSQL con RLS, funciones y Realtime), en `supabase/`.
- **Despliegue:** Render, configurado en `render.yaml`.

## Instalación

### 1. Base de datos (Supabase)

En **SQL Editor**, ejecuta los archivos de `supabase/` en orden:

| Archivo | Qué hace |
| --- | --- |
| `01_esquema.sql` | Tablas, vistas y reglas de acceso |
| `02_usuarios_iniciales.sql` | Perfiles del primer administrador y gerente (antes crea los usuarios en Authentication) |
| `04_sedes_tcea_limite.sql` | Sedes, TCEA, límite diario y cálculo del cronograma |
| `05_dni_personal.sql` | DNI del personal |
| `06_pagos_en_linea.sql` | Links de pago de Mercado Pago |
| `07_seguridad_autoria.sql` | Registro de quién crea cada dato |
| `08_pago_adelantado.sql` | Pago adelantado |
| `09_tiempo_real.sql` | Actualización en tiempo real |
| `10_sin_yape.sql` | Bloquea Yape como método de pago |
| `11_limite_diario.sql` | Fija el límite diario por asesor en S/ 50 000 |
| `12_tope_con_aprobacion.sql` | Permite superar el tope por cliente con aprobación del gerente |
| `13_tasa_mensual_sin_parciales.sql` | Tasa de 30 % mensual y cuotas solo completas |
| `14_solicitudes_causa.sql` | Guarda qué límite supera cada solicitud |
| `15_anular_links.sql` | Anula los links de pago de cuotas ya pagadas o cambiadas |
| `16_coherencia.sql` | Contrato original, fecha de pago válida, teléfono obligatorio, sin cargo Recepcionista (el mínimo de S/ 500 lo quitan el 19 y el 22) |
| `17_rechazo_con_motivo.sql` | Rechazar una solicitud exige motivo también en la base |
| `18_libro_reclamaciones.sql` | Libro de Reclamaciones: tabla `reclamos` por sede, solo el backend registra, gerente y administrador responden |
| `19_medios_de_pago.sql` | Sin monto mínimo; transferencia con N.º de operación; Yape por Mercado Pago; hasta 2 pagos por cuota |
| `20_mora_y_extrajudicial.sql` | Mora de 1 % diario sobre la cuota vencida (se cobra junto con la cuota); préstamo en cobranza judicial tras 1 año sin pagos, ya no recibe pagos |
| `21_pagos_simples.sql` | Sin pago adelantado; cualquier cantidad de pagos por cuota; Yape en caja con QR y N.º de operación |
| `22_sin_monto_minimo.sql` | Quita del todo el monto mínimo: la validación del préstamo solo exige monto mayor que cero (límite diario y tope por cliente siguen igual) |
| `23_referencia_unica.sql` | Un N.º de operación no se repite en transferencias ni en Yape (sin distinguir mayúsculas ni espacios); antes revisa que no haya repetidos |
| `24_mora_pausa_y_otras_sedes.sql` | Mora de 1 % diario sobre lo que falta de la cuota; si se amortiza con la cuota vencida, la mora se detiene hasta el siguiente vencimiento. Al buscar préstamos también salen los de otras sedes, marcados con su sede |
| `25_fecha_de_hoy_y_abono_minimo.sql` | Los pagos se registran con la fecha de hoy (solo el administrador pone una fecha pasada). Un abono menor al 10 % de la cuota se acepta, pero no detiene la mora ni cuenta para el año de cobranza judicial |
| `26_prestamos_con_atraso.sql` | Sin préstamo nuevo (ni solicitud) si el cliente tiene préstamos vencidos o en cobranza judicial; la fecha de otorgamiento sigue libre (pasada o futura); "extrajudicial" pasa a decir "cobranza judicial" |
| `27_link_por_abono.sql` | El link y el QR de Mercado Pago pueden cobrar un abono (no toda la cuota): primero la mora del día y el resto a la cuota |
| `28_telefono_9_digitos.sql` | El teléfono del cliente (persona o empresa) tiene exactamente 9 dígitos y se guarda solo con números; los clientes antiguos con otro formato se corrigen al editarlos |
| `29_sin_abono_minimo.sql` | Quita el abono mínimo del 10 % del `25`: cualquier abono a una cuota vencida detiene la mora hasta el siguiente vencimiento y cuenta para el año de cobranza judicial |
| `30_mora_sobre_la_cuota.sql` | La mora vuelve a ser el 1 % diario del monto total de la cuota, aunque tenga pagos parciales (la pausa tras un abono se mantiene) |
| `31_comprobantes.sql` | Boletas (B001) y facturas (F001): cada cuota guarda su interés y capital; cada pago se aplica a mora, interés y capital; por cada operación con interés o mora se emite un comprobante (interés con IGV incluido, mora inafecta). Personas con DNI: boleta; empresas: factura o boleta. También emite los de pagos ya registrados |
| `32_cobro_en_otras_sedes.sql` | El cliente paga en cualquier sede: cobranzas busca y cobra préstamos de otras sedes en Pagos (efectivo, Yape o QR). Quien cobra un préstamo ve ese préstamo y su comprobante; los demás de otras sedes siguen ocultos |
| `33_transferencias_con_voucher.sql` | Una transferencia solo se registra con su voucher aprobado (tabla `vouchers_transferencia`, con lo leído por la IA y el resultado). La misma foto o el mismo N.º no se aprueban dos veces. `pagar_transferencia_validada()` la llama solo el backend y registra el pago a nombre del cajero |
| `34_prestamos_otras_sedes.sql` | El asesor presta a clientes de cualquier sede (con límite diario, tope por cliente, cliente al día y solicitud al gerente, como siempre). El préstamo es de la sede del cliente; quien lo otorgó también lo ve, con su contrato y su solicitud |
| `35_fecha_simulada.sql` | Solo para pruebas: con `dias_simulados` en la configuración, `hoy()` (y el frontend) adelantan esa cantidad de días; se ve un aviso mientras está activa. Se quita borrando la clave |
| `36_dias_con_mora.sql` | Junto a la mora se muestran los días con mora pendiente (desde el último abono y sin la pausa), no los días de atraso desde el vencimiento |
| `37_factura_persona_con_ruc.sql` | La factura exige RUC. Una persona natural con negocio puede registrar su RUC 10 (10 + DNI + dígito verificador, `ruc_de_dni()`): recibe boleta con su DNI o, si la pide, factura con su RUC. Sin RUC, siempre boleta |
| `38_comprobante_pago_completo.sql` | El importe total de la boleta o factura es todo lo pagado: interés gravado con IGV + mora y amortización de capital como operaciones inafectas. Todo pago lleva comprobante. Completa los comprobantes ya emitidos con su capital |
| `39_igv_toda_la_cuota.sql` | El IGV (18 %) se calcula sobre todo lo cobrado de la cuota (interés + capital), en una sola línea gravada; la mora sigue inafecta. Recalcula los comprobantes ya emitidos (el total no cambia) |
| `40_validar_ruc_factura.sql` | Al pedir factura, la caja escribe el RUC del cliente y el sistema lo valida antes de emitirla (11 dígitos, 10 o 20, dígito verificador, que sea el RUC 10 de su DNI o el RUC 20 de la empresa) y lo guarda en su ficha. Todo RUC nuevo debe tener el dígito verificador correcto |
| `41_comprobantes_sunat.sql` | Envío de boletas y facturas a SUNAT por medio de Nubefact: guarda el estado (pendiente, enviado, aceptado, rechazado, error), los enlaces al PDF, XML y CDR, el hash y el QR. El backend envía con `NUBEFACT_RUTA` y `NUBEFACT_TOKEN` |
| `42_restaurar_emision_comprobantes.sql` | Vuelve a crear el disparador que emite el comprobante de cada pago y la versión de `pagar_cuota` que emite una boleta o factura por operación (en producción faltaban), y emite los comprobantes que faltaban |
| `43_sunat_directo.sql` | Emisión directa a SUNAT, gratis y sin proveedor (`SUNAT_MODO=beta` o `produccion`): guarda el proveedor, el XML firmado y la constancia de recepción (CDR) de cada comprobante |
| `44_comprobante_despues_del_pago.sql` | El pago ya no emite el comprobante solo: después de cobrar, el cliente pide boleta o factura. Empresa → factura con su RUC; persona natural → para factura da su RUC 10 en caja, que se valida y queda en su ficha (con `registrar_ruc_para_factura` del 40). Quita otra vez la emisión automática que restauró el 42; emitido el comprobante, la pantalla lo envía a SUNAT. Si no elige en ese momento, se emite después desde el historial |
| `45_mora_compuesta.sql` | La mora es el 1 % diario sobre lo que falta pagar de la cuota más la mora acumulada (compuesta: 100 → 1.00, luego 1.01…). Tras un abono se pausa hasta el siguiente vencimiento y después corre sobre lo que quedó (reemplaza a la regla de la 30) |
| `46_judicial_360_dias.sql` | El préstamo pasa a cobranza judicial el día 360 (no a "1 año") desde el último abono o desde el vencimiento de la cuota impaga más antigua. Ej.: préstamo del 22/11/2025 sin pagos → judicial el 16/12/2026 |
| `47_efectivo_un_decimal.sql` | En efectivo se cobra con un solo decimal (no hay monedas de 1 céntimo). Si al pagar en efectivo faltan menos de S/ 0.10, la cuota queda pagada y esos céntimos pasan a la cuota siguiente; si es la última, la empresa los asume. Cada caso queda en `redondeos_efectivo` |
| `48_efectivo_hacia_arriba.sql` | En efectivo, si lo que falta tiene céntimos sueltos (S/ 2.16), el cliente elige: S/ 2.10 (los céntimos pasan a la cuota siguiente) o S/ 2.20 (el sobrante se descuenta de la cuota siguiente). En la última cuota solo hacia abajo. `redondeos_efectivo` anota el tipo: traslado, asumido o descuento |
| `49_tcea_30_anual.sql` | Los préstamos nuevos pasan a una TCEA de 30 % anual (tasa mensual exacta 2,2104 %, guardada en el contrato de cada préstamo para el cronograma y el reparto interés/capital). Los ya otorgados no cambian |
| `50_asesor_y_cobranzas_un_solo_cargo.sql` | Asesor y cobranzas pasan a ser un solo cargo: el asesor registra clientes y préstamos, y también cobra (pagos, links, comprobantes y gestiones de cobranza). Los usuarios de cobranzas pasan a asesor con su misma sede |
| `51_redondeo_a_favor_del_cliente.sql` | Efectivo: no se cobra de más (Código de Protección al Consumidor). Una cuota de S/ 2.16 se cobra S/ 2.10, no S/ 2.20; los S/ 0.06 pasan a la cuota siguiente (en la última los asume la empresa). Reemplaza 48 |
| `52_buscar_por_dni_ruc.sql` | Los préstamos de otras sedes también se encuentran por DNI o RUC del cliente (buscador del Inicio y de Préstamos) |
| `53_reclamos_sin_asesor.sql` | El Libro de Reclamaciones solo lo ven y responden el administrador y el gerente (el asesor ya no) |
| `54_caja_y_reposicion.sql` | Caja de efectivo por sede (préstamos restan, cobros en efectivo suman; no se presta más de lo que hay) y reposición de fondos: el asesor pide, el gerente aprueba y envía, el asesor registra lo recibido. Cada sede empieza con S/ 50 000 |
| `55_apertura_y_cierre_de_caja.sql` | Apertura y cierre de caja: con la caja cerrada no se presta ni se cobra en efectivo; al cerrar se cuenta el efectivo (la diferencia queda registrada), la reposición no atendida queda "No atendida" y se pide sola la que falta para el tope. Al ejecutarlo, todas las cajas quedan cerradas |
| `56_empresa_solo_factura.sql` | Una empresa (RUC 20) solo recibe factura: ya no se le puede emitir boleta |

El archivo `03` no existe: fue reemplazado por el `04`.

### 2. Backend

```bash
cd backend
cp .env.example .env      # completa las claves
npm install
npm run dev               # http://localhost:3000
```

| Variable | Dónde se obtiene |
| --- | --- |
| `SUPABASE_URL` | Supabase → Project Settings → API → Project URL |
| `SUPABASE_SERVICE_KEY` | Supabase → Project Settings → API → clave `service_role` (secreta) |
| `APIPERU_TOKEN` | https://apiperu.dev, para consultar DNI y RUC |
| `FRONTEND_URL` | Direcciones del frontend separadas por coma, por ejemplo `http://localhost:5173` |
| `MP_ACCESS_TOKEN`, `MP_WEBHOOK_SECRET` | Mercado Pago (opcional: sin ellas la pasarela queda apagada) |
| `MP_PUBLIC_KEY` | Public Key de la misma cuenta de Mercado Pago: cobrar Yape en caja con el celular y el código de aprobación del cliente |
| `ANTHROPIC_API_KEY` | Clave de la API de Claude (platform.claude.com): lee las fotos de los vouchers de transferencia. Sin ella, la transferencia no se puede cobrar |
| `EMPRESA_BENEFICIARIO` | Palabras del nombre del beneficiario de Préstamos Castillo, separadas por coma (p. ej. `CASTILLO`). Se acepta también el nombre antiguo `NEXO_BENEFICIARIO` |
| `EMPRESA_CUENTAS` | Números de cuenta o CCI de Préstamos Castillo, separados por coma (se comparan los últimos dígitos visibles del voucher). Se muestran en el recuadro de transferencia; el de 20 dígitos es el CCI |
| `EMPRESA_TITULAR`, `EMPRESA_BANCO` | Opcionales: titular y banco que se muestran con la cuenta. Sin `EMPRESA_BANCO`, el banco sale de los 3 primeros dígitos del CCI |

### 3. Frontend

```bash
cd frontend
cp .env.example .env      # completa las claves
npm install
npm run dev               # http://localhost:5173
```

| Variable | Valor |
| --- | --- |
| `VITE_SUPABASE_URL` | La misma Project URL de Supabase |
| `VITE_SUPABASE_PUBLISHABLE_KEY` | Clave `anon` o `publishable` (es pública; la seguridad la da el RLS) |
| `VITE_API_URL` | Dirección del backend, por ejemplo `http://localhost:3000` |

Los archivos `.env` nunca se suben a GitHub.

### 4. Despliegue en Render

En Render, **New → Blueprint** apuntando a este repositorio. `render.yaml` crea el backend y el frontend; las variables se completan a mano en el panel. Cada merge a `main` se despliega solo.

## Estructura

```
backend/    API Express (usuarios, DNI/RUC, Mercado Pago)
frontend/   Aplicación React (pantallas, landing de sedes)
supabase/   Scripts SQL numerados en orden de ejecución
render.yaml Despliegue en Render
```
