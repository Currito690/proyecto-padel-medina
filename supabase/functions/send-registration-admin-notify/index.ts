// supabase/functions/send-registration-admin-notify/index.ts
// Deploy: npx supabase functions deploy send-registration-admin-notify
// Avisa al club por correo cuando llega una nueva inscripción a un torneo.
//
// Quién puede llamar: el trigger de BD (cabecera x-notify-secret leída del
// Vault), el service role o un admin con sesión. El secreto solo se exige
// cuando lo tienen LAS DOS partes (REGISTRATION_NOTIFY_SECRET en la función
// y registration_notify_secret en el Vault). Si falta en cualquiera de las
// dos, la llamada se acepta con un aviso en el log para que el club no se
// quede sin correos a mitad de configurar; ver callerAutorizado.

// Correo: SMTP del Plesk, con Resend de reserva (ver _shared/correo.ts).
import { correoConfigurado, enviarCorreo } from '../_shared/correo.ts';
import { asuntoInscripcionRecibida, htmlInscripcionRecibida, textoInscripcionRecibida } from '../_shared/inscripcion-recibida.ts';

// Destinatario fijo: buzón del club. Si en el futuro se quiere cambiar
// se puede leer de Deno.env.get('CLUB_NOTIFY_EMAIL') sin romper nada.
const ADMIN_EMAIL = Deno.env.get('CLUB_NOTIFY_EMAIL') || 'padelmedina@hotmail.com';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

function escapeHtml(s: unknown): string {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c] || c));
}

// Solo puede llamar el propio backend (service role) o un admin con sesión.
// Sin esto, cualquiera con la anon key podía mandar correos "de Padel Medina"
// a quien quisiera. La sesión se valida contra Auth y profiles.role, igual
// que en admin-update-user.
type AuthResult = { ok: true } | { ok: false; status: number; error: string };
async function callerAutorizado(req: Request): Promise<AuthResult> {
  // Trigger de BD (20260503100000 + 20260824*): manda x-notify-secret leído
  // del Vault. Debe coincidir con el secret REGISTRATION_NOTIFY_SECRET de la
  // función. El secreto solo se exige cuando lo tienen las dos partes:
  //   - Sin REGISTRATION_NOTIFY_SECRET en la función → se acepta (aviso en log).
  //   - Con secret en la función pero sin cabecera (aún no existe
  //     registration_notify_secret en el Vault, o el trigger es antiguo) →
  //     se acepta con aviso en log; rechazar aquí dejaba al club sin correos
  //     en silencio durante la transición.
  //   - Con cabecera pero distinta → sigue a la comprobación de sesión (admin
  //     o service role) y si no, se rechaza.
  const notifySecret = (Deno.env.get('REGISTRATION_NOTIFY_SECRET') || '').trim();
  const headerSecret = (req.headers.get('x-notify-secret') || '').trim();
  if (notifySecret && headerSecret && headerSecret === notifySecret) return { ok: true };
  if (!notifySecret) {
    console.warn('REGISTRATION_NOTIFY_SECRET no configurado: se acepta la llamada sin comprobar el llamante. Configúralo (y el mismo valor en Vault como registration_notify_secret).');
    return { ok: true };
  }
  if (!headerSecret) {
    console.warn('REGISTRATION_NOTIFY_SECRET configurado pero la llamada no trae x-notify-secret: falta el secreto registration_notify_secret en el Vault (select vault.create_secret(...)). Se acepta la llamada durante la transición.');
    return { ok: true };
  }
  console.warn('x-notify-secret no coincide con REGISTRATION_NOTIFY_SECRET: se comprueba la sesión del llamante.');
  const url = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  const token = (req.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '').trim();
  if (!token) return { ok: false, status: 401, error: 'No autenticado' };
  if (serviceKey && token === serviceKey) return { ok: true };
  if (!url || !serviceKey) return { ok: false, status: 500, error: 'Función mal configurada' };

  const meRes = await fetch(`${url}/auth/v1/user`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${token}` },
  });
  if (!meRes.ok) return { ok: false, status: 401, error: 'Sesión inválida' };
  const me = await meRes.json().catch(() => null);
  const callerId = me?.id;
  if (!callerId) return { ok: false, status: 401, error: 'Sesión inválida' };

  const roleRes = await fetch(`${url}/rest/v1/profiles?id=eq.${encodeURIComponent(callerId)}&select=role`, {
    headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` },
  });
  const rows = await roleRes.json().catch(() => []);
  if (!Array.isArray(rows) || rows[0]?.role !== 'admin') {
    return { ok: false, status: 403, error: 'Solo un administrador puede hacer esto' };
  }
  return { ok: true };
}

