# Serve AKM Web in a same-origin iframe

Use this option when the parent application already has an authenticated way to reach AKM and needs to supply its own request function. If the browser can reach a trusted AKM Web server through an authenticated reverse proxy, [frame the running site](../README.md#show-the-ui-inside-another-app) directly.

The hosted page runs the complete Web UI. The host and the frame share an origin and must trust each other's code. The host owns authorization. An AKM Web credential grants owner access, including secrets and host tools. Keep that credential on a trusted server.

## Publish the browser files

Pin the same version of `akm-web` for the browser files and the server. Take these files from the installed package. For an example mount at `/knowledge/one/`, configure the website as follows.

| Website request | Response |
| --- | --- |
| `/knowledge/one` | Redirect to `/knowledge/one/` |
| `/knowledge/one/_app/*` | Corresponding file under `akm-web/build/client/_app/`, with its normal MIME type |
| `/knowledge/one/` and nested page navigations such as `/knowledge/one/library/search` | `akm-web/hosted.html` with content type `text/html` |

Serve the shell for page navigations only. Missing assets should return 404. Keep the server files private. Preserve the license and third-party notices when distributing the assets. Deploy the page and its matching assets together. Revalidate the HTML on reload. If the host enforces a script CSP, authorize the exact inline module by hash for the pinned build and allow same-origin module imports. Restrict framing to trusted parents.

## Connect the frame

Set `akmRequest` on the iframe element **before** loading its directory URL. The page uses that URL as the base even on a nested reload. The example accepts a host function already bound to a single authorized instance.

```js
function openLibrary(container, requestForInstance) {
  const frame = document.createElement("iframe");
  const lifetime = new AbortController();
  frame.title = "Knowledge library";
  frame.akmRequest = (path, { method, body, signal }) =>
    requestForInstance(path, {
      method,
      body,
      signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal,
    });
  frame.src = "/knowledge/one/";
  container.replaceChildren(frame);
  return () => {
    lifetime.abort();
    frame.remove();
  };
}
```

Use a fresh frame and a stable, distinct directory per owner and instance. Call the returned cleanup function before switching. A path separates draft keys in versions that include [base-path draft isolation](https://github.com/itlackey/akm/pull/1977). It grants no authority. Do not put credentials in the path. The frame needs scripts and same-origin access to its parent. An opaque sandbox cannot use this contract.

## Request contract

```ts
type HostedRequest = (
  path: string,
  init: { method: "GET" | "POST"; body?: string; signal?: AbortSignal },
) => Promise<Response>
```

- The path starts with `/api/`, includes the encoded query string and excludes the website mount. POST bodies are serialized JSON. Pass the signal through when supplied.
- Return a standard Response with the original status and AKM JSON, including the error code on conflicts. Preserve both literal JSON results and envelopes. Reject on transport failure. Avoid automatic retries of writes.
- The page captures the callback at startup. It skips cookie-session discovery and login. A missing callback stops startup. A rejected call or denial stays on this transport. The host can close the frame when access is revoked.
- Authenticate every operation and resolve the selected instance server-side. Never accept a browser-selected upstream URL. Only expose operations the caller is authorized to perform. Test the startup requests as well as the editor. The page loads the same views as standalone Web and has no restricted profile.

The [browser test](../tests/hosted-client.test.mjs) uses the packaged page, a simulated parent and a real AKM fixture. It demonstrates search, edit, denial, recovery and save without publishing an assistant endpoint.
