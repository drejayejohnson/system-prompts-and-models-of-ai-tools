# Pending updates for the `drejayejohnson/indigopro` repository

These files could not be pushed to `drejayejohnson/indigopro` directly, so
they are kept here. The folder mirrors that repository's layout: copy each
file over the one at the same path, commit, and push.

```
resolver-service/Dockerfile          replaces the existing file
resolver-service/main.py             replaces the existing file
resolver-service/README.md           replaces the existing file
resolver-service/requirements.txt    new
resolver-service/start.sh            new
resolver-service/test_main.py        new
resolver-service/.dockerignore       new
src/lib/media-resolver.ts            replaces the existing file
src/app/api/fetch-url/route.ts       replaces the existing file
```

Both were written against commit `11e7b0b` of that repository. If either
`src` file has changed there since, merge by hand rather than overwriting.

After pushing:

1. Railway rebuilds the resolver service. Confirm
   `https://<railway-domain>/health` shows `"js_runtime": "node"` and
   `"pot_provider_up": true`.
2. Vercel redeploys the app.