function row(label: string, value: string): string {
  if (!value) return '';
  return `
    <tr>
      <td style="padding:6px 0;font-size:12px;color:#94A3B8;font-weight:700;text-transform:uppercase;letter-spacing:0.4px;width:120px;vertical-align:top">${label}</td>
      <td style="padding:6px 0;font-size:14px;color:#0F172A;font-weight:600">${value}</td>
    </tr>`;
}

// Jugador suelto (7/12/2026): un torneo de «mixing» (inscripción individual)
// guarda a cada jugador en tournament_individual_registrations, con el mismo
// trigger de aviso que las parejas. Llega sin player2Name.
interface RegistrationPayload {
  tournamentName: string;
  category: string;
  player1Name: string;
  player2Name?: string | null;
  player1Email?: string | null;
  player2Email?: string | null;
  player1Phone?: string | null;
  player2Phone?: string | null;
  player1ShirtSize?: string | null;
  player2ShirtSize?: string | null;
  paymentStatus?: string | null;
  paymentMethod?: string | null;
  amount?: number | null;
  registrationsUrl?: string | null;
}

// ¿Es un jugador suelto? Su fila no tiene NADA del jugador 2 (restricción
// tir_sin_jugador2). Una pareja trae siempre el teléfono del jugador 2
// (obligatorio), así que una pareja con el nombre del jugador 2 en blanco no
// pasa por suelta: se queda en el 400 de siempre.
function esSuelto(p: RegistrationPayload): boolean {
  return !p.player2Name && !p.player2Email && !p.player2Phone;
}

