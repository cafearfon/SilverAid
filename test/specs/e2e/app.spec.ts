// La aplicación (app.html) con la sesión de un cliente: las seis secciones y la sincronización con el servidor.
// La hora del navegador se fija (jueves 26/11/2026) para que las dosis y el saludo sean predecibles.
import { Page } from '@playwright/test';
import { test, expect, fixTime, toast } from '../../support/fixtures';
import { adminLogin, call, login, registerClient } from '../../support/api';

async function openApp(page: Page, signIn: any, request: any, hhmm = '10:00', hash = '') {
  const client = await registerClient(request);
  await fixTime(page, hhmm);
  await signIn(client.username, client.password);
  await page.goto('/app.html' + hash);
  await expect(page.locator('#user-chip')).toContainText(client.name);
  return client;
}
const view = (page: Page, name: RegExp) => page.locator('#tabs button').filter({ hasText: name }).click();

test.describe('Inicio y navegación', () => {
  test('saluda según la hora y muestra la próxima dosis, cita y avisos', async ({ page, signIn, request }) => {
    const client = await openApp(page, signIn, request, '10:00');
    await expect(page.locator('#greeting')).toHaveText(`Buenos días, ${client.name} 👋`);
    await expect(page.locator('#today-date')).toHaveText('Jueves, 26 de noviembre');
    await expect(page.locator('#home-next-dose')).toContainText('13:00 · Vitamina D');
    await expect(page.locator('#home-next-dose')).toContainText('Hoy: 2 de 6 tomas confirmadas.');
    await expect(page.locator('#home-next-appt')).toContainText('Revisión de tensión');
    await expect(page.locator('#home-alerts')).toContainText('SilverAid activado');
  });

  test('las pestañas cambian de sección y la dirección (#)', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request);
    for (const [tab, id, hash] of [[/Medicamentos/, 'view-meds', 'meds'], [/Familia/, 'view-family', 'family'],
      [/Emergencia/, 'view-sos', 'sos'], [/Asistente/, 'view-assistant', 'assistant'], [/Cuidadores/, 'view-caregivers', 'caregivers'],
      [/Inicio/, 'view-home', 'home']] as const) {
      await view(page, tab);
      await expect(page.locator('#' + id)).toBeVisible();
      await expect(page).toHaveURL(new RegExp('#' + hash + '$'));
    }
    await page.goto('/app.html#family');
    await expect(page.locator('#view-family')).toBeVisible();
  });

  test('texto grande y alto contraste se guardan', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request);
    await page.locator('#btn-big').click();
    await page.locator('#btn-contrast').click();
    await expect(page.locator('body')).toHaveClass(/big/);
    await expect(page.locator('body')).toHaveClass(/contrast/);
    await expect(page.locator('#btn-big')).toHaveAttribute('aria-pressed', 'true');
    await page.reload();
    await expect(page.locator('body')).toHaveClass(/big/);
    await page.locator('#btn-big').click();
    await expect(page.locator('body')).not.toHaveClass(/big/);
  });

  test('«Reiniciar demo» restaura los datos de ejemplo', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#family');
    await page.locator('#btn-clear-alerts').click();
    await expect(page.locator('#family-alerts')).toContainText('No hay avisos.');
    page.once('dialog', (d) => d.accept());
    await page.locator('#btn-reset').click();
    await expect(toast(page, 'Demo reiniciado.')).toBeVisible();
    await expect(page.locator('#family-alerts')).toContainText('SilverAid activado');
  });
});

