// API que usa la aplicación: familia del adulto mayor, cuidadores, documentos y sincronización de datos.
import { test, expect } from '@playwright/test';
import {
  PASSWORD, adminLogin, call, createActiveElder, login, ok, pdf, registerCaregiver, registerClient,
  registerFamiliar, uniq,
} from '../../support/api';

test.describe('Mis adultos mayores (/api/elders)', () => {
  test('el cliente ve a su adulto mayor con las solicitudes y las aprueba', async ({ request }) => {
    const client = await registerClient(request);
    const fam = await registerFamiliar(request, client.elder.document, 'Hijo/a');
    const s = await login(request, client.username, client.password);
    const { elders } = ok(await call(request, 'GET', '/api/elders', { token: s.token }));
    expect(elders).toHaveLength(1);
    expect(elders[0]).toMatchObject({ username: client.elder.username, status: 'pendiente' });
    expect(elders[0].family).toEqual([expect.objectContaining({ username: fam.username, status: 'pendiente', relation: 'Hijo/a' })]);

    ok(await call(request, 'POST', `/api/elders/${client.elder.username}/family/${fam.username}/approve`, { token: s.token, body: {} }));
    const after = ok(await call(request, 'GET', '/api/elders', { token: s.token })).elders[0];
    expect(after.family[0].status).toBe('activo');
  });

  test('el familiar ve su solicitud en espera y, al aprobarla, al adulto mayor; puede salir de la familia', async ({ request }) => {
    const client = await registerClient(request);
    const fam = await registerFamiliar(request, client.elder.document, 'Nieto/a');
    const fs = await login(request, fam.username, fam.password);
    let res = ok(await call(request, 'GET', '/api/elders', { token: fs.token }));
    expect(res.elders).toEqual([]);
    expect(res.requests).toEqual([expect.objectContaining({ elder: client.elder.name })]);

    const cs = await login(request, client.username, client.password);
    ok(await call(request, 'POST', `/api/elders/${client.elder.username}/family/${fam.username}/approve`, { token: cs.token, body: {} }));
    res = ok(await call(request, 'GET', '/api/elders', { token: fs.token }));
    expect(res.elders[0]).toMatchObject({ username: client.elder.username, relation: 'Nieto/a', clientName: client.name });

    // El familiar no puede aprobar ni añadir; sí salir.
    expect((await call(request, 'POST', `/api/elders/${client.elder.username}/family`, { token: fs.token, body: {} })).status).toBe(403);
    ok(await call(request, 'DELETE', `/api/elders/${client.elder.username}/family/${fam.username}`, { token: fs.token }));
    expect(ok(await call(request, 'GET', '/api/elders', { token: fs.token })).elders).toEqual([]);
  });

  test('el cliente añade a un familiar por su documento', async ({ request }) => {
    const client = await registerClient(request);
    const other = await registerClient(request);
    const fam = await registerFamiliar(request, other.elder.document); // su cuenta de familiar existe
    const s = await login(request, client.username, client.password);
    const path = `/api/elders/${client.elder.username}/family`;
    ok(await call(request, 'POST', path, { token: s.token, body: { docType: 'CC', document: fam.document, relation: 'Sobrino/a' } }));
    const { elders } = ok(await call(request, 'GET', '/api/elders', { token: s.token }));
    expect(elders[0].family[0]).toMatchObject({ username: fam.username, status: 'activo', relation: 'Sobrino/a' });

    const missing = await call(request, 'POST', path, { token: s.token, body: { docType: 'CC', document: '99999999999', relation: 'Hijo/a' } });
    expect(missing.status).toBe(404);
    expect(missing.body.error).toContain('No hay ningún familiar responsable registrado');
  });

  test('un cliente no gestiona la familia de un adulto mayor ajeno', async ({ request }) => {
    const a = await registerClient(request);
    const b = await registerClient(request);
    const fam = await registerFamiliar(request, a.elder.document);
    const sb = await login(request, b.username, b.password);
    const res = await call(request, 'POST', `/api/elders/${a.elder.username}/family/${fam.username}/approve`, { token: sb.token, body: {} });
    expect(res.status).toBe(403);
  });

  test('el cliente registra a otro adulto mayor (pendiente de alta)', async ({ request }) => {
    const client = await registerClient(request);
    const s = await login(request, client.username, client.password);
    const username = uniq('otro');
    const res = ok(await call(request, 'POST', '/api/elders', { token: s.token, body: { name: 'Otro Mayor', username, password: PASSWORD } }), 201);
    expect(res.user).toMatchObject({ role: 'usuario', status: 'pendiente', client: client.username });
    expect(ok(await call(request, 'GET', '/api/elders', { token: s.token })).elders).toHaveLength(2);
  });

  test('otros roles no usan /api/elders', async ({ request }) => {
    const admin = await adminLogin(request);
    expect((await call(request, 'GET', '/api/elders', { token: admin.token })).status).toBe(403);
  });
});

test('el adulto mayor ve a su cliente y familiares activos como contactos de emergencia', async ({ request }) => {
  const admin = await adminLogin(request);
  const client = await registerClient(request);
  const elder = await createActiveElder(request, admin.token, client.username);
  const fam = await registerFamiliar(request, client.elder.document);
  ok(await call(request, 'POST', `/api/admin/users/${elder.username}/family`, { token: admin.token, body: { member: fam.username, relation: 'Hija' } }));
  const s = await login(request, elder.username, elder.password);
  const { family } = ok(await call(request, 'GET', '/api/me/family', { token: s.token }));
  expect(family).toEqual(expect.arrayContaining([
    expect.objectContaining({ name: client.name, relation: 'Cliente', client: true }),
    expect.objectContaining({ name: fam.name, relation: 'Hija', client: false }),
  ]));
  const cs = await login(request, client.username, client.password);
  expect((await call(request, 'GET', '/api/me/family', { token: cs.token })).status).toBe(403);
});

