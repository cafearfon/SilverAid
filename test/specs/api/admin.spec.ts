// API de administración: usuarios, estados, clientes, familiares, catálogo, cuidadores y llamadas SOS.
import { test, expect } from '@playwright/test';
import {
  PASSWORD, adminLogin, adminUser, call, contact, createActiveElder, docNumber, login, ok, registerCaregiver,
  registerClient, registerCollaborator, registerFamiliar, uniq,
} from '../../support/api';

test('solo el administrador usa /api/admin', async ({ request }) => {
  const client = await registerClient(request);
  const s = await login(request, client.username, client.password);
  for (const path of ['/api/admin/users', '/api/admin/services', '/api/admin/caregivers', '/api/admin/sos']) {
    expect((await call(request, 'GET', path, { token: s.token })).status).toBe(403);
    expect((await call(request, 'GET', path)).status).toBe(401);
  }
});

test.describe('Usuarios (adultos mayores)', () => {
  test('crea un adulto mayor activo con su ficha y su cliente', async ({ request }) => {
    const admin = await adminLogin(request);
    const client = await registerClient(request);
    const elder = await createActiveElder(request, admin.token, client.username);
    const { user } = await adminUser(request, admin.token, elder.username);
    expect(user).toMatchObject({ role: 'usuario', status: 'activo', client: client.username, bloodType: 'O-', phone: '6087654321' });
    expect((await login(request, elder.username, elder.password)).role).toBe('usuario');
  });

  test('valida la ficha: cliente registrado, teléfonos y sangre', async ({ request }) => {
    const admin = await adminLogin(request);
    const client = await registerClient(request);
    const base = { username: uniq('eld'), password: PASSWORD, name: 'Pepa', address: 'Calle 1', phone: '6081234567',
      mobile: '3101234567', bloodType: 'B+', client: client.username };
    const create = (over: object) => call(request, 'POST', '/api/admin/users', { token: admin.token, body: { ...base, ...over } });
    expect((await create({ client: 'no-existe' })).body.error).toContain('cliente asociado');
    expect((await create({ client: 'admin' })).body.error).toContain('cliente asociado');
    expect((await create({ phone: 'x' })).body.error).toContain('teléfono válido');
    expect((await create({ bloodType: 'Z' })).body.error).toContain('tipo de sangre');
    expect((await create({ address: '' })).body.error).toContain('dirección');
  });

  test('edita nombre, ficha y contraseña', async ({ request }) => {
    const admin = await adminLogin(request);
    const client = await registerClient(request);
    const elder = await createActiveElder(request, admin.token, client.username);
    const res = ok(await call(request, 'PUT', `/api/admin/users/${elder.username}`, {
      token: admin.token,
      body: { name: 'Carmen Editada', address: 'Nueva 1', phone: '6080000000', mobile: '3100000000', bloodType: 'AB+',
        client: client.username, newPassword: 'nueva123' },
    }));
    expect(res.user).toMatchObject({ name: 'Carmen Editada', bloodType: 'AB+', address: 'Nueva 1' });
    await login(request, elder.username, 'nueva123');
    const bad = await call(request, 'PUT', `/api/admin/users/${elder.username}`, { token: admin.token, body: { name: 'X', newPassword: '12' } });
    expect(bad.status).toBe(400);
  });

  test('no da de alta a un adulto mayor sin contraseña; sí después de asignársela', async ({ request }) => {
    const admin = await adminLogin(request);
    const client = await registerClient(request);
    const status = () => call(request, 'POST', `/api/admin/users/${client.elder.username}/status`, { token: admin.token, body: { status: 'activo' } });
    const first = await status();
    expect(first.status).toBe(400);
    expect(first.body.error).toContain('todavía no tiene contraseña');
    ok(await call(request, 'PUT', `/api/admin/users/${client.elder.username}`, {
      token: admin.token,
      body: { name: client.elder.name, address: 'Calle 2', phone: '6081112222', mobile: '3101112222', bloodType: 'O+',
        client: client.username, newPassword: 'abuela1' },
    }));
    expect(ok(await status()).user.status).toBe('activo');
    await login(request, client.elder.username, 'abuela1');
  });

  test('estados válidos y protección de la propia cuenta', async ({ request }) => {
    const admin = await adminLogin(request);
    const client = await registerClient(request);
    expect((await call(request, 'POST', `/api/admin/users/${client.username}/status`, { token: admin.token, body: { status: 'raro' } })).status).toBe(400);
    expect((await call(request, 'POST', '/api/admin/users/admin/status', { token: admin.token, body: { status: 'inactivo' } })).body.error)
      .toContain('propia cuenta');
    expect((await call(request, 'DELETE', '/api/admin/users/admin', { token: admin.token })).body.error).toContain('propia cuenta');
    expect((await call(request, 'POST', '/api/admin/users/no-existe/status', { token: admin.token, body: { status: 'activo' } })).status).toBe(404);
  });

  test('no elimina a un cliente con adultos mayores; sí al adulto mayor y luego al cliente', async ({ request }) => {
    const admin = await adminLogin(request);
    const client = await registerClient(request);
    const blocked = await call(request, 'DELETE', `/api/admin/users/${client.username}`, { token: admin.token });
    expect(blocked.status).toBe(400);
    expect(blocked.body.error).toContain('es el cliente de');
    ok(await call(request, 'DELETE', `/api/admin/users/${client.elder.username}`, { token: admin.token }));
    ok(await call(request, 'DELETE', `/api/admin/users/${client.username}`, { token: admin.token }));
    expect((await adminUser(request, admin.token, client.username)).user).toBeUndefined();
  });
});

