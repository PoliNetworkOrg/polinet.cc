import { isHttpUrl, NAMESPACE_NAME_PATTERN } from "@polinetwork/polinet.cc"
import { type ClickTarget, urlService } from "@/lib/url-service"
import { NOT_FOUND_HTML } from "./not-found-html"

interface Context {
  params: Promise<{
    // the namespace; it shares the segment name with the root redirect
    slug: string
    code: string
  }>
}

/**
 * On every answer: the destination of a namespaced link is only meant to be
 * learned by following it, so nobody may keep, index or pass on either URL.
 */
const PROTECTED_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
  "Referrer-Policy": "no-referrer",
}

/** The same for every miss, so it doesn't say what was wrong. */
function notFound(): Response {
  return new Response(NOT_FOUND_HTML, {
    status: 404,
    headers: {
      ...PROTECTED_HEADERS,
      "Content-Type": "text/html; charset=utf-8",
    },
  })
}

export async function GET(_request: Request, { params }: Context) {
  const { slug: namespace, code } = await params

  // namespace names are lower-case: `/G/…` is not `/g/…`
  if (!NAMESPACE_NAME_PATTERN.test(namespace)) return notFound()

  // Postgres fails on NUL, and a 500 would not look like the other misses
  if (code.includes("\0")) return notFound()

  let target: ClickTarget | null
  try {
    target = await urlService.resolveClickTarget(code, namespace)
  } catch (error) {
    // Next.js would answer without the headers
    console.error(error)
    return new Response(null, { status: 500, headers: PROTECTED_HEADERS })
  }
  if (!target || !isHttpUrl(target.originalUrl)) return notFound()

  urlService.recordClick(target).catch(console.error)
  return new Response(null, {
    status: 302,
    headers: {
      ...PROTECTED_HEADERS,
      // serialized, as a header can't carry non-ASCII characters
      Location: new URL(target.originalUrl).href,
    },
  })
}

/**
 * GET is the only way in. Without a HEAD handler Next.js would answer with
 * GET's headers, destination included; any answer that depends on the code
 * would let link checkers probe codes without following them.
 */
function methodNotAllowed(): Response {
  return new Response(null, {
    status: 405,
    headers: { ...PROTECTED_HEADERS, Allow: "GET" },
  })
}

export {
  methodNotAllowed as DELETE,
  methodNotAllowed as HEAD,
  methodNotAllowed as OPTIONS,
  methodNotAllowed as PATCH,
  methodNotAllowed as POST,
  methodNotAllowed as PUT,
}