test('la red de cuidadores muestra solo los datos públicos', async ({ request }) => {
  const client = await registerClient(request);
  const s = await login(request, client.username, client.password);
  const { caregivers } = ok(await call(request, 'GET', '/api/caregivers', { token: s.token }));
  expect(caregivers.length).toBeGreaterThanOrEqual(5);
  const c = caregivers.find((x: any) => x.id === 'c4');
  expect(c).toMatchObject({ name: 'Pedro Sánchez', experience: 12 });
  expect(c.document).toBeUndefined();
  expect(c.phone).toBeUndefined();
});

test.describe('Mis documentos (/api/me/documents)', () => {
  test('el cuidador sube sus documentos uno a uno hasta completarlos', async ({ request }) => {
    const cg = await registerCaregiver(request);
    const s = await login(request, cg.username, cg.password);
    let user: any;
    for (const kind of ['documento', 'rut', 'salud', 'pension', 'arl', 'rethus']) {
      ({ user } = ok(await call(request, 'POST', '/api/me/documents', { token: s.token, body: { kind, file: pdf(`${kind}.pdf`) } })));
    }
    expect(user.missingDocuments).toEqual([]);
    // Reemplazar un documento mantiene uno solo.
    ({ user } = ok(await call(request, 'POST', '/api/me/documents', { token: s.token, body: { kind: 'rut', file: pdf('rut-nuevo.pdf') } })));
    expect(user.attachments.rut).toBe('rut-nuevo.pdf');
  });

  test('títulos: hasta 5, y al quitar uno se renumeran', async ({ request }) => {
    const cg = await registerCaregiver(request);
    const s = await login(request, cg.username, cg.password);
    let user: any;
    for (let i = 1; i <= 5; i++) {
      ({ user } = ok(await call(request, 'POST', '/api/me/documents', { token: s.token, body: { kind: 'titulos', file: pdf(`t${i}.pdf`) } })));
    }
    const sixth = await call(request, 'POST', '/api/me/documents', { token: s.token, body: { kind: 'titulos', file: pdf('t6.pdf') } });
    expect(sixth.body.error).toContain('como máximo 5');
    ({ user } = ok(await call(request, 'DELETE', '/api/me/documents/titulos-2', { token: s.token })));
    expect(user.attachments).toMatchObject({ 'titulos-1': 't1.pdf', 'titulos-2': 't3.pdf', 'titulos-4': 't5.pdf' });
    expect(user.attachments['titulos-5']).toBeUndefined();
    expect((await call(request, 'DELETE', '/api/me/documents/titulos-9', { token: s.token })).status).toBe(404);
  });

  test('cada rol solo sube sus documentos y solo PDF', async ({ request }) => {
    const cg = await registerCaregiver(request, { license: false });
    const s = await login(request, cg.username, cg.password);
    // Sin pase de conducción no le corresponde subir el pase.
    expect((await call(request, 'POST', '/api/me/documents', { token: s.token, body: { kind: 'pase', file: pdf() } })).body.error)
      .toContain('no corresponde');
    expect((await call(request, 'POST', '/api/me/documents', { token: s.token, body: { kind: 'pago', file: pdf() } })).status).toBe(400);
    const notPdf = await call(request, 'POST', '/api/me/documents', { token: s.token,
      body: { kind: 'documento', file: { name: 'x.pdf', data: Buffer.from('GIF89a').toString('base64') } } });
    expect(notPdf.body.error).toContain('debe ser un PDF');
    const client = await registerClient(request);
    const cs = await login(request, client.username, client.password);
    expect((await call(request, 'POST', '/api/me/documents', { token: cs.token, body: { kind: 'rut', file: pdf() } })).status).toBe(403);
  });
});

test.describe('Datos de la aplicación (/api/me/state)', () => {
  test('gana el cambio más reciente', async ({ request }) => {
    const client = await registerClient(request);
    const s = await login(request, client.username, client.password);
    expect(ok(await call(request, 'GET', '/api/me/state', { token: s.token }))).toEqual({ state: null, updatedAt: 0 });

    const saved = ok(await call(request, 'PUT', '/api/me/state', { token: s.token, body: { state: { meds: [], nota: 'ñandú' }, updatedAt: 2000 } }));
    expect(saved).toMatchObject({ saved: true, updatedAt: 2000 });
    const older = ok(await call(request, 'PUT', '/api/me/state', { token: s.token, body: { state: { meds: [1] }, updatedAt: 1000 } }));
    expect(older).toMatchObject({ saved: false, updatedAt: 2000, state: { nota: 'ñandú' } });
    expect(ok(await call(request, 'GET', '/api/me/state', { token: s.token })).state.nota).toBe('ñandú');
  });

  test('rechaza datos no válidos', async ({ request }) => {
    const client = await registerClient(request);
    const s = await login(request, client.username, client.password);
    for (const body of [{ state: 'x', updatedAt: 1 }, { state: {}, updatedAt: 0 }, { state: {} }]) {
      expect((await call(request, 'PUT', '/api/me/state', { token: s.token, body })).status).toBe(400);
    }
  });

  test('los datos de cada usuario están separados', async ({ request }) => {
    const a = await registerClient(request);
    const b = await registerClient(request);
    const sa = await login(request, a.username, a.password);
    const sb = await login(request, b.username, b.password);
    ok(await call(request, 'PUT', '/api/me/state', { token: sa.token, body: { state: { de: 'a' }, updatedAt: 5 } }));
    expect(ok(await call(request, 'GET', '/api/me/state', { token: sb.token })).state).toBeNull();
  });
});