test.describe('Cuidadores y colaboradores en verificación', () => {
  test('no se activa a un cuidador con documentos pendientes', async ({ request }) => {
    const admin = await adminLogin(request);
    const cg = await registerCaregiver(request);
    const res = await call(request, 'POST', `/api/admin/users/${cg.username}/status`, { token: admin.token, body: { status: 'activo' } });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('faltan documentos');
  });

  test('un cuidador con todos los documentos se activa y entra a la aplicación', async ({ request }) => {
    const admin = await adminLogin(request);
    const cg = await registerCaregiver(request, { docs: true });
    expect(ok(await call(request, 'POST', `/api/admin/users/${cg.username}/status`, { token: admin.token, body: { status: 'activo' } })).user.status).toBe('activo');
    const s = await login(request, cg.username, cg.password);
    ok(await call(request, 'GET', '/api/caregivers', { token: s.token }));
  });

  test('el administrador descarga los PDF adjuntos', async ({ request }) => {
    const admin = await adminLogin(request);
    const col = await registerCollaborator(request, { docs: true });
    const doc = ok(await call(request, 'GET', `/api/admin/users/${col.username}/attachments/documento`, { token: admin.token }));
    expect(doc).toMatchObject({ name: 'cedula.pdf', type: 'application/pdf' });
    expect(Buffer.from(doc.data, 'base64').toString().startsWith('%PDF')).toBe(true);
    expect((await call(request, 'GET', `/api/admin/users/${col.username}/attachments/rut`, { token: admin.token })).status).toBe(404);
  });

  test('rechazar (eliminar) una cuenta borra también sus adjuntos', async ({ request }) => {
    const admin = await adminLogin(request);
    const cg = await registerCaregiver(request, { docs: true });
    ok(await call(request, 'DELETE', `/api/admin/users/${cg.username}`, { token: admin.token }));
    expect((await call(request, 'GET', `/api/admin/users/${cg.username}/attachments/rut`, { token: admin.token })).status).toBe(404);
    expect((await call(request, 'POST', '/api/login', { body: { username: cg.username, password: cg.password } })).status).toBe(401);
  });
});

