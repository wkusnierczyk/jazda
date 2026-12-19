/**
 * The Content-Security-Policy of a production build, as a `<meta>` in `index.html`: the page loads
 * only its own files and calls only the backend (its own origin, or `BACKEND_URL`), with no inline
 * script or style, no plugin, no `<base>` and no form posted anywhere. A defence against a script
 * slipped in through data the page shows (a stop's name, a device's label), on top of Preact's
 * escaping.
 *
 * Only what a `<meta>` can carry: `frame-ancestors` (no framing of the page) and reporting need a
 * response header, which the deploy sets (#15; `docs/web-app.md`, *Content-Security-Policy*).
 * `npm run dev` gets none, since Vite's development server injects inline styles and scripts.
 */
import type { Plugin } from "vite";

export function contentSecurityPolicy(backendUrl: string): string {
  return [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    "font-src 'self'",
    `connect-src 'self'${backendUrl === "" ? "" : ` ${backendUrl}`}`,
    "manifest-src 'self'",
    "worker-src 'self'",
    "base-uri 'none'",
    "form-action 'none'",
    "object-src 'none'",
  ].join("; ");
}

export function cspPlugin(backendUrl: string): Plugin {
  return {
    name: "jazda-csp",
    apply: "build",
    transformIndexHtml: {
      order: "post",
      handler: () => [
        {
          tag: "meta",
          attrs: { "http-equiv": "Content-Security-Policy", content: contentSecurityPolicy(backendUrl) },
          injectTo: "head-prepend",
        },
      ],
    },
  };
}
