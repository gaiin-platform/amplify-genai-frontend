/**
 * One tiny chat per model the deployment OFFERS right now, across every family and price tier, including the
 * costly ones. Each sends a one-word prompt at the lowest reasoning effort, checks the model answered, and
 * deletes its conversation. Skip the whole file with --grep-invert @costly, or only the priciest with
 * --grep-invert @expensive.
 *
 * Nothing here names a model. The global setup reads the app's own model list (the one the picker shows) and
 * lib/models/plan.ts turns it into this plan, with each model's tier taken from its price. A model an admin
 * removes stops being tested; one that is added is tested in the next run. If the list could not be read, a
 * short fallback plan runs instead and the first test says so. A model that is in the plan but not in the picker
 * is SKIPPED with that reason, never failed. Narrow a run with E2E_MODELS="Claude Haiku 4.5,Nova Lite".
 */
import { test, expect } from '../../fixtures/test.ts';
import { answerWord, currentModel, replyFailed, visibleChatTail, watchFailedResponses, selectModel, setEffort, typeAndSend, waitForStreamed, withOwnChat } from '../../lib/ui/chat.ts';
import { covers } from '../../lib/coverage/annotate.ts';
import { runDir } from '../../lib/ledger.ts';
import { applyOnly, FALLBACK_PLAN, planFile, readPlan } from '../../lib/models/plan.ts';
import { currentRunId } from '../../lib/runId.ts';

const live = readPlan(planFile(runDir(currentRunId())));
const { plan: planned, unknown } = applyOnly(live ?? FALLBACK_PLAN, process.env.E2E_MODELS);
const svc = 'amplify-js';

if (unknown.length) {
  test('E2E_MODELS names a model that is not offered', () => {
    expect(unknown, `E2E_MODELS lists models that are not in this run's plan: ${unknown.join(', ')}`).toEqual([]);
  });
}
if (!live && process.env.E2E_PIPELINE) {
  test('the offered-model list was not read, so a short fallback plan is running', { annotation: { type: 'svc', description: 'amplify-js' } }, () => {
    test.info().annotations.push({ type: 'coverage-gap', description: 'only the fallback models were tried; models added to the deployment were NOT tested this run' });
    expect(live, 'the global setup could not read /available_models, so only a fixed fallback list of models was tested').not.toBeNull();
  });
}

test.describe('models: a tiny chat per model', () => {
  for (const m of planned) {
    const tags = ['@models', '@costly', '@side-effect', ...(m.tier === 'expensive' ? ['@expensive'] : [])];
    test(`${m.name} answers (${m.tier})`, { tag: tags, annotation: [{ type: 'svc', description: svc }, { type: 'svc', description: 'chat-billing' }, { type: 'svc', description: 'lambda' }, ...covers('models.each-answers@flow', 'models.picker@flow', 'models.effort@loads', ...(m.name === 'Model Router' ? ['models.router@flow'] : []))] }, async ({ app }, testInfo) => {
      test.setTimeout(240_000);
      await app.open();
      const { page } = app;

      const available = await selectModel(page, m.name);
      test.skip(!available, `"${m.name}" is not offered by this deployment right now`);
      const effort = await setEffort(page, process.env.E2E_EFFORT === 'Low' ? 'Low' : 'Off');

      // The run prefix has to start the message (cleanup finds the chat by it), but a bare id made one model reply
      // "random string of characters" instead of answering. Say what it is, then ask.
      const prompt = `${app.prefix}${m.name.replace(/\W+/g, '-').toLowerCase()} (an automated test label, ignore it) Reply with exactly one word: pong`;
      let answer = '';
      const failedCalls = watchFailedResponses(page);
      await withOwnChat(app, (type, description) => testInfo.annotations.push({ type, description }), prompt, async (sent) => {
        await typeAndSend(page, prompt);
        sent();
        await waitForStreamed(page);
        const reply = answerWord(page, 'pong');
        try {
          if (await replyFailed(page).isVisible()) throw new Error(`${m.name}: the app showed "Error retrieving response" (the model call failed behind the chat proxy)`);
          await expect(reply, `${m.name} did not answer "pong"`).toBeVisible({ timeout: 15_000 });
        } catch (e) {
          testInfo.annotations.push({ type: 'what-the-page-showed', description: await visibleChatTail(page) });
          testInfo.annotations.push({ type: 'failed-calls', description: failedCalls().join(' | ') || 'none seen' });
          throw e;
        }
        answer = (await reply.innerText()).trim();
        // The router picks a model per message, so its picker label is expected to change.
        if (m.name !== 'Model Router') expect(await currentModel(page), 'the picker changed model during the chat').toBe(m.name);
      }).finally(() => {
        // Recorded even when the chat failed, so cost reporting still sees what was attempted.
        testInfo.annotations.push({ type: 'cost', description: JSON.stringify({ model: m.name, tier: m.tier, effort, promptChars: prompt.length, responseChars: answer.length }) });
      });
    });
  }
});
