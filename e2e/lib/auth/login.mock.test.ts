/**
 * Exercises the sign-in state machine against a FAKE app and identity provider (no network, no
 * real account). It proves the properties that protect the real account:
 *   - the password is typed exactly once, even when the IdP rejects it (no retry => no lockout);
 *   - a rejected password or unknown screen produces an error that does NOT contain the password;
 *   - slow page transitions are not mistaken for a repeat prompt.
 * What it cannot prove is that the real IdP's markup matches; that is verified live separately.
 */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser, type Page } from '@playwright/test';
import { DEFAULT_ADAPTER, getAdapter, type LoginAdapter } from './adapters/index.ts';
import { LoginError, signIn } from './login.ts';

const APP = 'https://app.test';
const IDP = 'https://idp.test';
const CREDS = { username: 'fake-user@example.org', password: 'Fake-Pw-hunter22' };

type Mode = 'ok' | 'reject' | 'unknown-after-password' | 'slow-ok';

async function newFakeWorld(browser: Browser, mode: Mode) {
  const context = await browser.newContext();
  const log = { usernames: [] as string[], passwords: [] as string[] };
  let signedIn = false;

  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const html = (body: string) => route.fulfill({ status: 200, contentType: 'text/html', body });
    const json = (status: number, body: unknown) =>
      route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

    if (url.origin === APP) {
      if (url.pathname === '/api/auth/session') return json(200, signedIn ? { user: { email: CREDS.username } } : {});
      return html(
        signedIn
          ? '<button aria-controls="account-menu">AR</button>'
          : `<button id="loginButton" onclick="location='${IDP}/login'">Log in</button>`,
      );
    }
    if (url.origin === IDP) {
      if (url.pathname === '/login') {
        return html(`<h2>Sign In</h2><form id=f><input name="identifier"><input type="submit" value="Next"></form>
          <script>f.onsubmit=async e=>{e.preventDefault();
            await fetch('/rec-user',{method:'POST',body:f.identifier.value}); location='/password'}</script>`);
      }
      if (url.pathname === '/password') {
        return html(`<h2>Verify</h2><form id=f><input type="password" name="credentials.passcode"><input type="submit" value="Verify"></form>
          <div id=msg></div>
          <script>f.onsubmit=async e=>{e.preventDefault();
            const r=await fetch('/rec-pass',{method:'POST',body:f.elements[0].value});
            const j=await r.json();
            if(j.next){ location=j.next } else { msg.setAttribute('role','alert'); msg.textContent=j.error }}</script>`);
      }
      if (url.pathname === '/rec-user') {
        log.usernames.push(route.request().postData() ?? '');
        return json(200, {});
      }
      if (url.pathname === '/rec-pass') {
        const typed = route.request().postData() ?? '';
        log.passwords.push(typed);
        if (mode === 'reject') return json(200, { error: `Authentication failed for ${typed}` }); // IdP that echoes input
        if (mode === 'unknown-after-password') return json(200, { next: `${IDP}/weird` });
        if (mode === 'slow-ok') await new Promise((r) => setTimeout(r, 2500)); // slower than a poll, faster than SETTLE
        signedIn = true;
        return json(200, { next: `${APP}/` });
      }
      if (url.pathname === '/weird') return html('<h2>Set up an authenticator</h2><p>Scan this code.</p>');
    }
    return route.fulfill({ status: 404, body: 'nope' });
  });

  const page = await context.newPage();
  return { page, context, log };
}

let browser: Browser;
before(async () => {
  browser = await chromium.launch();
});
after(async () => {
  await browser.close();
});

const run = (page: Page, extra = {}) => signIn(page, CREDS, { appUrl: APP, timeoutMs: 30_000, onPasswordSubmitted: () => {}, ...extra });

test('happy path: signs in, typing the username once and the password once', async () => {
  const { page, context, log } = await newFakeWorld(browser, 'ok');
  await run(page);
  assert.deepEqual(log.usernames, [CREDS.username]);
  assert.deepEqual(log.passwords, [CREDS.password]);
  await context.close();
});

test('a slow IdP response is not treated as a second prompt: still exactly one password submission', async () => {
  const { page, context, log } = await newFakeWorld(browser, 'slow-ok');
  await run(page);
  assert.equal(log.passwords.length, 1);
  await context.close();
});

test('rejected password: stops immediately, never retypes, and the error does not contain the password', async () => {
  const { page, context, log } = await newFakeWorld(browser, 'reject');
  await assert.rejects(run(page), (e: Error) => {
    assert.ok(e instanceof LoginError, `expected LoginError, got ${e.name}`);
    assert.ok(!e.message.includes(CREDS.password), 'password leaked into the error message');
    assert.ok(!(e.stack ?? '').includes(CREDS.password), 'password leaked into the stack');
    assert.match(e.message, /Not retrying/);
    return true;
  });
  assert.equal(log.passwords.length, 1, 'the password must be submitted at most once');
  await context.close();
});

