// Inicio y cierre de sesión, sesiones y estados de cuenta.
import { test, expect } from '@playwright/test';
import { ADMIN, adminLogin, call, login, ok, registerCaregiver, registerClient, registerSelfElder } from '../../support/api';

test('el administrador por defecto entra con admin/admin', async ({ request }) => {
  const res = ok(await call(request, 'POST', '/api/login', { body: ADMIN }));
  expect(res.token).toBeTruthy();
  expect(res.user).toMatchObject({ username: 'admin', role: 'admin', status: 'activo' });
  expect(JSON.stringify(res.user)).not.toContain('pbkdf2');
});

test('el usuario no distingue mayúsculas', async ({ request }) => {
  ok(await call(request, 'POST', '/api/login', { body: { username: 'ADMIN', password: 'admin' } }));
});

test('contraseña incorrecta o usuario inexistente → 401 con el mismo mensaje', async ({ request }) => {
  for (const body of [{ username: 'admin', password: 'mala' }, { username: 'nadie-xyz', password: 'admin' }, {}]) {
    const res = await call(request, 'POST', '/api/login', { body });
    expect(res.status).toBe(401);
    expect(res.body.error).toBe('Usuario o contraseña incorrectos.');
  }
});

test('/api/me exige sesión y devuelve el usuario', async ({ request }) => {
  expect((await call(request, 'GET', '/api/me')).status).toBe(401);
  expect((await call(request, 'GET', '/api/me', { token: 'token-falso' })).status).toBe(401);
  const s = await adminLogin(request);
  const me = ok(await call(request, 'GET', '/api/me', { token: s.token }));
  expect(me.user.username).toBe('admin');
});

test('cerrar sesión invalida el token', async ({ request }) => {
  const s = await adminLogin(request);
  ok(await call(request, 'POST', '/api/logout', { token: s.token, body: {} }));
  expect((await call(request, 'GET', '/api/me', { token: s.token })).status).toBe(401);
});

test('las contraseñas se guardan con hash y nunca salen por la API', async ({ request }) => {
  const client = await registerClient(request);
  const admin = await adminLogin(request);
  const { users } = ok(await call(request, 'GET', '/api/admin/users', { token: admin.token }));
  const text = JSON.stringify(users);
  expect(text).not.toContain(client.password);
  expect(text).not.toContain('pbkdf2');
  expect(users.find((u: any) => u.username === client.username).hasPassword).toBe(true);
});

test('un adulto mayor pendiente de alta no puede entrar', async ({ request }) => {
  const self = await registerSelfElder(request);
  const res = await call(request, 'POST', '/api/login', { body: { username: self.elderUsername, password: self.password } });
  expect(res.status).toBe(403);
  expect(res.body.error).toContain('pendiente de alta');
});

test('una cuenta inactiva no puede entrar y pierde sus sesiones', async ({ request }) => {
  const client = await registerClient(request);
  const session = await login(request, client.username, client.password);
  const admin = await adminLogin(request);
  ok(await call(request, 'POST', `/api/admin/users/${client.username}/status`, { token: admin.token, body: { status: 'inactivo' } }));
  expect((await call(request, 'GET', '/api/me', { token: session.token })).status).toBe(401);
  const res = await call(request, 'POST', '/api/login', { body: { username: client.username, password: client.password } });
  expect(res.status).toBe(403);
  expect(res.body.error).toContain('desactivada');
});

test('una cuenta en verificación entra, pero solo para sus documentos', async ({ request }) => {
  const cg = await registerCaregiver(request);
  const s = await login(request, cg.username, cg.password);
  expect(s.status).toBe('verificacion');
  ok(await call(request, 'GET', '/api/me', { token: s.token }));
  expect((await call(request, 'GET', '/api/caregivers', { token: s.token })).status).toBe(401);
  expect((await call(request, 'GET', '/api/me/state', { token: s.token })).status).toBe(401);
});
