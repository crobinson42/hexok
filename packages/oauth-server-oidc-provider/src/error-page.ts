/**
 * What a person's browser shows when connecting an app fails before there is
 * anywhere to send them back to. It repeats nothing from the request.
 */
export function defaultErrorPage(status: number): Response {
  return new Response(
    `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Couldn’t connect</title>
<style>
body { font: 16px/1.5 system-ui, sans-serif; max-width: 26rem; margin: 20vh auto 0; padding: 0 1.5rem; color-scheme: light dark }
h1 { font-size: 1.5rem }
</style>
</head>
<body>
<main>
<h1>This app couldn’t be connected</h1>
<p>The request may have expired, been used already, or been opened in another browser. Go back to the app and connect it again.</p>
</main>
</body>
</html>
`,
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store',
        'content-security-policy':
          "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
      },
    },
  );
}
