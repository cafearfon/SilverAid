// Portada, inicio de sesión, «Crear cuenta» y redirección según el rol.
import { test, expect } from '../../support/fixtures';
import { adminLogin, createActiveElder, registerCaregiver, registerClient, registerSelfElder } from '../../support/api';

test('la portada enlaza con iniciar sesión y crear cuenta', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/SilverAid/);
  await page.getByRole('link', { name: 'Iniciar sesión' }).first().click();
  await expect(page).toHaveURL(/login\.html$/);
  await expect(page.getByRole('heading', { name: 'Iniciar sesión' })).toBeVisible();
  await page.goto('/');
  await page.getByRole('link', { name: 'Crear cuenta' }).first().click();
  await expect(page.getByRole('heading', { name: 'Crear cuenta' })).toBeVisible();
});

test('«Crear cuenta» ofrece los cinco tipos y vuelve a iniciar sesión', async ({ page }) => {
  await page.goto('/login.html');
  await page.getByRole('button', { name: 'Crear una cuenta' }).click();
  const roles = page.locator('#panel-register .role-link');
  await expect(roles).toHaveCount(5);
  await expect(roles.locator('strong')).toHaveText(['Adulto mayor', 'Cliente', 'Familiar responsable', 'Cuidador/a', 'Colaborador/a']);
  await page.locator('#panel-register').getByRole('button', { name: 'Iniciar sesión' }).click();
  await expect(page.locator('#panel-login')).toBeVisible();
});

test('los enlaces antiguos #registro-cuidador llevan a su registro', async ({ page }) => {
  await page.goto('/login.html#registro-cuidador');
  await expect(page).toHaveURL(/registro-cuidador\.html$/);
});

test('avisa si faltan datos o son incorrectos', async ({ page }) => {
  await page.goto('/login.html');
  const form = page.locator('#form-login');
  await form.getByRole('button', { name: 'Entrar' }).click();
  await expect(form.locator('.form-error')).toHaveText('Escriba su usuario y su contraseña.');
  await form.getByLabel('Usuario').fill('admin');
  await form.locator('input[name="password"]').fill('incorrecta');
  await form.getByRole('button', { name: 'Entrar' }).click();
  await expect(form.locator('.form-error')).toHaveText('Usuario o contraseña incorrectos.');
});

test('el botón «Ver» muestra y oculta la contraseña', async ({ page }) => {
  await page.goto('/login.html');
  const input = page.locator('#form-login input[name="password"]');
  await input.fill('secreto');
  await page.getByRole('button', { name: 'Mostrar contraseña' }).click();
  await expect(input).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Ocultar contraseña' }).click();
  await expect(input).toHaveAttribute('type', 'password');
});

async function loginUI(page: any, username: string, password: string) {
  await page.goto('/login.html');
  await page.locator('#form-login input[name="username"]').fill(username);
  await page.locator('#form-login input[name="password"]').fill(password);
  await page.getByRole('button', { name: 'Entrar' }).click();
}

test('el administrador entra a administración y sale', async ({ page }) => {
  await loginUI(page, 'admin', 'admin');
  await expect(page).toHaveURL(/admin\.html/);
  await expect(page.getByRole('heading', { name: '👥 Usuarios' })).toBeVisible();
  await page.getByRole('button', { name: 'Salir ⎋' }).click();
  await expect(page).toHaveURL(/login\.html/);
  expect(await page.evaluate(() => localStorage.getItem('silveraid-session'))).toBeNull();
});

test('el cliente entra a la aplicación', async ({ page, request }) => {
  const client = await registerClient(request);
  await loginUI(page, client.username, client.password);
  await expect(page).toHaveURL(/app\.html/);
  await expect(page.locator('#user-chip')).toContainText(`${client.name} · Cliente`);
});

test('el adulto mayor entra a su página', async ({ page, request }) => {
  const admin = await adminLogin(request);
  const client = await registerClient(request);
  const elder = await createActiveElder(request, admin.token, client.username);
  await loginUI(page, elder.username, elder.password);
  await expect(page).toHaveURL(/usuario\.html/);
});

test('el cuidador en verificación entra a «Mis documentos»', async ({ page, request }) => {
  const cg = await registerCaregiver(request);
  await loginUI(page, cg.username, cg.password);
  await expect(page).toHaveURL(/documentos\.html/);
});

test('un adulto mayor pendiente de alta ve el aviso', async ({ page, request }) => {
  const self = await registerSelfElder(request);
  await loginUI(page, self.elderUsername, self.password);
  await expect(page.locator('#form-login .form-error')).toContainText('pendiente de alta');
});

test('con una sesión guardada login.html entra directamente', async ({ page, signIn }) => {
  await signIn('admin', 'admin');
  await page.goto('/login.html');
  await expect(page).toHaveURL(/admin\.html/);
});

test('una página protegida sin sesión vuelve a login', async ({ page }) => {
  for (const path of ['/app.html', '/admin.html', '/usuario.html', '/documentos.html']) {
    await page.goto(path);
    await expect(page, path).toHaveURL(/login\.html/);
  }
});

test('un cliente que abre admin.html vuelve a la aplicación', async ({ page, request, signIn }) => {
  const client = await registerClient(request);
  await signIn(client.username, client.password);
  await page.goto('/admin.html');
  await expect(page).toHaveURL(/app\.html/);
});
