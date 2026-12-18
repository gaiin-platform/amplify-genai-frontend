// @vitest-environment jsdom
import React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
    getUserSkills: vi.fn(),
    getPublicSkills: vi.fn(),
    createSkill: vi.fn(),
    updateSkill: vi.fn(),
    deleteSkill: vi.fn(),
}));
vi.mock('@/services/skillsService', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/services/skillsService')>()),
    ...mocks,
}));

import { SkillsLibrary } from '../SkillsLibrary';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const mk = (id: string, over: any = {}) => ({
    id, user: 'u', name: `Skill ${id}`, description: `desc ${id}`, content: 'c', tags: [], triggerPhrases: [],
    priority: 1, category: '', isEnabled: true, isPublic: false,
    metadata: { version: 1, createdAt: '', updatedAt: '', usageCount: 0, lastUsedAt: null },
    ...over,
});

async function mount(onUseSkill?: (s: any) => void) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    await act(async () => root.render(<SkillsLibrary chatEndpoint="/chat" onUseSkill={onUseSkill} />));
    await act(async () => {});
    return host;
}

const cardOf = (host: HTMLElement, name: string) =>
    Array.from(host.querySelectorAll('h3')).find((h) => h.textContent === name)!.closest('div.rounded-lg') as HTMLElement;
const click = (el: Element) => act(async () => { el.dispatchEvent(new MouseEvent('click', { bubbles: true })); });

describe('SkillsLibrary "use in new chat"', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        Object.values(mocks).forEach((m) => m.mockReset());
        mocks.getUserSkills.mockResolvedValue({ success: true, data: [mk('a'), mk('b', { isEnabled: false })] });
        mocks.getPublicSkills.mockResolvedValue({ success: true, data: [mk('p', { isPublic: true })] });
    });

    it('starts a chat when an enabled skill card is clicked', async () => {
        const onUse = vi.fn();
        const host = await mount(onUse);
        await click(cardOf(host, 'Skill a'));
        expect(onUse).toHaveBeenCalledTimes(1);
        expect(onUse.mock.calls[0][0].id).toBe('a');
    });

    it('offers a real button for keyboard users', async () => {
        const onUse = vi.fn();
        const host = await mount(onUse);
        const button = Array.from(cardOf(host, 'Skill a').querySelectorAll('button')).find((b) => b.textContent === 'Use in new chat')!;
        expect(button.tagName).toBe('BUTTON');
        await click(button);
        expect(onUse).toHaveBeenCalledTimes(1);
    });

    it('does not start a chat from the ⋮ menu or its items', async () => {
        const onUse = vi.fn();
        const host = await mount(onUse);
        const card = cardOf(host, 'Skill a');
        const menuButton = card.querySelector('.relative > button')!;
        await click(menuButton);
        expect(onUse).not.toHaveBeenCalled();
        const edit = Array.from(card.querySelectorAll('button')).find((b) => b.textContent?.trim() === 'Edit')!;
        await click(edit);
        expect(onUse).not.toHaveBeenCalled();
    });

    it('does not start a chat for a disabled skill and tells the user why', async () => {
        const onUse = vi.fn();
        const host = await mount(onUse);
        const card = cardOf(host, 'Skill b');
        await click(card);
        expect(onUse).not.toHaveBeenCalled();
        expect(card.textContent).toContain('Disabled. Enable it from the menu');
        expect(Array.from(card.querySelectorAll('button')).some((b) => /new chat/.test(b.textContent ?? ''))).toBe(false);
    });

    it('copies a Discover skill, then attaches the copy', async () => {
        const copy = mk('copy-id', { name: 'Skill p (Copy)' });
        mocks.createSkill.mockResolvedValue({ success: true, data: copy });
        const onUse = vi.fn();
        const host = await mount(onUse);
        const tab = Array.from(host.querySelectorAll('button')).find((b) => b.textContent?.includes('Discover'))!;
        await click(tab);
        const card = cardOf(host, 'Skill p');
        await click(card); // card body click must NOT copy
        expect(mocks.createSkill).not.toHaveBeenCalled();
        const button = Array.from(card.querySelectorAll('button')).find((b) => b.textContent === 'Copy & use in new chat')!;
        await click(button);
        expect(mocks.createSkill).toHaveBeenCalledTimes(1);
        expect(mocks.createSkill.mock.calls[0][1]).toMatchObject({ name: 'Skill p (Copy)', isPublic: false });
        expect(onUse).toHaveBeenCalledWith(copy);
    });

    it('renders no use affordance when onUseSkill is not provided (legacy callers)', async () => {
        const host = await mount(undefined);
        expect(host.textContent).not.toContain('Use in new chat');
        expect(cardOf(host, 'Skill a').className).not.toContain('cursor-pointer');
    });
});
