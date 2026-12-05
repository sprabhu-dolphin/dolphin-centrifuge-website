const FORM_HOSTNAMES = new Set(['dolphincentrifuge.com', 'www.dolphincentrifuge.com']);

// 'ok' (token accepted), 'rejected' (missing, expired, reused or unrelated token: the visitor must retry, HTTP 400) or
// 'unavailable' (Siteverify itself failed: timeout, network error, 5xx or an unreadable reply; the form answers 503 so the
// page shows the call or email box).
export async function checkTurnstile(token, secretKey, request, action) {
  if (typeof token !== 'string' || !token.trim() || token.length > 2048 || !secretKey) return 'rejected';
  let result;
  try {
    const response = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        secret: secretKey,
        response: token,
        remoteip: request.headers.get('CF-Connecting-IP') || '',
      }),
      signal: AbortSignal.timeout(8000),
    });
    if (response.status >= 500) return 'unavailable';
    if (!response.ok) return 'rejected';
    result = await response.json();
  } catch {
    return 'unavailable';
  }
  return result && result.success === true && FORM_HOSTNAMES.has(result.hostname) && result.action === action ? 'ok' : 'rejected';
}

// Reject missing, expired, reused, or unrelated tokens before processing a lead.
export async function verifyTurnstile(token, secretKey, request, action) {
  return (await checkTurnstile(token, secretKey, request, action)) === 'ok';
}