test.describe('Clientes y familiares responsables', () => {
  test('crea un cliente desde administración (salud opcional)', async ({ request }) => {
    const admin = await adminLogin(request);
    const username = uniq('cli');
    const res = ok(await call(request, 'POST', '/api/admin/clients', {
      token: admin.token,
      body: { username, password: PASSWORD, ...contact('Cliente Admin'), docType: 'CE', document: docNumber(),
        elderName: 'Abuelo Admin', elderDocType: 'PA', elderDocument: 'AB' + docNumber(), elderAddress: 'Calle 3',
        elderMobile: '3100001111', elderBloodType: 'B-' },
    }), 201);
    expect(res.user).toMatchObject({ role: 'cliente', registeredBy: 'admin' });
  });

  test('cambia el cliente de un adulto mayor', async ({ request }) => {
    const admin = await adminLogin(request);
    const a = await registerClient(request);
    const b = await registerClient(request);
    ok(await call(request, 'POST', `/api/admin/users/${a.elder.username}/holder`, { token: admin.token, body: { client: b.username } }));
    expect((await adminUser(request, admin.token, a.elder.username)).user.client).toBe(b.username);
    expect((await call(request, 'POST', `/api/admin/users/${a.elder.username}/holder`, { token: admin.token, body: { client: 'admin' } })).status).toBe(400);
  });

  test('aprueba, quita y vuelve a añadir a un familiar', async ({ request }) => {
    const admin = await adminLogin(request);
    const client = await registerClient(request);
    const fam = await registerFamiliar(request, client.elder.document);
    const base = `/api/admin/users/${client.elder.username}/family`;
    ok(await call(request, 'POST', `${base}/${fam.username}/approve`, { token: admin.token, body: {} }));
    let { family } = await adminUser(request, admin.token, client.elder.username);
    expect(family[client.elder.username][0].status).toBe('activo');
    ok(await call(request, 'DELETE', `${base}/${fam.username}`, { token: admin.token }));
    ({ family } = await adminUser(request, admin.token, client.elder.username));
    expect(family[client.elder.username]).toEqual([]);
    ok(await call(request, 'POST', base, { token: admin.token, body: { member: fam.username, relation: 'Sobrino/a' } }));
    ({ family } = await adminUser(request, admin.token, client.elder.username));
    expect(family[client.elder.username][0]).toMatchObject({ status: 'activo', relation: 'Sobrino/a' });
    expect((await call(request, 'POST', base, { token: admin.token, body: { member: client.username } })).status).toBe(404);
  });

  test('crea un familiar responsable ya unido al adulto mayor', async ({ request }) => {
    const admin = await adminLogin(request);
    const client = await registerClient(request);
    const username = uniq('fam');
    const res = ok(await call(request, 'POST', '/api/admin/family-members', {
      token: admin.token,
      body: { username, password: PASSWORD, ...contact('Familiar Admin'), docType: 'CC', document: docNumber(),
        joinElder: client.elder.username, relation: 'Hermano/a' },
    }), 201);
    expect(res.joined).toBe(client.elder.name);
    const { family } = await adminUser(request, admin.token, client.elder.username);
    expect(family[client.elder.username][0]).toMatchObject({ username, status: 'activo' });
    expect((await call(request, 'POST', '/api/admin/family-members', { token: admin.token, body: {} })).body.error).toBe('Elija el adulto mayor.');
  });

  test('anota el envío del catálogo por WhatsApp o correo', async ({ request }) => {
    const admin = await adminLogin(request);
    const client = await registerClient(request);
    const res = ok(await call(request, 'POST', `/api/admin/users/${client.username}/catalog`, { token: admin.token, body: { channel: 'whatsapp' } }));
    expect(res.user.catalogSent).toMatch(/· WhatsApp$/);
    expect((await call(request, 'POST', `/api/admin/users/${client.username}/catalog`, { token: admin.token, body: { channel: 'fax' } })).status).toBe(400);
    expect((await call(request, 'POST', `/api/admin/users/${client.elder.username}/catalog`, { token: admin.token, body: { channel: 'email' } })).status).toBe(404);
  });
});

test.describe('Catálogo de servicios', () => {
  test('trae los 5 servicios de ejemplo', async ({ request }) => {
    const admin = await adminLogin(request);
    const { services } = ok(await call(request, 'GET', '/api/admin/services', { token: admin.token }));
    expect(services.map((s: any) => s.id)).toEqual(expect.arrayContaining(['s1', 's2', 's3', 's4', 's5']));
  });

  test('crea, edita, desactiva y elimina un servicio', async ({ request }) => {
    const admin = await adminLogin(request);
    const created = ok(await call(request, 'POST', '/api/admin/services', {
      token: admin.token, body: { name: 'Fisioterapia', description: 'En casa', price: '$50.000' },
    }), 201).service;
    expect(created).toMatchObject({ name: 'Fisioterapia', active: true });
    const edited = ok(await call(request, 'PUT', `/api/admin/services/${created.id}`, {
      token: admin.token, body: { name: 'Fisioterapia a domicilio', description: 'En casa', price: '', active: false },
    })).service;
    expect(edited).toMatchObject({ name: 'Fisioterapia a domicilio', active: false });
    ok(await call(request, 'DELETE', `/api/admin/services/${created.id}`, { token: admin.token }));
    expect((await call(request, 'DELETE', `/api/admin/services/${created.id}`, { token: admin.token })).status).toBe(404);
    expect((await call(request, 'POST', '/api/admin/services', { token: admin.token, body: { name: '' } })).status).toBe(400);
  });
});