test('onPasswordSubmitted fires exactly once (and only when a password was typed), even when the password is rejected', async () => {
  let calls = 0;
  const rejected = await newFakeWorld(browser, 'reject');
  await assert.rejects(run(rejected.page, { onPasswordSubmitted: () => { calls++; } }));
  assert.equal(calls, 1);
  await rejected.context.close();
  calls = 0;
  const ok = await newFakeWorld(browser, 'ok');
  await run(ok.page, { onPasswordSubmitted: () => { calls++; } });
  assert.equal(calls, 1);
  await ok.context.close();
});

test('an unrecognised screen after the password fails with a description, not a hang', async () => {
  const { page, context, log } = await newFakeWorld(browser, 'unknown-after-password');
  await assert.rejects(run(page, { unknownGraceMs: 1500 }), (e: Error) => {
    assert.match(e.message, /does not recognise/);
    assert.match(e.message, /Set up an authenticator/); // headings are reported to help diagnose
    assert.ok(!e.message.includes(CREDS.password));
    return true;
  });
  assert.equal(log.passwords.length, 1);
  await context.close();
});

test('counter-check: without the single-submission guard a rejected form WOULD be retyped', async () => {
  // Demonstrates the test above is meaningful: a naive loop that fills whenever it sees a password
  // field submits more than once against this same fake IdP.
  const { page, context, log } = await newFakeWorld(browser, 'reject');
  await page.goto(APP);
  await page.locator('#loginButton').click();
  await page.locator('input[name="identifier"]').fill(CREDS.username);
  await page.locator('input[type="submit"]').click();
  for (let i = 0; i < 3; i++) {
    await page.locator('input[type="password"]').fill(CREDS.password);
    await page.locator('input[type="submit"]').click();
    await page.waitForTimeout(300);
  }
  assert.equal(log.passwords.length, 3);
  await context.close();
});

test('a different identity provider plugs in through an adapter, with the same one-attempt rule', async () => {
  // This IdP's markup matches none of the example adapter's selectors, so the example adapter cannot drive it.
  const context = await browser.newContext();
  const typed = { user: [] as string[], pass: [] as string[] };
  let signedIn = false;
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    const html = (body: string) => route.fulfill({ status: 200, contentType: 'text/html', body });
    if (url.origin === APP) {
      if (url.pathname === '/api/auth/session') return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(signedIn ? { user: { email: 'x' } } : {}) });
      return html(signedIn ? '<button aria-controls="account-menu">AR</button>' : `<button id="loginButton" onclick="location='${IDP}/start'">Log in</button>`);
    }
    if (url.pathname === '/start') return html(`<h2>Who are you?</h2><div id="who" contenteditable></div><a id="go" onclick="location='/pw?u='+encodeURIComponent(document.getElementById('who').textContent)">Continue</a>`);
    if (url.pathname === '/pw') {
      typed.user.push(new URL(url).searchParams.get('u') ?? '');
      return html(`<h2>Secret</h2><div id="sec" contenteditable></div><a id="go2" onclick="fetch('/done',{method:'POST',body:document.getElementById('sec').textContent}).then(()=>location='${APP}/')">Go</a>`);
    }
    if (url.pathname === '/done') {
      typed.pass.push(route.request().postData() ?? '');
      signedIn = true;
      return route.fulfill({ status: 200, body: '{}' });
    }
    return route.fulfill({ status: 404, body: 'nope' });
  });
  const page = await context.newPage();
  const custom: LoginAdapter = {
    name: 'test-other-idp',
    errorSelector: '.err',
    detect: async (p) => ((await p.locator('#sec').isVisible().catch(() => false)) ? 'idp-password' : (await p.locator('#who').isVisible().catch(() => false)) ? 'idp-username' : 'unknown'),
    submitUsername: async (p, u) => { await p.locator('#who').fill(u); await p.locator('#go').click(); },
    submitPassword: async (p, pw) => { await p.locator('#sec').fill(pw); await p.locator('#go2').click(); },
  };
  await run(page, { adapter: custom });
  assert.deepEqual(typed.user, [CREDS.username]);
  assert.deepEqual(typed.pass, [CREDS.password]);
  await context.close();
});

test('adapter registry: the default exists, "manual" means none, an unknown name is refused', () => {
  assert.equal(getAdapter(undefined)?.name, DEFAULT_ADAPTER);
  assert.equal(getAdapter('manual'), undefined);
  assert.throws(() => getAdapter('nope'), /Unknown login adapter "nope"/);
});
