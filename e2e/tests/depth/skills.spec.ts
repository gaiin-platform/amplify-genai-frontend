/**
 * Create a skill of our own in Settings > Skills and delete it. The skill name carries the run prefix, so the janitor can remove it if
 * this test is killed, and every action is on the card with exactly that name. The skills the account already holds are read (names
 * only) but never opened, edited or deleted, and the set of skills that are not ours must be the same before and after.
 *
 * The skills list is NOT proof of anything for about a minute (the backend caches it per Lambda container and clears the cache
 * only in the container that handled the write). So the id of our skill is taken from the app's own create response, deletion is
 * proved by reading that one item by id, and when the id is unknown (the create response was never seen) the cleanup waits out
 * the cache before it believes "nothing was created". See lib/ui/skills.ts.
 */
import { expect, test } from '../../fixtures/test.ts';
import { covers } from '../../lib/coverage/annotate.ts';
import { LIST_LAG_MS, closeSettings, createSkill, deleteSkill, deleteSkillById, listSkillNames, listedWithinLag, openSkills, skillExists, waitForSkillGone, waitForSkillNames, watchSkillCreate } from '../../lib/ui/skills.ts';
import { PREFIX_RE } from '../../lib/runId.ts';

test.describe('skills (creates and deletes its own skill)', () => {
  test('a skill can be created, kept across a reload and deleted, and no other skill changes', { tag: ['@skills', '@side-effect'], annotation: [...covers('customize.skills-write@flow', 'customize.skills@flow')] }, async ({ app }, testInfo) => {
    test.setTimeout(240_000);
    const { page } = app;
    const name = `${app.prefix}skill`;

    await app.open();
    await app.requireSettingsSection('Skills'); // skips on a deployment without skills, before anything is created
    await openSkills(page);
    // The skills list is eventually consistent: a skill deleted a minute ago can still be listed for a while, then vanish. A prefixed
    // name at the start is therefore given time to go away before it counts as a real leftover.
    await waitForSkillNames(page, (names) => !names.some((n) => PREFIX_RE.test(n)), 'a test skill from an earlier run is still listed. Run "npm run janitor -- --apply"', LIST_LAG_MS);
    // Only skills that are NOT ours are compared before and after; prefixed names are other runs' and may appear or vanish with the lag.
    const others = async () => (await listSkillNames(page)).filter((n) => !PREFIX_RE.test(n)).sort();
    const before = await others();

    app.track('skill', name, 'skills create/delete test; matched by exact name');
    let failure: unknown;
    let created = false;
    const watch = watchSkillCreate(page, name);
    try {
      app.phase('create');
      await createSkill(page, { name, description: 'Automated test skill, safe to delete.' });
      created = true;
      await waitForSkillNames(page, (names) => names.includes(name), `the new skill "${name}" never appeared in My Skills`);

      app.phase('persists across a reload');
      await app.open();
      await openSkills(page);
      await waitForSkillNames(page, (names) => names.includes(name), 'the skill is gone after a reload, so it was not saved to the account');
    } catch (e) {
      failure = e;
    } finally {
      app.phase('cleanup');
      try {
        if (created || failure) {
          await app.open().catch(() => undefined);
          await openSkills(page);
          const copies = async () => (await listSkillNames(page)).filter((n) => n === name).length;
          const id = watch.id();
          // Without the id, one empty list read proves nothing: give the list time to show a skill that was created late.
          if (!id && (await copies()) === 0) await listedWithinLag(page, name, Math.max(10_000, Math.min(LIST_LAG_MS, app.msLeft() - 60_000)));
          for (let attempt = 0; attempt < 5 && (await copies()) > 0; attempt++) await deleteSkill(page, name);
          if (id) {
            // The list may lag, so ask for the skill itself: delete it by id if the UI delete did not take, and prove it is gone.
            if (await skillExists(page, id, watch.endpoint())) await deleteSkillById(page, id, watch.endpoint());
            await waitForSkillGone(page, id, watch.endpoint());
          } else if ((await copies()) > 0) {
            throw new Error(`"${name}" is still listed after 5 delete attempts. Run "npm run janitor -- --apply".`);
          }
        }
      } catch (cleanupError) {
        testInfo.annotations.push({ type: 'cleanup-failed', description: String(cleanupError).slice(0, 300) });
        failure ??= cleanupError;
      } finally {
        watch.stop();
      }
    }
    if (failure) throw failure;

    app.phase('verify clean');
    await app.open();
    await openSkills(page);
    // Gone by id above; the list is allowed its cache lag (about a minute) before a still-listed name counts as a problem.
    await waitForSkillNames(page, (names) => !names.includes(name), 'the skill is still listed after it was deleted (and its id no longer exists, so this is a stale list that did not clear in time)', LIST_LAG_MS + 15_000);
    expect(await others(), "the account's other skills changed: something other than the test skill was added or removed").toEqual(before);
    await closeSettings(page);
  });
});
