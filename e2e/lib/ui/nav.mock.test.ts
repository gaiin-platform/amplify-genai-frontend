/** areaOffered / sectionOffered against fake pages: a feature that is switched off must read as "not offered", a broken page as "cannot tell". */
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { chromium, type Browser } from '@playwright/test';
import { areaOffered, sectionOffered, settingsDialog } from './nav.ts';

let browser: Browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser.close(); });

const SHELL = '<button aria-controls="account-menu">AR</button>';
const quick = { shell: 600, area: 600 };

async function withPage(html: string, fn: (page: import('@playwright/test').Page) => Promise<void>) {
  const page = await browser.newPage();
  try { await page.setContent(html); await fn(page); } finally { await page.close(); }
}

test('an area the sidebar shows is offered; one it does not show is not', async () => {
  await withPage(`${SHELL}<button>Workflows</button><button>Library</button>`, async (page) => {
    assert.equal(await areaOffered(page, 'Workflows', quick), true);
    assert.equal(await areaOffered(page, 'Scheduled', quick), false);
  });
});

test('a page whose shell never came up is "cannot tell", never "not offered" (so a broken app fails instead of skipping)', async () => {
  await withPage('<h1>Application error</h1>', async (page) => {
    assert.equal(await areaOffered(page, 'Workflows', quick), undefined);
  });
});

test('a section is offered only when the settings dialog has its button', async () => {
  await withPage(`<div role="dialog"><button>General</button><button>Skills</button></div>`, async (page) => {
    assert.equal(await sectionOffered(settingsDialog(page), 'Skills', 600), true);
    assert.equal(await sectionOffered(settingsDialog(page), 'MCP Servers', 600), false);
  });
});

test('an area that appears a moment after the shell is still found (the sidebar renders in stages)', async () => {
  await withPage(`${SHELL}<script>setTimeout(()=>{const b=document.createElement('button');b.textContent='Notebook';document.body.appendChild(b)},300)</script>`, async (page) => {
    assert.equal(await areaOffered(page, 'Notebook', { shell: 600, area: 2000 }), true);
  });
});
