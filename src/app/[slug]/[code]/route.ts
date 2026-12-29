import { isHttpUrl, NAMESPACE_NAME_PATTERN } from "@polinetwork/polinet.cc"
import { namespaceService } from "@/lib/namespace-service"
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
 * On the redirects of public namespaces, whose links are meant to be shared
 * and previewed. Never cached, as destinations change and clicks are counted,
 * nor indexed: search engines should list the destination, not its short link.
 */
const PUBLIC_HEADERS = {
  "Cache-Control": "private, no-store",
  "X-Robots-Tag": "noindex, nofollow",
}

/**
 * On every other answer: the destination of a protected link is only meant to
 * be learned by following it, so nobody may keep, index or pass on either URL.
 */
const PROTECTED_HEADERS = {
  ...PUBLIC_HEADERS,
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

function found(target: ClickTarget, isPublic: boolean): Response {
  return new Response(null, {
    status: 302,
    headers: {
      ...(isPublic ? PUBLIC_HEADERS : PROTECTED_HEADERS),
      // serialized, as a header can't carry non-ASCII characters
      Location: new URL(target.originalUrl).href,
    },
  })
}

/** Next.js would answer without the headers. */
function failed(error: unknown): Response {
  console.error(error)
  return new Response(null, { status: 500, headers: PROTECTED_HEADERS })
}

/** What `code` redirects to, or null for a miss. */
async function findTarget(
  namespace: string,
  code: string
): Promise<ClickTarget | null> {
  // Postgres fails on NUL, and a 500 would not look like the other misses
  if (code.includes("\0")) return null
  const target = await urlService.resolveClickTarget(code, namespace)
  return target && isHttpUrl(target.originalUrl) ? target : null
}

export async function GET(_request: Request, { params }: Context) {
  const { slug: namespace, code } = await params

  // namespace names are lower-case: `/G/…` is not `/g/…`
  if (!NAMESPACE_NAME_PATTERN.test(namespace)) return notFound()

  let target: ClickTarget | null
  let isPublic: boolean
  try {
    ;[target, isPublic] = await Promise.all([
      findTarget(namespace, code),
      namespaceService.isPublic(namespace),
    ])
  } catch (error) {
    return failed(error)
  }
  if (!target) return notFound()

  urlService.recordClick(target).catch(console.error)
  return found(target, isPublic)
}

/**
 * GET is the only way into a protected namespace. Without a HEAD handler
 * Next.js would answer with GET's headers, destination included; any answer
 * that depends on the code would let link checkers probe codes without
 * following them.
 */
function methodNotAllowed(): Response {
  return new Response(null, {
    status: 405,
    headers: { ...PROTECTED_HEADERS, Allow: "GET" },
  })
}

/**
 * GET without the body in a public namespace, for link checkers and preview
 * services; it isn't a click. Everywhere else it's refused before the code is
 * looked at.
 */
async function answerHead({ params }: Context): Promise<Response> {
  const { slug: namespace, code } = await params
  if (!NAMESPACE_NAME_PATTERN.test(namespace)) return methodNotAllowed()

  try {
    if (!(await namespaceService.isPublic(namespace))) return methodNotAllowed()

    const target = await findTarget(namespace, code)
    if (target) return found(target, true)
    const { status, headers } = notFound()
    return new Response(null, { status, headers })
  } catch (error) {
    return failed(error)
  }
}

// Next.js always passes the context. Without one there is no namespace to
// look up, so the answer is the one of a protected namespace.
export function HEAD(): Response
export function HEAD(request: Request, context: Context): Promise<Response>
export function HEAD(_request?: Request, context?: Context) {
  return context ? answerHead(context) : methodNotAllowed()
}

export {
  methodNotAllowed as DELETE,
  methodNotAllowed as OPTIONS,
  methodNotAllowed as PATCH,
  methodNotAllowed as POST,
  methodNotAllowed as PUT,
}
