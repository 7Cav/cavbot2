# ADR 0012: The panel is a React client with Mantine

The Go panel was server-rendered templates and one plain script, and every
form worked without JavaScript (its ADR 0013). The script grew to 1,700
lines of hand-built widgets, and most of its fixes were browser edge cases
in them. The port does not keep that design.

The panel is a React single-page client in `web/`. Mantine supplies the
widgets, and a theme and `web/src/panel.css` make them look like 7cav.us.
TanStack Router routes the pages, and React Query holds what the API sent.
The bot serves the client's build, the sign-in redirects under `/auth`, and a
JSON API under `/api`. The client reads the API's types from the server's
routes through `hono/client`.

- The panel needs JavaScript. It is for a few panel admins, so no fallback
  is kept.
- The bot still has no build step. Vite builds `web/` in the image's own
  stage, and the client's packages are dev dependencies, so the running
  image has none of them.
- Vite names each asset by its content hash. The bot lets a browser keep an
  asset until a release changes it, and the page shell is never cached.
- A deploy checks the release from `/api/frame`, since the version in the
  rail is drawn by the client.
- A page the session can't load shows the sign-in in place, and the sign-in
  comes back to that address.
