// «Mis documentos» (documentos.html) del cuidador en verificación.
import { test, expect, toast } from '../../support/fixtures';
import { adminLogin, call, pdfFile, registerCaregiver, registerClient } from '../../support/api';

test('el cuidador sube los documentos que faltan hasta completar su documentación', async ({ page, request, signIn }) => {
  const cg = await registerCaregiver(request);
  await signIn(cg.username, cg.password);
  await page.goto('/documentos.html');
  await expect(page.locator('#user-chip')).toHaveText(`👤 ${cg.name} · Cuidador/a`);
  await expect(page.locator('#status-banner')).toContainText('Le faltan 6 documentos');
  await expect(page.locator('#doc-list .doc-item.missing')).toHaveCount(6);
  await expect(page.locator('#titles-card')).toBeVisible();

  const kinds = ['Documento de identidad (las dos caras en un PDF)', 'RUT ante la DIAN', 'Certificado de afiliación a salud', 'Certificado de afiliación a pensión',
    'Certificado de afiliación a la ARL', 'Certificado de inscripción en el RETHUS'];
  for (const [i, label] of kinds.entries()) {
    await page.getByLabel(`Subir ${label}`).setInputFiles(pdfFile(`doc${i}.pdf`));
    await expect(page.locator('#doc-list .doc-item.done')).toHaveCount(i + 1);
  }
  await expect(page.locator('#status-banner')).toContainText('Documentación completa');
  await expect(page.locator('#doc-list .doc-item', { hasText: 'RUT' })).toContainText('Subido: doc1.pdf');

  // Reemplazar
  await page.getByLabel('Reemplazar RUT ante la DIAN').setInputFiles(pdfFile('rut-2026.pdf'));
  await expect(page.locator('#doc-list .doc-item', { hasText: 'RUT' })).toContainText('Subido: rut-2026.pdf');
});

test('títulos: agregar y quitar', async ({ page, request, signIn }) => {
  const cg = await registerCaregiver(request);
  await signIn(cg.username, cg.password);
  await page.goto('/documentos.html');
  await expect(page.locator('#title-list')).toContainText('Todavía no ha subido títulos.');
  await page.locator('#title-input').setInputFiles(pdfFile('enfermeria.pdf'));
  await expect(toast(page, 'Documento guardado.')).toBeVisible();
  await page.locator('#title-input').setInputFiles(pdfFile('primeros-auxilios.pdf'));
  await expect(page.locator('#title-list li')).toHaveCount(2);
  await page.getByRole('button', { name: 'Quitar título 1' }).click();
  await expect(toast(page, 'Título quitado.')).toBeVisible();
  await expect(page.locator('#title-list li')).toHaveCount(1);
  await expect(page.locator('#title-list')).toContainText('Título 1primeros-auxilios.pdf');
});

test('rechaza archivos que no son PDF', async ({ page, request, signIn }) => {
  const cg = await registerCaregiver(request);
  await signIn(cg.username, cg.password);
  await page.goto('/documentos.html');
  await page.getByLabel('Subir RUT ante la DIAN').setInputFiles({ name: 'rut.docx', mimeType: 'application/msword', buffer: Buffer.from('x') });
  await expect(page.locator('#docs-error')).toContainText('debe ser un PDF');
});

test('el pase de conducción solo se pide a quien dijo que tiene pase', async ({ page, request, signIn }) => {
  const withLicense = await registerCaregiver(request, { license: true });
  await signIn(withLicense.username, withLicense.password);
  await page.goto('/documentos.html');
  await expect(page.locator('#doc-list .doc-item')).toHaveCount(7);
  await expect(page.locator('#doc-list')).toContainText('Pase de conducción');

  const noLicense = await registerCaregiver(request);
  await signIn(noLicense.username, noLicense.password);
  await page.goto('/documentos.html');
  await expect(page.locator('#doc-list .doc-item')).toHaveCount(6);
  await expect(page.locator('#doc-list')).not.toContainText('Pase de conducción');
});

test('cuando el administrador lo activa, ve el acceso a la aplicación', async ({ page, request, signIn }) => {
  const cg = await registerCaregiver(request, { docs: true });
  await signIn(cg.username, cg.password);
  await page.goto('/documentos.html');
  await expect(page.locator('#app-link')).toBeHidden();
  const admin = await adminLogin(request);
  await call(request, 'POST', `/api/admin/users/${cg.username}/status`, { token: admin.token, body: { status: 'activo' } });
  await page.reload();
  await expect(page.locator('#status-banner')).toContainText('✅ Cuenta activa.');
  await page.locator('#status-banner').getByRole('link', { name: 'Ir a la aplicación →' }).click();
  await expect(page).toHaveURL(/app\.html/);
});

test('una cuenta en verificación que abre app.html vuelve a sus documentos', async ({ page, request, signIn }) => {
  const cg = await registerCaregiver(request);
  await signIn(cg.username, cg.password);
  await page.goto('/app.html');
  await expect(page).toHaveURL(/documentos\.html/);
});

test('una cuenta que no necesita documentos sale de documentos.html', async ({ page, request, signIn }) => {
  const client = await registerClient(request);
  await signIn(client.username, client.password);
  await page.goto('/documentos.html');
  await expect(page).toHaveURL(/app\.html/);
});
