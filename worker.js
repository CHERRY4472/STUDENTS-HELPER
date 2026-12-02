// StudyLens AI backend (Cloudflare Worker).
// Secrets/vars: ANTHROPIC_API_KEY (secret), GUMROAD_PRODUCT_ID, FREE_PER_DAY (e.g. 3)
// KV binding: USAGE
const CORS = {
  'Access-Control-Allow-Origin': '*', // change to https://YOURNAME.github.io once live
  'Access-Control-Allow-Headers': 'content-type',
  'Access-Control-Allow-Methods': 'POST,OPTIONS'
};
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'content-type': 'application/json' } });

async function verify(key, env) {
  try {
    const r = await fetch('https://api.gumroad.com/v2/licenses/verify', {
      method: 'POST',
      body: new URLSearchParams({ product_id: env.GUMROAD_PRODUCT_ID, license_key: key, increment_uses_count: 'false' })
    });
    const d = await r.json();
    const p = d.purchase || {};
    return !!d.success && !p.refunded && !p.chargebacked && !p.subscription_cancelled_at && !p.subscription_failed_at;
  } catch { return false; }
}

export default {
  async fetch(req, env) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (req.method !== 'POST') return json({ error: 'POST only' }, 405);
    let b; try { b = await req.json(); } catch { return json({ error: 'Bad request' }, 400); }
    const q = String(b.question || '').slice(0, 600);
    if (!q) return json({ error: 'No question' }, 400);

    let premium = false;
    if (b.licence) {
      premium = await verify(String(b.licence).trim(), env);
      if (!premium) return json({ error: 'Licence key is invalid or expired.' }, 402);
    }
    if (!premium) {
      const ip = req.headers.get('CF-Connecting-IP') || 'x';
      const k = 'u:' + ip + ':' + new Date().toISOString().slice(0, 10);
      const n = +(await env.USAGE.get(k) || 0);
      if (n >= (+env.FREE_PER_DAY || 3)) return json({ error: 'Free limit reached for today. Upgrade for unlimited answers.' }, 429);
      await env.USAGE.put(k, String(n + 1), { expirationTtl: 90000 });
    }

    const system = premium
      ? 'You are an expert exam coach. Give a sharp, exam-ready answer: (1) a 2-line direct answer, (2) a structured answer sized to the marks, with the key points an examiner awards marks for, (3) one memory trick, (4) two likely follow-up questions. Be accurate; say so if unsure.'
      : 'You are a study assistant. Answer the exam question clearly in under 120 words.';
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: premium ? (env.PREMIUM_MODEL || 'claude-sonnet-5-5') : (env.FREE_MODEL || 'claude-haiku-5-5'),
        max_tokens: premium ? 900 : 300,
        system,
        messages: [{ role: 'user', content: `Topic: ${b.topic || 'n/a'}\nMarks: ${b.marks || 'n/a'}\nQuestion: ${q}` }]
      })
    });
    if (!r.ok) return json({ error: 'The AI service had a problem. Try again.' }, 502);
    const d = await r.json();
    return json({ answer: d.content.map(c => c.text || '').join(''), premium });
  }
};
