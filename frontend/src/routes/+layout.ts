// Every route reads what it shows from the server at runtime, so there is nothing for a server to render here and
// nothing to write out at build time: the build is one bundle behind the SPA fallback.
export const ssr = false;
export const prerender = false;
