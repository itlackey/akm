// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Handle } from "@sveltejs/kit/hooks";
import { activity } from "akm-cli/workspace";
import { hostTools } from "./lib/server/features/software.js";
import { cookieName, failure, sameSecret } from "./lib/server/security.js";
import { endSession, startLink, startSession, useLink, useSession, type WebState } from "./lib/server/web-access.js";
import base from "./lib/ui/base.css?inline";
import tokens from "./lib/ui/tokens.css?inline";

// server.mjs hands over the resolved settings on globalThis. A dev server (scripts/dev.mjs) has no server.mjs: it passes
// the same two values in the environment. The secret is read once and removed, so the CLI children AKM spawns do not
// inherit it; globalThis keeps it because a dev server re-evaluates this module and the variable is gone by then.
const shared = globalThis as { __akmWeb?: WebState };
if (!shared.__akmWeb && process.env.AKM_WEB_SECRET && process.env.AKM_DESKTOP_ORIGIN)
  shared.__akmWeb = { secret: process.env.AKM_WEB_SECRET, origin: process.env.AKM_DESKTOP_ORIGIN, frameParents: [] };
delete process.env.AKM_WEB_SECRET;

// The daily usage report (docs/reference/data-and-telemetry.md): tried at server start and then every hour, in the
// background, so a Desktop left open past midnight UTC still sends the new day's. It never throws. akm decides whether it
// is due, at most once a UTC day; `usage.report: false` in the config turns it off. A dev server re-evaluates this
// module, so the timer is kept on globalThis and started once.
const reporting = globalThis as { __akmUsageReport?: ReturnType<typeof setInterval> };
void activity.reportUsage();
reporting.__akmUsageReport ??= setInterval(() => void activity.reportUsage(), 60 * 60 * 1000);
reporting.__akmUsageReport.unref?.();

// The login form is drawn before there is a session, so nothing of the app may be loaded for it: its style, the tokens
// and the element defaults the app has, is written into the page. It follows the system's colour scheme.
const loginStyle = `${tokens}${base}
body{display:grid;place-items:center;min-block-size:100dvh;padding:var(--page-inset)}
main{inline-size:min(22rem,100%)}
.brand{margin:0 0 var(--space-5);font-size:var(--text-title);font-weight:var(--weight-strong);letter-spacing:var(--tracking-snug)}
.brand span{color:var(--accent)}
h1{font-size:var(--text-l);letter-spacing:normal}
form{display:grid;gap:var(--space-2);margin-block-start:var(--space-4)}
label{font-weight:var(--weight-medium)}
input{inline-size:100%}
p{margin:0}
.hint{color:var(--muted)}
.error{color:var(--fail)}
button{margin-block-start:var(--space-3)}`;

/**
 * The page to open after the login: the path and query of `address`, or "" for Home. Only an address on this origin
 * counts, and not one of the API's. A long one is dropped, so the form with it stays under the size its reader accepts.
 */
function askedPage(address: string | null, origin: string): string {
  const url = address?.startsWith("/") && URL.canParse(address, origin) ? new URL(address, origin) : undefined;
  if (!url || url.origin !== origin || url.pathname === "/" || url.pathname.startsWith("/api/")) return "";
  const page = url.pathname + url.search;
  return page.length > 1000 ? "" : page;
}

const attribute = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** `page` is the address the form stands at and comes back to; `ended` says that there was a session. */
function loginForm(up: string, page: string, { error = false, ended = false } = {}): string {
  return `<!doctype html><html lang="en" id="akm-web"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Log in · AKM Desktop</title><style>${loginStyle}</style><main><p class="brand">akm<span aria-hidden="true">.</span></p><h1>Log in</h1>${ended ? "<p>You were logged out.</p>" : ""}<form method="post" action="${up}api/session"><input type="hidden" name="page" value="${attribute(page)}"><label for="secret">Access secret</label><input type="password" name="secret" id="secret" autocomplete="current-password" autofocus required aria-describedby="${error ? "error " : ""}hint"${error ? ' aria-invalid="true"' : ""}>${error ? '<p class="error" id="error" role="alert">That secret is not correct.</p>' : ""}<p class="hint" id="hint">Set by the person who started akm-web, usually as <code>AKM_WEB_SECRET</code>.</p><button type="submit">Log in</button></form></main></html>`;
}

