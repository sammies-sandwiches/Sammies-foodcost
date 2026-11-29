// Copies a saved invoice scan from Supabase Storage into the Google Drive folder.
// Needs two Vercel environment variables: DRIVE_WEBHOOK_URL and DRIVE_SECRET (see drive-script.gs).
// If they are not set, this quietly does nothing, so the rest of the app is not affected.
module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  if (req.method === 'OPTIONS') { res.status(200).end(); return; }

  try {
    const hook = process.env.DRIVE_WEBHOOK_URL;
    const secret = process.env.DRIVE_SECRET;
    if (!hook || !secret) { res.status(200).json({ configured: false }); return; }

    // Only signed-in admin accounts may send files to Drive
    const sbUrl = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
    const sbKey = process.env.SUPABASE_ANON_KEY;
    if (!sbUrl || !sbKey) { res.status(500).json({ error: 'Supabase settings missing on the server.' }); return; }
    const token = ((req.headers && req.headers.authorization) || '').replace(/^Bearer\s+/i, '');
    let isAdminUser = false;
    if (token) {
      const who = await fetch(sbUrl + '/auth/v1/user', { headers: { apikey: sbKey, Authorization: 'Bearer ' + token } });
      if (who.status === 200) {
        const user = await who.json();
        const roleRes = await fetch(sbUrl + '/rest/v1/user_roles?select=role&user_id=eq.' + encodeURIComponent(user.id), {
          headers: { apikey: sbKey, Authorization: 'Bearer ' + token }
        });
        const rows = roleRes.ok ? await roleRes.json() : [];
        isAdminUser = Array.isArray(rows) && rows.length > 0 && rows[0].role === 'admin';
      }
    }
    if (!isAdminUser) { res.status(403).json({ error: 'Only signed-in admin accounts can send invoices to Drive.' }); return; }

    const body = req.body || {};
    const path = String(body.path || '');
    // Only accept the file names the app itself creates
    if (!/^invoice-\d+\.(pdf|jpg|jpeg|png|webp)$/i.test(path)) { res.status(400).json({ error: 'Unexpected file name.' }); return; }
    const name = String(body.name || path).replace(/[^A-Za-z0-9._ \-]+/g, '_').slice(0, 120) || path;

    // Which year and month folder: the invoice date in the file name if there is one, otherwise today
    const ym = name.match(/\b(20\d\d)-(\d\d)-\d\d\b/);
    const now = new Date();
    const year = ym ? parseInt(ym[1], 10) : now.getFullYear();
    const month = ym ? parseInt(ym[2], 10) : now.getMonth() + 1;

    const fileRes = await fetch(sbUrl + '/storage/v1/object/public/invoices/' + encodeURIComponent(path));
    if (!fileRes.ok) { res.status(502).json({ error: 'Could not read the scan from storage.' }); return; }
    const buf = Buffer.from(await fileRes.arrayBuffer());
    const mimeType = fileRes.headers.get('content-type') || 'application/octet-stream';

    const out = await fetch(hook, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ secret: secret, name: name, year: year, month: month, mimeType: mimeType, data: buf.toString('base64') }),
      redirect: 'follow'
    });
    const text = await out.text();
    let result = null;
    try { result = JSON.parse(text); } catch (e) {}
    if (!out.ok || !result || !result.ok) { res.status(502).json({ error: (result && result.error) || 'Google Drive did not accept the file.' }); return; }
    res.status(200).json({ ok: true, name: result.name, url: result.url });
  } catch (e) {
    res.status(500).json({ error: (e && e.message) || 'Drive upload failed.' });
  }
};