test.describe('💊 Medicamentos', () => {
  test('lista las dosis del día con su estado', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '13:10', '#meds');
    const doses = page.locator('#dose-list .dose');
    await expect(doses).toHaveCount(6);
    await expect(doses.nth(0)).toContainText('08:00');
    await expect(doses.nth(0).locator('.badge')).toHaveText('Tomada');
    await expect(page.locator('#dose-list .dose', { hasText: '13:00' }).locator('.badge')).toHaveText('Ahora');
    await expect(page.locator('#dose-list .dose', { hasText: '14:00' }).locator('.badge')).toHaveText('Pendiente');
    await expect(toast(page, '⏰ Es hora de tomar Vitamina D')).toBeVisible();
  });

  test('«Ya la tomé» y «Deshacer»', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '13:10');
    await page.locator('#home-next-dose').getByRole('button', { name: '✔ Ya la tomé' }).click();
    await expect(toast(page, '¡Muy bien! Toma registrada.')).toBeVisible();
    await expect(page.locator('#home-next-dose')).toContainText('Hoy: 3 de 6');
    await view(page, /Medicamentos/);
    const dose = page.locator('#dose-list .dose', { hasText: 'Vitamina D' });
    await expect(dose.locator('.badge')).toHaveText('Tomada');
    await dose.getByRole('button', { name: 'Deshacer' }).click();
    await expect(dose.locator('.badge')).toHaveText('Ahora');
  });

  test('una dosis sin confirmar 30 min avisa a la familia', async ({ page, signIn, request }) => {
    // A las 13:10 la dosis de las 13:00 está «Ahora»; se guarda el estado y se vuelve a abrir a las 13:45.
    const client = await openApp(page, signIn, request, '13:10', '#family');
    await page.locator('#btn-big').click();
    await page.locator('#btn-big').click();
    await page.clock.setFixedTime(new Date('2026-11-26T13:45:00-05:00'));
    await page.reload();
    await expect(page.locator('#family-alerts')).toContainText(`${client.name} no ha confirmado la toma de Vitamina D (13:00).`);
    await view(page, /Medicamentos/);
    await expect(page.locator('#dose-list .dose', { hasText: 'Vitamina D' }).locator('.badge')).toHaveText('No confirmada');
  });

  test('«Simular dosis olvidada» avisa de la siguiente pendiente', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#meds');
    await page.locator('#btn-sim-missed').click();
    await expect(toast(page, 'no ha confirmado la toma de Vitamina D (13:00)')).toBeVisible();
  });

  test('añade un medicamento con varios horarios y lo elimina', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '06:00', '#meds');
    const form = page.locator('#form-med');
    await form.getByLabel('Nombre').fill('Omeprazol');
    await form.getByLabel('Dosis').fill('20 mg');
    await expect(form.locator('.time-row')).toHaveCount(1);
    await expect(form.locator('[data-del-time]')).toBeHidden(); // con un solo horario no se puede quitar
    await form.getByLabel('Hora del horario 1').selectOption('07');
    await form.getByLabel('Minutos del horario 1').selectOption('30');
    await form.getByRole('button', { name: '＋ Añadir otro horario' }).click();
    await expect(form.getByLabel('Hora del horario 2')).toHaveValue('11'); // 4 h después
    await expect(form.getByLabel('Minutos del horario 2')).toHaveValue('30');
    await form.getByRole('button', { name: '＋ Añadir otro horario' }).click();
    await form.getByRole('button', { name: 'Quitar el horario 2' }).click();
    await expect(form.locator('.time-row')).toHaveCount(2);
    await expect(form.getByLabel('Hora del horario 2')).toHaveValue('15');
    await form.getByRole('button', { name: 'Añadir', exact: true }).click();
    await expect(toast(page, 'Medicamento añadido.')).toBeVisible();
    await expect(page.locator('#med-list')).toContainText('Omeprazol20 mg · 07:30, 15:30');
    await expect(form.locator('.time-row')).toHaveCount(1); // el formulario vuelve a un horario
    await expect(page.locator('#dose-list .dose', { hasText: 'Omeprazol' })).toHaveCount(2);
    await page.getByRole('button', { name: 'Eliminar Omeprazol' }).click();
    await expect(page.locator('#med-list')).not.toContainText('Omeprazol');
  });

  test('los cambios se sincronizan con el servidor', async ({ page, signIn, request }) => {
    const client = await openApp(page, signIn, request, '06:00', '#meds');
    await page.locator('#form-med').getByLabel('Nombre').fill('Sincronizado');
    await page.locator('#form-med').getByRole('button', { name: 'Añadir', exact: true }).click();
    const s = await login(request, client.username, client.password);
    await expect.poll(async () => {
      const { body } = await call(request, 'GET', '/api/me/state', { token: s.token });
      return (body.state?.meds || []).map((m: any) => m.name);
    }, { timeout: 15_000 }).toContain('Sincronizado');
  });

  test('los datos guardados en el servidor llegan a otro dispositivo', async ({ page, signIn, request, browser }) => {
    const client = await openApp(page, signIn, request, '06:00', '#meds');
    await page.locator('#form-med').getByLabel('Nombre').fill('Desde el móvil');
    await page.locator('#form-med').getByRole('button', { name: 'Añadir', exact: true }).click();
    const s = await login(request, client.username, client.password);
    await expect.poll(async () => (await call(request, 'GET', '/api/me/state', { token: s.token })).body.state !== null,
      { timeout: 15_000 }).toBe(true);
    // Otro navegador, sin datos locales.
    const other = await browser.newContext({ locale: 'es-ES', timezoneId: 'America/Bogota', serviceWorkers: 'allow' });
    const page2 = await other.newPage();
    await page2.goto('/offline.html');
    await page2.evaluate((x) => localStorage.setItem('silveraid-session', JSON.stringify(x)), s);
    await page2.goto('/app.html#meds');
    await expect(page2.locator('#med-list')).toContainText('Desde el móvil');
    await other.close();
  });
});

