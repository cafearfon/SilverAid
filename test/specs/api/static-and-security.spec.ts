// Archivos servidos por server.py: páginas públicas, tipos de contenido, service worker y archivos protegidos.
import { test, expect } from '@playwright/test';

test.describe('Archivos públicos', () => {
  for (const page of ['/', '/index.html', '/login.html', '/app.html', '/admin.html', '/usuario.html', '/documentos.html',
    '/registro-familiar.html', '/registro-cuidador.html', '/offline.html']) {
    test(`sirve ${page} como HTML UTF-8`, async ({ request }) => {
      const res = await request.get(page);
      expect(res.status()).toBe(200);
      expect(res.headers()['content-type']).toContain('text/html');
      expect(res.headers()['content-type']).toContain('utf-8');
      expect(await res.text()).toContain('SilverAid');
    });
  }

  test('registro-colaborador.html (rol unido al de cuidador) redirige al registro de cuidador', async ({ request }) => {
    const res = await request.get('/registro-colaborador.html?x=1', { maxRedirects: 0 });
    expect(res.status()).toBe(301);
    expect(res.headers()['location']).toBe('/registro-cuidador.html?x=1');
  });

  test('JS y CSS se sirven como UTF-8 con ETag', async ({ request }) => {
    const js = await request.get('/js/admin.js');
    expect(js.status()).toBe(200);
    expect(js.headers()['content-type']).toBe('text/javascript; charset=utf-8');
    const etag = js.headers()['etag'];
    expect(etag).toBeTruthy();
    const again = await request.get('/js/admin.js', { headers: { 'If-None-Match': etag } });
    expect(again.status()).toBe(304);
    const css = await request.get('/css/styles.css');
    expect(css.headers()['content-type']).toBe('text/css; charset=utf-8');
  });

  test('el manifiesto de la PWA es válido', async ({ request }) => {
    const res = await request.get('/manifest.webmanifest');
    expect(res.headers()['content-type']).toContain('application/manifest+json');
    const manifest = await res.json();
    expect(manifest.name).toContain('SilverAid');
    expect(manifest.start_url).toBeTruthy();
    expect(manifest.icons.length).toBeGreaterThan(0);
  });

  test('sw.js lleva la hora de arranque del servidor como versión', async ({ request }) => {
    const text = await (await request.get('/sw.js')).text();
    expect(text).not.toContain("const BUILD = 'dev';");
    expect(text).toMatch(/const BUILD = '\d+';/);
  });
});

test.describe('Archivos protegidos', () => {
  for (const path of ['/server.py', '/mongo_store.py', '/data/users.txt', '/README.md', '/.git/config', '/Dockerfile',
    '/docker-compose.yml', '/js/../server.py', '/css/%2e%2e/server.py', '/requirements.txt']) {
    test(`no entrega ${path}`, async ({ request }) => {
      const res = await request.get(path);
      expect(res.status()).toBe(404);
      expect(await res.text()).not.toContain('pbkdf2_sha256');
    });
  }

  test('una ruta de la API que no existe responde 404 en JSON', async ({ request }) => {
    const res = await request.get('/api/no-existe');
    expect(res.status()).toBe(404);
    expect((await res.json()).error).toBe('Ruta no encontrada.');
  });

  test('una petición con JSON inválido responde 400', async ({ request }) => {
    const res = await request.post('/api/login', { headers: { 'Content-Type': 'application/json' }, data: '{no es json' });
    expect(res.status()).toBe(400);
  });
});
