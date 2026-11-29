/**
 * A stand-in identity provider for the e2e stack (compose.e2e.yml). QuackUI's API reaches it at
 * the issuer (http://oidc:9000); browsers reach its sign-in form at OIDC_BROWSER_URL. The form
 * asks for an email, name and groups and signs that person in; nothing is checked.
 */
import { fakeProvider } from "../../apps/api/test/fake-oidc.ts";

const port = Number(process.env.PORT ?? 9000);
const fake = await fakeProvider({
  issuer: process.env.OIDC_ISSUER ?? `http://oidc:${port}`,
  clientId: process.env.OIDC_CLIENT_ID ?? "quackui-e2e",
  clientSecret: process.env.OIDC_CLIENT_SECRET ?? "e2e-client-secret",
  browserUrl: process.env.OIDC_BROWSER_URL,
});

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function form(params: URLSearchParams) {
  const hidden = [...params]
    .map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Test identity provider</title>
<style>body{font:14px system-ui;max-width:360px;margin:64px auto;color:#222}label{display:block;margin:12px 0 4px}input{width:100%;padding:6px;box-sizing:border-box}button{margin-top:16px;padding:8px 14px}</style></head>
<body><h1>Test identity provider</h1><form method="post" action="/authorize">${hidden}
<label for="email">Email</label><input id="email" name="email" type="email" required>
<label for="name">Name</label><input id="name" name="name">
<label for="groups">Groups (comma separated)</label><input id="groups" name="groups">
<label for="region">Region</label><input id="region" name="region">
<button type="submit">Continue</button></form></body></html>`;
}

Bun.serve({
  port,
  hostname: "0.0.0.0",
  async fetch(req) {
    const url = new URL(req.url);
    if (url.pathname === "/health") return new Response("ok");
    if (url.pathname === "/authorize" && req.method === "GET") {
      return new Response(form(url.searchParams), {
        headers: { "content-type": "text/html; charset=utf-8" },
      });
    }
    if (url.pathname === "/authorize" && req.method === "POST") {
      const body = new URLSearchParams(await req.text());
      const email = (body.get("email") ?? "").trim().toLowerCase();
      const groups = (body.get("groups") ?? "")
        .split(",")
        .map((g) => g.trim())
        .filter(Boolean);
      const location = fake.issueCode(body, {
        sub: `e2e|${email}`,
        id: {
          email,
          email_verified: true,
          name: body.get("name")?.trim() || undefined,
          groups,
          region: body.get("region")?.trim() || undefined,
        },
      });
      return new Response(null, { status: 302, headers: { location } });
    }
    return fake.handle(req);
  },
});
console.log(`test identity provider on :${port} (issuer ${fake.issuer})`);