test.describe('👨‍👩‍👧 Panel de la familia', () => {
  test('citas: añade y elimina', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#family');
    const form = page.locator('#form-appt');
    await form.getByLabel('Motivo').fill('Análisis de sangre');
    await form.getByLabel('Fecha').fill('2026-11-27');
    await form.getByLabel('Hora').fill('08:15');
    await form.getByLabel('Lugar').fill('Laboratorio');
    await form.getByLabel('Acompaña').selectOption('Javier');
    await form.getByRole('button', { name: 'Añadir cita' }).click();
    await expect(toast(page, 'Cita añadida y compartida con la familia.')).toBeVisible();
    const item = page.locator('#appt-list li', { hasText: 'Análisis de sangre' });
    await expect(item).toContainText('viernes, 27 de noviembre · 08:15 · Laboratorio · Acompaña: Javier');
    // Es la más próxima: aparece en el inicio.
    await view(page, /Inicio/);
    await expect(page.locator('#home-next-appt')).toContainText('Análisis de sangre');
    await view(page, /Familia/);
    await item.getByRole('button', { name: 'Eliminar cita' }).click();
    await expect(page.locator('#appt-list')).not.toContainText('Análisis de sangre');
  });

  test('tareas: añade, completa y elimina', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#family');
    await page.locator('#form-task').getByLabel('Tarea').fill('Comprar pañuelos');
    await page.locator('#form-task').getByLabel('Responsable').selectOption('Laura');
    await page.locator('#form-task').getByRole('button', { name: 'Añadir tarea' }).click();
    const task = page.locator('#task-list li', { hasText: 'Comprar pañuelos' });
    await expect(task).toContainText('Laura');
    await task.getByRole('checkbox').check();
    await expect(toast(page, 'Tarea completada: Comprar pañuelos')).toBeVisible();
    await expect(task).toHaveClass(/done/);
    await task.getByRole('button', { name: 'Eliminar tarea' }).click();
    await expect(page.locator('#task-list')).not.toContainText('Comprar pañuelos');
  });

  test('turnos de visita: cada clic pasa al siguiente contacto', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#family');
    const cell = page.locator('[data-visit="1-manana"]');
    await expect(cell).toHaveText('—');
    await cell.click();
    await expect(cell).toHaveText('Laura');
    await cell.click();
    await expect(cell).toHaveText('Javier');
    await cell.click();
    await expect(cell).toHaveText('Dra. Ruiz');
    await cell.click();
    await expect(cell).toHaveText('—');
    await expect(page.locator('#visit-grid td.today')).toHaveCount(2); // jueves
  });

  test('contactos: añade uno que aparece en los desplegables y en Emergencia', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#family');
    const form = page.locator('#form-contact');
    await form.getByLabel('Nombre').fill('Sofía');
    await form.getByLabel('Relación').fill('Sobrina');
    await form.getByLabel('Teléfono').fill('+57 300 555 1234');
    await form.getByRole('button', { name: 'Añadir contacto' }).click();
    await expect(page.locator('#contact-list')).toContainText('SofíaSobrina · +57 300 555 1234');
    await expect(page.locator('#form-task select[name="who"] option', { hasText: 'Sofía' })).toHaveCount(1);
    await view(page, /Emergencia/);
    await expect(page.locator('#sos-contacts')).toContainText('Sofía');
    await view(page, /Familia/);
    await page.locator('#contact-list li', { hasText: 'Sofía' }).getByRole('button', { name: 'Eliminar contacto' }).click();
    await expect(page.locator('#contact-list')).not.toContainText('Sofía');
  });

  test('avisos: «Limpiar» los borra', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#family');
    await page.locator('#btn-clear-alerts').click();
    await expect(page.locator('#family-alerts')).toHaveText('No hay avisos.');
  });
});