export const handle: Handle = async ({ event, resolve }) => {
  const web = shared.__akmWeb;
  if (!web) return failure(503, "SESSION_UNAVAILABLE", "Start AKM Desktop using its application launcher.");
  const { origin, secret, frameParents } = web;
  const https = origin.startsWith("https:");
  const COOKIE = cookieName(origin);
  const { method, headers } = event.request;
  const path = event.url.pathname;
  const framed = frameParents.length > 0;
  // The form posts to /api/session from wherever the page is, which behind a path prefix is not the site root.
  const up = "../".repeat(path.split("/").length - 2);

  // Every response: no caching, and framing allowed for exactly the configured parents or denied.
  const finish = (response: Response) => {
    response.headers.set("X-Content-Type-Options", "nosniff");
    if (!response.headers.has("Referrer-Policy")) response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("Cache-Control", "no-store");
    if (framed) {
      const directive = `frame-ancestors ${frameParents.join(" ")}`;
      const csp = response.headers.get("content-security-policy");
      response.headers.delete("X-Frame-Options");
      response.headers.set(
        "Content-Security-Policy",
        !csp
          ? directive
          : /frame-ancestors[^;]*/.test(csp)
            ? csp.replace(/frame-ancestors[^;]*/, directive)
            : `${csp}; ${directive}`,
      );
    } else response.headers.set("X-Frame-Options", "DENY");
    return response;
  };
  // A cookie in a frame on another site needs SameSite=None, which a browser accepts only as Secure and partitioned.
  const cookie = (value: string, extra = "") =>
    `${COOKIE}=${value}; Path=/; HttpOnly; ${framed && https ? "SameSite=None; Secure; Partitioned" : `SameSite=Strict${https ? "; Secure" : ""}`}${extra}`;
  // The login form is the one page that posts a form: under `no-referrer` a browser sends `Origin: null` with it.
  const html = (body: string, status: number, extra: Record<string, string> = {}) =>
    finish(
      new Response(body, {
        status,
        headers: {
          "Content-Type": "text/html; charset=utf-8",
          "Content-Security-Policy":
            "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; base-uri 'none'",
          "Referrer-Policy": "same-origin",
          ...extra,
        },
      }),
    );
  // Redirects are relative, so the UI works behind a proxy that serves it under a path prefix.
  const redirect = (to: string, extra: Record<string, string>) =>
    finish(new Response(null, { status: 303, headers: { Location: to, ...extra } }));
  const refuse = (...args: Parameters<typeof failure>) => finish(failure(...args));

  // server.mjs checks Host first, but this stays: with an origin that has no port, an absolute-form request target
  // (`GET http://evil/x`) reaches Kit as another origin, and only this line refuses it.
  if (event.url.origin !== origin || headers.get("host") !== new URL(origin).host)
    return refuse(403, "HOST_NOT_ALLOWED", "This application only accepts the address it was started with.");

  // One-time login link: opening it starts a session. It is the same sequence a typed address always had: a navigation
  // that started on another site does not send a SameSite=Strict cookie on a redirect, so that one takes a refresh.
  if (method === "GET" && path === "/" && event.url.searchParams.has("login")) {
    if (useLink(event.url.searchParams.get("login"))) {
      const set = { "Set-Cookie": cookie(startSession()) };
      const site = headers.get("sec-fetch-site");
      if (site === "none" || site === "same-origin") return redirect("./", set);
      return html('<!doctype html><meta http-equiv="refresh" content="0;url=./">', 200, {
        ...set,
        "Referrer-Policy": "no-referrer",
      });
    }
  }

  const writeOriginOk = ["GET", "HEAD"].includes(method) || headers.get("origin") === origin;
  const originDenied = () => refuse(403, "ORIGIN_NOT_ALLOWED", "Writes must come from this application's own address.");

  // The login form posts the secret in the body.
  if (method === "POST" && path === "/api/session") {
    if (!writeOriginOk) return originDenied();
    if (!(headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded"))
      return refuse(415, "UNSUPPORTED_MEDIA_TYPE", "The login form is sent as application/x-www-form-urlencoded.");
    const body = await event.request.text();
    if (body.length > 4096) return refuse(413, "PAYLOAD_TOO_LARGE", "The login form is too large.");
    const form = new URLSearchParams(body);
    const page = askedPage(form.get("page"), origin);
    // Relative to this path, so the answer cannot lead to another site.
    if (sameSecret(form.get("secret"), secret))
      return redirect(`../${page.slice(1)}`, { "Set-Cookie": cookie(startSession()) });
    return html(loginForm(up, page, { error: true }), 401);
  }

  const bearer = /^Bearer (.+)$/i.exec(headers.get("authorization") ?? "")?.[1];
  // Only a Bearer credential is a program's: another scheme (a proxy's HTTP Basic) is not ours, so the session decides.
  const byHeader = bearer !== undefined;
  const sessionId = event.cookies.get(COOKIE);
  if (byHeader ? !sameSecret(bearer, secret) : !useSession(sessionId)) {
    const navigation =
      ["GET", "HEAD"].includes(method) &&
      !path.startsWith("/api/") &&
      (headers.get("accept") ?? "").includes("text/html");
    if (navigation && !byHeader)
      return html(loginForm(up, askedPage(path + event.url.search, origin), { ended: Boolean(sessionId) }), 401);
    return refuse(401, "UNAUTHORIZED", "Missing or invalid application session.");
  }
  if (!writeOriginOk) return originDenied();

  if (path === "/api/session") {
    if (method === "GET") {
      const active = (web.inflight ?? 1) > 1 || (Boolean(hostTools.pending) && hostTools.state.phase !== "check");
      return finish(Response.json({ ok: true, active, session: !byHeader }));
    }
  }
  if (method === "POST" && path === "/api/session/link") {
    if (!byHeader) return refuse(403, "FORBIDDEN", "A login link is issued only to a request that carries the secret.");
    return finish(Response.json({ url: `${origin}/?login=${startLink()}` }));
  }
  if (method === "POST" && path === "/api/session/logout") {
    endSession(sessionId);
    return finish(Response.json({ ok: true }, { headers: { "Set-Cookie": cookie("", "; Max-Age=0") } }));
  }
  return finish(await resolve(event));
};
