import { defineConfig, devices } from '@playwright/test';

/**
 * Pruebas de SilverAid.
 *  - api:      la API de server.py, sin navegador.
 *  - chromium: la aplicación en un navegador de escritorio.
 *  - mobile:   las pantallas en un teléfono (Pixel 7).
 *
 * Cada ejecución arranca su propio server.py (puerto SA_TEST_PORT, 8123 por defecto) con una carpeta de datos
 * vacía (test/.data): solo existen admin/admin, los 5 cuidadores y los 5 servicios de ejemplo. Los datos reales
 * (data/) y un servidor ya abierto en el puerto 8000 no se tocan.
 */
const PORT = Number(process.env.SA_TEST_PORT || 8123);
const { defaultBrowserType: _ignored, ...pixel } = devices['Pixel 7'];

const common = {
  locale: 'es-ES',
  timezoneId: 'America/Bogota',
  // Service worker activo, como en un navegador real (cada prueba empieza con un navegador limpio).
  serviceWorkers: 'allow' as const,
};

export default defineConfig({
  testDir: './specs',
  timeout: 45_000,
  expect: { timeout: 8_000 },
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  retries: process.env.CI ? 1 : 0,
  forbidOnly: !!process.env.CI,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'playwright-report' }]],
  outputDir: 'test-results',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    ...common,
  },
  projects: [
    { name: 'api', testMatch: /api[\\/].*\.spec\.ts$/ },
    { name: 'chromium', testMatch: /e2e[\\/].*\.spec\.ts$/, use: { ...devices['Desktop Chrome'], ...common } },
    { name: 'mobile', testMatch: /mobile[\\/].*\.spec\.ts$/, use: { ...pixel, ...common } },
  ],
  webServer: {
    command: `node scripts/start-server.mjs ${PORT}`,
    url: `http://127.0.0.1:${PORT}/login.html`,
    reuseExistingServer: false,
    timeout: 60_000,
    stdout: 'ignore',
    stderr: 'pipe',
  },
});