test.describe('Fichas de cuidadores', () => {
  const body = (over: object = {}) => ({ name: 'Elena Prueba', document: 'D' + docNumber(), phone: '3001231234',
    skills: ['compania', 'compras'], availability: { lun: [8, 9, 10], sab: [14] }, experience: 3, zone: 'Centro', ...over });

  test('trae los 5 cuidadores de ejemplo con su horario', async ({ request }) => {
    const admin = await adminLogin(request);
    const { caregivers } = ok(await call(request, 'GET', '/api/admin/caregivers', { token: admin.token }));
    const lucia = caregivers.find((c: any) => c.id === 'c1');
    expect(lucia).toMatchObject({ name: 'Lucía Martín', skills: ['compania', 'tecnologia'] });
    expect(lucia.availability.lun).toEqual([8, 9, 10, 11, 12]);
  });

  test('crea, edita (con cuenta) y elimina una ficha', async ({ request }) => {
    const admin = await adminLogin(request);
    const username = uniq('cgacc');
    const created = ok(await call(request, 'POST', '/api/admin/caregivers', {
      token: admin.token, body: body({ createAccount: true, username, password: PASSWORD }),
    }), 201).caregiver;
    expect(created).toMatchObject({ name: 'Elena Prueba', username, availability: { lun: [8, 9, 10], sab: [14] } });
    expect((await login(request, username, PASSWORD)).role).toBe('cuidador');

    const edited = ok(await call(request, 'PUT', `/api/admin/caregivers/${created.id}`, {
      token: admin.token, body: body({ name: 'Elena Editada', document: created.document, newPassword: 'otra1234' }),
    })).caregiver;
    expect(edited.name).toBe('Elena Editada');
    await login(request, username, 'otra1234');

    ok(await call(request, 'DELETE', `/api/admin/caregivers/${created.id}`, { token: admin.token }));
    const { caregivers } = ok(await call(request, 'GET', '/api/admin/caregivers', { token: admin.token }));
    expect(caregivers.find((c: any) => c.id === created.id)).toBeUndefined();
  });

  test('valida datos obligatorios, servicios, horario y documento repetido', async ({ request }) => {
    const admin = await adminLogin(request);
    const save = (over: object) => call(request, 'POST', '/api/admin/caregivers', { token: admin.token, body: body(over) });
    expect((await save({ phone: '' })).body.error).toContain('obligatorios');
    expect((await save({ skills: ['volar'] })).body.error).toContain('al menos un servicio');
    expect((await save({ availability: { lun: [3, 23] } })).body.error).toContain('al menos una hora');
    expect((await save({ experience: 'mucha' })).body.error).toContain('número');
    const dup = await save({ document: '1000000001' });
    expect(dup.status).toBe(409);
  });
});

test.describe('Llamadas SOS', () => {
  test('el adulto mayor pide ayuda y el administrador la atiende con una nota', async ({ request }) => {
    const admin = await adminLogin(request);
    const client = await registerClient(request);
    const fam = await registerFamiliar(request, client.elder.document);
    ok(await call(request, 'POST', `/api/admin/users/${client.elder.username}/family/${fam.username}/approve`, { token: admin.token, body: {} }));
    // Se le asigna contraseña y se le da de alta para que pueda entrar y pulsar el botón.
    ok(await call(request, 'PUT', `/api/admin/users/${client.elder.username}`, {
      token: admin.token, body: { name: client.elder.name, address: 'Calle 2', phone: '6081112222', mobile: '3101112222',
        bloodType: 'O+', client: client.username, newPassword: 'abuela1' },
    }));
    ok(await call(request, 'POST', `/api/admin/users/${client.elder.username}/status`, { token: admin.token, body: { status: 'activo' } }));
    const s = await login(request, client.elder.username, 'abuela1');

    const call1 = ok(await call(request, 'POST', '/api/sos', { token: s.token, body: { reason: 'me caí', lat: '5.53528', lng: '-73.36778' } }), 201).call;
    expect(call1).toMatchObject({ status: 'pendiente', reason: 'me caí', lat: '5.53528', username: client.elder.username });

    const { calls } = ok(await call(request, 'GET', '/api/admin/sos', { token: admin.token }));
    const listed = calls.find((c: any) => c.id === call1.id);
    expect(listed.family.map((m: any) => m.name)).toEqual(expect.arrayContaining([client.name, fam.name]));

    const attended = ok(await call(request, 'POST', `/api/admin/sos/${call1.id}/attend`, { token: admin.token, body: { note: 'Se llamó a la hija' } })).call;
    expect(attended).toMatchObject({ status: 'atendida', attendedBy: 'admin', note: 'Se llamó a la hija' });
    expect((await call(request, 'POST', '/api/admin/sos/no-existe/attend', { token: admin.token, body: {} })).status).toBe(404);
  });

  test('sin coordenadas válidas la ubicación queda vacía y el motivo por defecto', async ({ request }) => {
    const client = await registerClient(request);
    const s = await login(request, client.username, client.password);
    const c = ok(await call(request, 'POST', '/api/sos', { token: s.token, body: { lat: 'abc' } }), 201).call;
    expect(c).toMatchObject({ reason: 'botón de emergencia', lat: '' });
    expect((await call(request, 'POST', '/api/sos', { body: {} })).status).toBe(401);
  });
});
