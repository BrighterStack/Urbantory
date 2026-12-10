// The rehearsal may be started through `railway run` so the invoice reader has its key. Everything
// else Railway hands over is dropped here, before any app code loads, so the rehearsal can never
// reach the live database or any live service: it only ever talks to its own throwaway database.
for (const name of Object.keys(process.env)) {
  if (/^(DATABASE_|PG|RAILWAY_|APP_SECRETS_KEY|BUNOS_|RESEND_|TOAST_|SUPABASE_)/.test(name)) delete process.env[name];
}
