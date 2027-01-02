# Test app for `startAppServer`

A minimal React Router app, used to test the testing framework. The
`e2e/app-server.test.mjs` test drives this app in a browser through
`startAppServer`, the way real apps' tests are supposed to. The app exists only
for that test, so don't use it as a template for apps.

`npm run test:app-server`, run from the SDK's root, builds the SDK and then runs
the test from this directory.

## Packages

The test deletes this directory's `node_modules` at the start of each run. That
also deletes Vite's bundle of the app's browser dependencies, so every run
starts without one, as on a real deploy. Then the test links
`node_modules/@collegevine/trellis-app-sdk` to the SDK's directory, so the app
imports the built SDK as a package. All other packages, such as React, React
Router, and Vite, come from the SDK's own `node_modules`, which is why
`vite.config.js` lets Vite serve files from `../..`.

`package.json` lists `@react-router/node` and `isbot` anyway, because React
Router's Vite plugin looks for them there before it uses its default server
entry. Without `@react-router/node`, the plugin fails, and without `isbot`, it
adds `isbot` to `package.json` and runs `npm install` in this directory.

## Routes

- `app/routes/_index.jsx`: the loader calls `queryOntology`, which the fake
  Trellis API answers, and the page shows the user that `getTrellisUser()`
  returns, or that nobody is signed in. The counter works only once the page's
  JavaScript runs, and the form posts to the route's action.
- `app/routes/rivendell.jsx`: imports `isbot`, which no other route imports, so
  the browser loads it only when the test navigates there. The test checks that
  Vite doesn't find the package late and reload the page.

To cover something new in `startAppServer`, add the smallest route or behavior
here that shows it, and a test in `e2e/app-server.test.mjs` that drives it.
