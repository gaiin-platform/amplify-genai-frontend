/**
 * Settings > Custom Instructions: create one, check it is saved to the ACCOUNT (a fresh page load still shows it)
 * and becomes the active one, then delete it and check the account is back to "None active".
 *
 * An active instruction is added to every conversation, so this test must not leave one behind: the cleanup
 * deletes anything carrying this run's prefix even if the body failed, and `npm run janitor` removes strays.
 */
import { test, expect } from '../../fixtures/test.ts';
import { withCleanup } from '../../lib/ui/cleanup.ts';
import { closeSettings, createInstruction, deleteInstructionsWhere, listInstructionNames, noneIsActive, openCustomInstructions } from '../../lib/ui/customInstructions.ts';
import { covers } from '../../lib/coverage/annotate.ts';

const SVC = [{ type: 'svc', description: 'lambda' }, { type: 'svc', description: 'amplify-js' }];

test.describe('custom instructions', () => {
  test('an instruction is saved to the account, becomes active, and is fully removed', { tag: ['@settings', '@side-effect'], annotation: [...SVC, ...covers('customize.custom-instructions@flow')] }, async ({ app }, testInfo) => {
    test.setTimeout(180_000);
    await app.open();
    const { page } = app;
    const name = `${app.prefix}ci`;
    const ours = (n: string) => n.startsWith(app.prefix);

    await withCleanup(
      app,
      (t, d) => testInfo.annotations.push({ type: t, description: d }),
      async () => {
        app.phase('checking the starting state');
        await openCustomInstructions(page);
        expect((await listInstructionNames(page)).filter(ours), 'a previous run left an instruction behind; run "npm run janitor -- --apply"').toEqual([]);

        app.phase('creating the instruction');
        app.track('custom-instruction', name, 'settings test; deleted at the end of the test');
        await createInstruction(page, name, 'Always answer in one word. (end-to-end test; safe to delete)');
        await expect(page.getByRole('radio', { name: new RegExp(`^${name}\\b`) }), 'a new instruction should become the active one').toBeChecked();

        app.phase('reloading to prove it was saved to the account');
        await closeSettings(page);
        await app.open();
        await openCustomInstructions(page);
        expect(await listInstructionNames(page), 'the instruction did not survive a fresh page load').toContain(name);

        app.phase('deleting it');
        expect(await deleteInstructionsWhere(page, (n) => n === name), 'expected to delete exactly the one instruction we made').toEqual([name]);
        expect(await noneIsActive(page), 'after deleting the active instruction, "None" should be active again').toBe(true);

        app.phase('reloading to prove it is gone');
        await closeSettings(page);
        await app.open();
        await openCustomInstructions(page);
        expect((await listInstructionNames(page)).filter(ours), 'the instruction is still there after deleting it').toEqual([]);
        expect(await noneIsActive(page)).toBe(true);
        await closeSettings(page);
      },
      async () => {
        await app.open();
        await openCustomInstructions(page);
        const removed = await deleteInstructionsWhere(page, ours);
        if (removed.length) testInfo.annotations.push({ type: 'cleanup-removed', description: `${removed.length} instruction(s)` });
        await app.open();
        await openCustomInstructions(page);
        const left = (await listInstructionNames(page)).filter(ours);
        if (left.length) throw new Error(`${left.length} custom instruction(s) still exist after cleanup. Run "npm run janitor -- --apply".`);
      },
    );
  });
});