test.describe('🆘 Emergencia', () => {
  test.use({ permissions: ['geolocation'], geolocation: { latitude: 5.53528, longitude: -73.36778 } });

  test('cancelar el aviso durante la cuenta atrás', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#sos');
    await page.getByRole('button', { name: 'Pedir ayuda de emergencia' }).click();
    await expect(page.locator('#overlay')).toBeVisible();
    await expect(page.locator('#ov-title')).toHaveText('🆘 Enviando aviso de emergencia');
    await expect(page.locator('#ov-count')).toHaveText('5');
    await page.locator('#ov-actions').getByRole('button', { name: 'Cancelar' }).click();
    await expect(page.locator('#overlay')).toBeHidden();
    await expect(toast(page, 'Aviso cancelado.')).toBeVisible();
  });

  test('Escape también cancela', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#sos');
    await page.getByRole('button', { name: 'Pedir ayuda de emergencia' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('#overlay')).toBeHidden();
  });

  test('«Enviar ya» avisa a la central con la ubicación y a la familia', async ({ page, signIn, request }) => {
    const client = await openApp(page, signIn, request, '10:00', '#sos');
    await page.getByRole('button', { name: 'Pedir ayuda de emergencia' }).click();
    await page.locator('#ov-actions').getByRole('button', { name: 'Enviar ya' }).click();
    await expect(page.locator('#ov-title')).toHaveText('✅ Aviso enviado');
    await expect(page.locator('#ov-text')).toContainText('Se ha avisado a la central de SilverAid y a: Laura, Javier, Dra. Ruiz');
    await page.locator('#ov-actions').getByRole('button', { name: 'Cerrar' }).click();
    await view(page, /Familia/);
    const alert = page.locator('#family-alerts li.sos').first();
    await expect(alert).toContainText(`🆘 ${client.name} necesita ayuda (botón de emergencia). Ubicación adjunta.`);
    await expect(alert.getByRole('link', { name: 'Ver ubicación' })).toHaveAttribute('href', 'https://www.google.com/maps?q=5.53528,-73.36778');

    const admin = await adminLogin(request);
    const { calls } = (await call(request, 'GET', '/api/admin/sos', { token: admin.token })).body;
    expect(calls.find((c: any) => c.username === client.username)).toMatchObject({ reason: 'botón de emergencia', lat: '5.53528', status: 'pendiente' });
  });

  test('la cuenta atrás envía el aviso sola al llegar a 0', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#sos');
    await page.getByRole('button', { name: 'Pedir ayuda de emergencia' }).click();
    await expect(page.locator('#ov-title')).toHaveText('✅ Aviso enviado', { timeout: 12_000 });
  });

  test('caída simulada: «Estoy bien» la cancela y «Necesito ayuda» avisa', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#sos');
    await page.locator('#btn-sim-fall').click();
    await expect(page.locator('#ov-title')).toHaveText('¿Se encuentra bien?');
    await expect(page.locator('#ov-count')).toHaveText('15');
    await page.getByRole('button', { name: 'Estoy bien' }).click();
    await expect(toast(page, 'Nos alegra que esté bien.')).toBeVisible();
    // Hay 20 s de espera entre caídas detectadas.
    await page.clock.setFixedTime(new Date('2026-11-26T10:01:00-05:00'));
    await page.locator('#btn-sim-fall').click();
    await page.getByRole('button', { name: 'Necesito ayuda' }).click();
    await expect(page.locator('#ov-title')).toHaveText('✅ Aviso enviado');
    await page.getByRole('button', { name: 'Cerrar' }).click();
    await view(page, /Familia/);
    await expect(page.locator('#family-alerts')).toContainText('necesita ayuda (posible caída detectada)');
  });

  test('detección con el sensor: se activa con permiso y se desactiva', async ({ page, context, signIn, request }) => {
    await context.grantPermissions(['accelerometer', 'gyroscope']);
    await openApp(page, signIn, request, '10:00', '#sos');
    await page.locator('#fall-toggle').check();
    await expect(page.locator('#fall-status')).toContainText('Activada');
    await page.locator('#fall-toggle').uncheck();
    await expect(page.locator('#fall-status')).toHaveText('Desactivada.');
  });
});

