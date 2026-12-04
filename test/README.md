# Pruebas de SilverAid

Pruebas automáticas con [Playwright](https://playwright.dev): la API de `server.py` y la aplicación en un navegador
real (Chromium de escritorio y un teléfono Pixel 7).

## Ejecutarlas

Necesita Node.js 18+ y Python 3.

```bash
cd test
npm install
npx playwright install chromium     # solo la primera vez

npm test                 # todas (unas 200 pruebas, ~2 min)
npm run test:api         # solo la API
npm run test:e2e         # solo el navegador
npm run test:ui          # modo interactivo para ver cada paso
npm run report           # informe HTML de la última ejecución
```

Cada ejecución arranca su propio `server.py` en el puerto **8123** (variable `SA_TEST_PORT`) con una carpeta de
datos **vacía** (`test/.data`, se borra al empezar): solo existen `admin/admin`, los 5 cuidadores y los 5 servicios
de ejemplo. Sus datos de `data/` y un servidor abierto en el puerto 8000 no se tocan. Si `python` no es el comando
de Python en su equipo, indíquelo con la variable `PYTHON` (por ejemplo `PYTHON=python3 npm test`).

Cada prueba crea sus propias cuentas (usuarios y documentos únicos), así que se ejecutan en paralelo y en cualquier
orden. Las pruebas del navegador fallan también si la página lanza algún error de JavaScript.

## Qué se prueba

| Archivo | Qué cubre |
|---------|-----------|
| `specs/api/static-and-security.spec.ts` | Páginas públicas, tipos de contenido UTF-8, ETag, manifiesto, versión de `sw.js`; que nunca se entreguen `server.py`, `data/`, `.git`, `README.md`… (también con `../`) |
| `specs/api/auth.spec.ts` | Inicio y cierre de sesión, `/api/me`, contraseñas con hash, cuentas pendientes, inactivas y en verificación |
| `specs/api/register.spec.ts` | Registro de cliente, adulto mayor (con pago), familiar y cuidador (con documento y pase de conducción), con todas sus validaciones y duplicados |
| `specs/api/admin.spec.ts` | Usuarios, estados y altas, eliminar, clientes, cambio de cliente, familiares, catálogo, fichas de cuidadores, adjuntos y llamadas SOS |
| `specs/api/app.spec.ts` | Mis adultos mayores y familiares, contactos de emergencia, red de cuidadores, Mis documentos (títulos incluidos) y sincronización de datos |
| `specs/e2e/login.spec.ts` | Portada, inicio de sesión, «Crear cuenta», redirección según el rol y páginas protegidas |
| `specs/e2e/registro.spec.ts` | Los cinco registros por pasos: validación de cada paso, volver atrás, archivos PDF y a dónde lleva al terminar |
| `specs/e2e/documentos.spec.ts` | Subir, reemplazar y quitar documentos y títulos; activación por el administrador |
| `specs/e2e/app.spec.ts` | La aplicación: inicio, texto grande/contraste, medicamentos (con la hora fijada), avisos de dosis olvidadas, familia (citas, tareas, turnos, contactos), emergencia y caídas, asistente, cuidadores y sincronización entre dispositivos |
| `specs/e2e/familia-responsable.spec.ts` | «Mis adultos mayores» del cliente y del familiar responsable |
| `specs/e2e/usuario.spec.ts` | Página del adulto mayor: inicio, dosis, citas y botón de ayuda |
| `specs/e2e/admin.spec.ts` | Todas las pestañas de administración, incluidas las altas pendientes de cuidadores |
| `specs/e2e/pwa.spec.ts` | Service worker, uso sin conexión, `offline.html` y avisos SOS en cola sin conexión |
| `specs/mobile/mobile.spec.ts` | Teléfono: sin desbordes, menú ☰, barra de navegación abajo y página del adulto mayor |

`support/api.ts` tiene las utilidades para preparar datos por la API (registrar cada tipo de cuenta, iniciar sesión,
PDF de prueba) y `support/fixtures.ts`, las del navegador (sesión iniciada, hora fija, avisos).
