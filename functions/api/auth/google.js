// GET ?next=: start Google sign-in.
import { token, safeNext, redirect, cookie } from '../_lib.js';

export async function onRequestGet({ request, env }) {
  if (!env.GOOGLE_CLIENT_ID) return redirect('/account/?error=google-setup');
  const next = safeNext(new URL(request.url).searchParams.get('next'));
  const state = token(16);
  const site = env.SITE_URL || new URL(request.url).origin;
  const q = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID, redirect_uri: `${site}/api/auth/google/callback`, response_type: 'code',
    scope: 'openid email profile', state, prompt: 'select_account',
  });
  return redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q, [cookie('bgp_o', JSON.stringify({ state, next }), 600)]);
}