test.describe('💬 Asistente', () => {
  test('saluda y responde a las sugerencias', async ({ page, signIn, request }) => {
    const client = await openApp(page, signIn, request, '10:00', '#assistant');
    await page.locator('#tts-toggle').uncheck();
    const bot = page.locator('#chat .msg.bot');
    await expect(bot.first()).toContainText(`¡Hola, ${client.name}! Soy su asistente.`);
    await page.getByRole('button', { name: '¿Qué hora es?' }).click();
    await expect(bot.last()).toHaveText('Son las 10:00.');
    await page.getByRole('button', { name: 'Mis medicamentos' }).click();
    await expect(bot.last()).toContainText('Vitamina D');
    await page.getByRole('button', { name: 'Próxima cita' }).click();
    await expect(bot.last()).toContainText('Revisión de tensión');
    await page.getByRole('button', { name: 'Leer un texto' }).click();
    await expect(bot.last()).toContainText('📖 Leyendo en voz alta:');
    await expect(page.locator('#chat .msg.user').last()).toHaveText('Lee: Recuerde beber agua durante el día.');
  });

  test('preguntas escritas y el botón para pedir ayuda', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#assistant');
    await page.locator('#tts-toggle').uncheck();
    const ask = async (text: string) => {
      await page.locator('#chat-input').fill(text);
      await page.locator('#form-chat').getByRole('button', { name: 'Enviar' }).click();
      await expect(page.locator('#chat-input')).toHaveValue('');
    };
    const bot = page.locator('#chat .msg.bot');
    await ask('¿Qué día es hoy?');
    await expect(bot.last()).toHaveText('Hoy es jueves, 26 de noviembre de 2026.');
    await ask('gracias');
    await expect(bot.last()).toContainText('¡De nada!');
    await ask('me he caído, ayuda');
    await expect(bot.last()).toContainText('llame al 112');
    await bot.last().getByRole('button', { name: '🆘 Avisar a mi familia' }).click();
    await expect(page.locator('#ov-title')).toHaveText('🆘 Enviando aviso de emergencia');
    await page.locator('#ov-actions').getByRole('button', { name: 'Cancelar' }).click();
  });

  test('la conversación se conserva al recargar', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#assistant');
    await page.locator('#tts-toggle').uncheck();
    await page.getByRole('button', { name: 'Un chiste' }).click();
    await expect(page.locator('#chat .msg')).toHaveCount(3);
    await page.reload();
    await expect(page.locator('#chat .msg')).toHaveCount(3);
  });
});

