/**
 * The 404 of namespaced links. A route handler can't render the app's
 * not-found page, and this one must be the same for every miss: it takes no
 * input, so it can't tell an unknown code from an unknown namespace.
 * The colors are those of globals.css, whose built file has no fixed URL.
 */
export const NOT_FOUND_HTML = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Short URL Not Found</title>
<style>
:root { color-scheme: dark }
body { margin: 0; min-height: 100vh; display: grid; place-items: center; background: oklch(0.2213 0.0315 249.4182); color: oklch(0.8955 0.0319 255.5912); font-family: Poppins, sans-serif }
main { box-sizing: border-box; width: calc(100% - 3rem); max-width: 28rem; padding: 1.5rem; border: 1px solid oklch(0.3476 0.0388 254.6285); border-radius: .875rem; background: oklch(0.2418 0.03 259.051); text-align: center }
h1 { margin: 0 0 .5rem; font-size: 1.5rem; font-weight: 700 }
p { margin: 0 0 1.5rem; color: oklch(0.7984 0.0382 280.4744); font-size: .875rem; line-height: 1.5 }
a { display: block; padding: .5rem 1rem; border-radius: .5rem; background: oklch(0.4659 0.1551 257.4196); color: oklch(0.9275 0.0328 252.4631); font-size: .875rem; font-weight: 500; text-decoration: none }
</style>
</head>
<body>
<main>
<h1>Short URL Not Found</h1>
<p>The short URL you're looking for doesn't exist or has been removed. Check that you typed it correctly.</p>
<a href="/">Go to the home page</a>
</main>
</body>
</html>
`