// ¿El jugador suelto se ha apuntado a un AMERICANO (8/12/2026)? Ahí las
// parejas cambian en cada ronda: ni el club «forma las parejas» ni hay que
// usar «Formar parejas», y los dos correos lo dicen de otra forma. La llamada
// no trae el formato del torneo: se busca la fila recién apuntada (igual que
// en avisarPareja) y la config de su torneo. Si no se puede saber, false: los
// textos del mixing, como hasta ahora.
async function sueltoDeAmericano(p: RegistrationPayload): Promise<boolean> {
  const url = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!url || !serviceKey) return false;
  const headers = { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` };
  const desde = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  const res = await fetch(`${url}/rest/v1/tournament_individual_registrations?select=tournament_id`
    + `&player1_name=eq.${encodeURIComponent(p.player1Name)}`
    + `&category=eq.${encodeURIComponent(p.category)}`
    + `&created_at=gte.${encodeURIComponent(desde)}&order=created_at.desc&limit=1`, { headers });
  const filas = await res.json().catch(() => []);
  const torneoId = Array.isArray(filas) ? filas[0]?.tournament_id : null;
  if (!torneoId) return false;
  // Solo las dos claves de la config (no la config entera, que lleva las rondas).
  const rt = await fetch(`${url}/rest/v1/tournaments?id=eq.${encodeURIComponent(torneoId)}`
    + '&select=config->>registrationMode,config->>mixingFormat', { headers });
  const torneos = await rt.json().catch(() => []);
  const t = Array.isArray(torneos) ? torneos[0] : null;
  return t?.registrationMode === 'individual' && t?.mixingFormat === 'americano';
}

function buildHtml(p: RegistrationPayload, americano = false): string {
  const individual = esSuelto(p);
  const couple = individual ? `${p.player1Name} (se apunta solo)` : `${p.player1Name} y ${p.player2Name}`;
  const contact1 = [p.player1Phone, p.player1Email].filter(Boolean).join(' · ');
  const contact2 = [p.player2Phone, p.player2Email].filter(Boolean).join(' · ');
  const sizes = (p.player1ShirtSize || p.player2ShirtSize)
    ? `J1: ${p.player1ShirtSize || '—'} · J2: ${p.player2ShirtSize || '—'}`
    : '';
  const payLabel = (() => {
    if (!p.paymentStatus || p.paymentStatus === 'not_required') return '';
    const method = p.paymentMethod === 'card' ? 'Tarjeta'
      : p.paymentMethod === 'club' ? 'En el club'
      : '';
    const amount = p.amount != null ? ` · ${Number(p.amount).toFixed(2)}€` : '';
    const status = p.paymentStatus === 'paid' ? '✓ Pagado'
      : p.paymentStatus === 'pending' ? '⏳ Pendiente'
      : p.paymentStatus;
    return `${status}${method ? ' · ' + method : ''}${amount}`;
  })();

  return `<!DOCTYPE html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Nueva inscripción</title></head>
<body style="margin:0;padding:0;background:#F1F5F9;font-family:Arial,Helvetica,sans-serif">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#F1F5F9;padding:32px 16px">
  <tr><td align="center">
  <table width="100%" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 2px 12px rgba(0,0,0,0.08)">
    <tr><td style="background:linear-gradient(135deg,#0F172A 0%,#1E293B 100%);padding:28px;text-align:center">
      <div style="font-size:36px;line-height:1;margin-bottom:8px">📋</div>
      <h1 style="color:#ffffff;margin:0;font-size:22px;font-weight:800;letter-spacing:-0.3px">Nueva inscripción</h1>
      <p style="color:rgba(255,255,255,0.75);margin:6px 0 0;font-size:13px">${escapeHtml(p.tournamentName)}</p>
    </td></tr>
    <tr><td style="padding:26px 28px">
      <h2 style="color:#0F172A;font-size:18px;margin:0 0 6px;font-weight:800">${escapeHtml(couple)}</h2>
      <p style="color:#64748B;margin:0 0 18px;font-size:13px">Categoría: <strong style="color:#0F172A">${escapeHtml(p.category)}</strong></p>
      <table width="100%" cellpadding="0" cellspacing="0" style="background:#F8FAFC;border-radius:10px;padding:8px 14px;margin-bottom:14px">
        ${row(individual ? 'Jugador' : 'Jugador 1', escapeHtml(p.player1Name))}
        ${row(individual ? 'Contacto' : 'Contacto J1', escapeHtml(contact1))}
        ${individual ? '' : row('Jugador 2', escapeHtml(p.player2Name))}
        ${individual ? '' : row('Contacto J2', escapeHtml(contact2))}
        ${individual
          ? (p.player1ShirtSize ? row('Talla', escapeHtml(p.player1ShirtSize)) : '')
          : (sizes ? row('Tallas', escapeHtml(sizes)) : '')}
        ${payLabel ? row('Pago', escapeHtml(payLabel)) : ''}
      </table>
      ${p.registrationsUrl ? `
      <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px"><tr><td align="center">
        <a href="${escapeHtml(p.registrationsUrl)}" style="display:inline-block;background:#16A34A;color:#ffffff;font-weight:700;font-size:14px;text-decoration:none;padding:11px 26px;border-radius:8px">
          Ver y validar inscripciones
        </a>
      </td></tr></table>` : ''}
      <p style="color:#94A3B8;margin:18px 0 0;font-size:12px;line-height:1.5">
        ${americano
          ? 'Se ha apuntado al americano: ya sale en «🎾 Americano» del panel de admin y entrará en las rondas cuando las repartas.'
          : individual
          ? 'Se ha apuntado solo (mixing): fórmale pareja en «Formar parejas» del panel de admin para que entre en el cuadro.'
          : 'Recuerda confirmar la pareja en el panel de admin para que entre en el cuadro.'}
      </p>
    </td></tr>
    <tr><td style="background:#F8FAFC;padding:14px 28px;text-align:center;border-top:1px solid #E2E8F0">
      <p style="margin:0;font-size:11px;color:#94A3B8">Aviso automático · Padel Medina</p>
    </td></tr>
  </table>
  </td></tr>
</table>
</body>
</html>`;
}

async function avisarPareja(p: RegistrationPayload, americano = false): Promise<void> {
  const url = Deno.env.get('SUPABASE_URL') || '';
  const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') || '';
  if (!url || !serviceKey) { console.warn('Sin SUPABASE_URL/clave: no se avisa a la pareja'); return; }
  const individual = esSuelto(p);
  const desde = new Date(Date.now() - 30 * 60 * 1000).toISOString();
  // El jugador suelto está en su propia tabla (y sin jugador 2).
  const q = individual
    ? `${url}/rest/v1/tournament_individual_registrations?select=player1_email`
      + `&player1_name=eq.${encodeURIComponent(p.player1Name)}`
      + `&category=eq.${encodeURIComponent(p.category)}`
      + `&created_at=gte.${encodeURIComponent(desde)}&order=created_at.desc&limit=1`
    : `${url}/rest/v1/tournament_registrations?select=player1_email,player2_email`
      + `&player1_name=eq.${encodeURIComponent(p.player1Name)}`
      + `&player2_name=eq.${encodeURIComponent(p.player2Name || '')}`
      + `&category=eq.${encodeURIComponent(p.category)}`
      + `&created_at=gte.${encodeURIComponent(desde)}&order=created_at.desc&limit=1`;
  const res = await fetch(q, { headers: { apikey: serviceKey, Authorization: `Bearer ${serviceKey}` } });
  const filas = await res.json().catch(() => []);
  const fila = Array.isArray(filas) ? filas[0] : null;
  if (!fila) { console.warn('Inscripción no encontrada en la tabla: no se avisa a la pareja'); return; }
  const re = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const para = Array.from(new Set(
    [fila.player1_email, fila.player2_email]
      .map((e: unknown) => (typeof e === 'string' ? e.trim().toLowerCase() : ''))
      .filter((e: string) => re.test(e)),
  ));
  if (para.length === 0) return;
  const pareja = individual ? p.player1Name : `${p.player1Name} y ${p.player2Name}`;
  const r = await enviarCorreo({
    to: para,
    subject: asuntoInscripcionRecibida(p.tournamentName, p.category, individual),
    html: htmlInscripcionRecibida(escapeHtml(pareja), escapeHtml(p.tournamentName), escapeHtml(p.category), individual, americano),
    text: textoInscripcionRecibida(pareja, p.tournamentName, p.category, individual, americano),
  });
  if (r.ok) console.log(`Tournament email (received) sent to ${para.join(',')} via ${r.via}`);
  else console.error('Correo de inscripción recibida a la pareja fallido:', r.error);
}

Deno.serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  try {
    const auth = await callerAutorizado(req);
    if (!auth.ok) {
      return new Response(JSON.stringify({ error: auth.error }), {
        status: auth.status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    const payload = await req.json() as RegistrationPayload;
    // Sin nada del jugador 2 = jugador suelto de un torneo de «mixing» (ver esSuelto).
    const individual = esSuelto(payload);
    // El trigger calcula el importe por pareja (cuota × 2): el suelto paga una.
    if (individual && payload.amount != null && Number.isFinite(Number(payload.amount))) {
      payload.amount = Number(payload.amount) / 2;
    }

    if (!payload.tournamentName || !payload.category || !payload.player1Name || (!individual && !payload.player2Name)) {
      return new Response(JSON.stringify({ error: 'Missing required fields' }), {
        status: 400,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    if (!correoConfigurado()) {
      return new Response(JSON.stringify({ error: 'Email not configured' }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }
    // Suelto de un americano: otros textos en los dos correos. Si la consulta
    // falla, los del mixing (el aviso al club sale igual).
    let americano = false;
    if (individual) {
      try {
        americano = await sueltoDeAmericano(payload);
      } catch (e) {
        console.warn('No se ha podido saber si el torneo es un americano:', e);
      }
    }

    // Asunto sin emojis (algunos filtros — Hotmail incluido — penalizan
    // emojis en el subject de remitentes con poca reputación).
    const subject = individual
      ? `Nueva inscripcion individual - ${payload.tournamentName} (${payload.category})`
      : `Nueva inscripcion - ${payload.tournamentName} (${payload.category})`;
    const html = buildHtml(payload, americano);
    // Versión texto plano. Resend la usa para multipart/alternative, lo que
    // mejora bastante la deliverability en clientes corporativos / Hotmail.
    const payText = payload.paymentStatus === 'paid' ? 'Pagado'
      : payload.paymentStatus === 'pending' ? 'Pendiente'
      : payload.paymentStatus;
    const methodText = payload.paymentMethod === 'card' ? ' - Tarjeta'
      : payload.paymentMethod === 'club' ? ' - En el club'
      : '';
    const textLines = [
      `Nueva inscripcion en ${payload.tournamentName}`,
      `Categoria: ${payload.category}`,
      '',
      individual
        ? `Jugador (se apunta solo): ${payload.player1Name}`
        : `Pareja: ${payload.player1Name} y ${payload.player2Name}`,
      payload.player1Phone ? `${individual ? 'Tel' : 'Tel J1'}: ${payload.player1Phone}` : '',
      payload.player1Email ? `${individual ? 'Email' : 'Email J1'}: ${payload.player1Email}` : '',
      payload.player2Phone ? `Tel J2: ${payload.player2Phone}` : '',
      payload.player2Email ? `Email J2: ${payload.player2Email}` : '',
      individual
        ? (payload.player1ShirtSize ? `Talla: ${payload.player1ShirtSize}` : '')
        : ((payload.player1ShirtSize || payload.player2ShirtSize)
          ? `Tallas: J1 ${payload.player1ShirtSize || '-'} / J2 ${payload.player2ShirtSize || '-'}`
          : ''),
      payload.paymentStatus && payload.paymentStatus !== 'not_required'
        ? `Pago: ${payText}${methodText}${payload.amount != null ? ` (${Number(payload.amount).toFixed(2)} EUR)` : ''}`
        : '',
      '',
      americano
        ? 'Se ha apuntado al americano: ya sale en "Americano" del panel de admin y entrara en las rondas cuando las repartas.'
        : individual
        ? 'Se ha apuntado solo (mixing): formale pareja en "Formar parejas" del panel de admin para que entre en el cuadro.'
        : 'Recuerda confirmar la pareja en el panel de admin para que entre en el cuadro.',
      payload.registrationsUrl ? payload.registrationsUrl : '',
    ].filter(Boolean).join('\n');

    const result = await enviarCorreo({
      to: [ADMIN_EMAIL],
      subject,
      html,
      text: textLines,
      // Headers transaccionales: ayudan a que Hotmail/Outlook entiendan
      // que es notificación legítima y no marketing.
      headers: {
        'X-Entity-Ref-ID': `padelmedina-reg-${Date.now()}`,
        'X-Auto-Response-Suppress': 'OOF, AutoReply',
      },
    });
    // «¡Genial! Hemos recibido vuestra inscripción» a la pareja. Los correos
    // se sacan de la propia tabla (inscripción de los últimos 30 minutos con
    // ese nombre y categoría), nunca del cuerpo de la llamada: la función
    // acepta llamadas sin secreto y así nadie puede usarla para escribir a
    // direcciones que no se han inscrito. Si falla, el aviso al club sigue.
    try {
      await avisarPareja(payload, americano);
    } catch (e) {
      console.error('Correo de inscripción recibida a la pareja fallido:', e);
    }

    if (!result.ok) {
      console.error('Registration notify email error:', result.error);
      return new Response(JSON.stringify({ error: result.error }), {
        status: 500,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
      });
    }

    return new Response(JSON.stringify({ success: true, id: result.id, sentTo: ADMIN_EMAIL }), {
      status: 200,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  } catch (err) {
    console.error('send-registration-admin-notify error:', err);
    return new Response(JSON.stringify({ error: String(err) }), {
      status: 500,
      headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
  }
});