test.describe('🧑‍⚕️ Cuidadores', () => {
  test('muestra la red de cuidadores con su horario', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#caregivers');
    const pedro = page.locator('#caregiver-list .cg', { hasText: 'Pedro Sánchez' });
    await expect(pedro).toContainText('Cuidador · Centro · 12 años de experiencia');
    await expect(pedro.locator('.tag')).toHaveText(['Compañía', 'Trámites']);
    await expect(page.locator('#caregiver-list .cg')).toHaveCount(5);
  });

  test('asigna al cuidador con más experiencia disponible y luego se marca como hecho y se valora', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#caregivers');
    await expect(page.locator('#caregiver-list .cg')).toHaveCount(5); // fichas cargadas del servidor
    const form = page.locator('#form-request');
    await expect(form.getByLabel('Fecha')).toHaveValue('2026-11-27'); // mañana por defecto
    await form.getByLabel('¿Qué necesita?').selectOption('compania');
    await form.getByLabel('Fecha').fill('2026-11-30'); // lunes
    await form.getByLabel('Hora').fill('09:00');
    await form.getByLabel('Notas').fill('Paseo por el parque');
    await form.getByRole('button', { name: 'Buscar cuidador' }).click();
    const req = page.locator('#request-list li').first();
    await expect(req).toContainText('Buscando…');
    await expect(toast(page, '🧑‍⚕️ Pedro Sánchez ha aceptado atenderle')).toBeVisible();
    await expect(req.locator('.status')).toHaveText('Confirmada');
    await expect(req).toContainText('Con Pedro Sánchez · Paseo por el parque');

    // Mismo día y hora: Pedro está ocupado, se asigna a la siguiente con más experiencia.
    await form.getByLabel('Fecha').fill('2026-11-30');
    await form.getByLabel('Hora').fill('09:00');
    await form.getByRole('button', { name: 'Buscar cuidador' }).click();
    await expect(toast(page, 'Lucía Martín ha aceptado')).toBeVisible();

    await view(page, /Inicio/);
    await expect(page.locator('#home-requests')).toContainText('2 visitas');
    await view(page, /Cuidadores/);
    const pedroReq = page.locator('#request-list li', { hasText: 'Pedro Sánchez' });
    await pedroReq.getByRole('button', { name: 'Hecho' }).click();
    await expect(pedroReq.locator('.status')).toHaveText('Completada');
    await pedroReq.getByRole('button', { name: '⭐ Valorar' }).click();
    await expect(toast(page, 'Ha valorado a Pedro Sánchez con 5 estrellas')).toBeVisible();
    const luciaReq = page.locator('#request-list li', { hasText: 'Lucía Martín' });
    await luciaReq.getByRole('button', { name: 'Cancelar' }).click();
    await expect(luciaReq.locator('.status')).toHaveText('Cancelada');
  });

  test('avisa si no hay nadie disponible a esa hora', async ({ page, signIn, request }) => {
    await openApp(page, signIn, request, '10:00', '#caregivers');
    await expect(page.locator('#caregiver-list .cg')).toHaveCount(5);
    const form = page.locator('#form-request');
    await form.getByLabel('¿Qué necesita?').selectOption('tramites');
    await form.getByLabel('Fecha').fill('2026-11-30');
    await form.getByLabel('Hora').fill('21:00');
    await form.getByRole('button', { name: 'Buscar cuidador' }).click();
    await expect(toast(page, 'No hay cuidadores de trámites disponibles')).toBeVisible();
    await expect(page.locator('#request-list')).toContainText('Todavía no ha pedido un cuidador.');
  });
});
