// @vitest-environment jsdom
import React, { useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The real CodeBlock pulls in the syntax highlighter; a stand-in is enough to exercise the hook.
vi.mock('@/components/Markdown/CodeBlock', () => {
    const { memo } = require('react');
    const CodeBlock = memo(function CodeBlock({ value }: { value: string }) {
        return <pre data-testid="codeblock">{value}</pre>;
    });
    return { CodeBlock };
});

import { CodeBlock } from '@/components/Markdown/CodeBlock';
import { MemoizedReactMarkdown } from '@/components/Markdown/MemoizedReactMarkdown';
import { useStableCodeRenderer } from '../useStableCodeRenderer';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const lifecycle = { mounts: 0, unmounts: 0, renders: 0 };

/** Stand-in for the artifact card: counts mounts, unmounts and renders. */
const Card: React.FC<{ content: string; ready: boolean }> = ({ content, ready }) => {
    lifecycle.renders++;
    useEffect(() => {
        lifecycle.mounts++;
        return () => { lifecycle.unmounts++; };
    }, []);
    return <div data-testid="card" data-ready={String(ready)}>{content.length}</div>;
};

type Variant = 'keyed' | 'unkeyed';

const Harness: React.FC<{ markdown: string; variant: Variant; ready?: boolean }> = ({ markdown, variant, ready = false }) => {
    const stabilizeCode = useStableCodeRenderer();
    return (
        <MemoizedReactMarkdown
            components={stabilizeCode({
                code({ inline, className, children }: any) {
                    const match = /language-(\w+)/.exec(className || '');
                    if (!inline && match?.[1] === 'autoArtifacts') {
                        return variant === 'keyed'
                            ? <Card key="autoArtifacts" content={String(children)} ready={ready} />
                            : <Card content={String(children)} ready={ready} />;
                    }
                    if (!inline) return <CodeBlock language={match?.[1] ?? ''} value={String(children)} />;
                    return <code className={className}>{children}</code>;
                },
            })}
        >
            {markdown}
        </MemoizedReactMarkdown>
    );
};

async function mount() {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const render = (props: React.ComponentProps<typeof Harness>) => act(async () => root.render(<Harness {...props} />));
    return { host, root, render };
}

// An unfinished fence, growing token by token, as it does while the request JSON streams in.
const streamed = (n: number) => 'Here you go:\n\n```autoArtifacts\n{"type":"document","name":"' + 'x'.repeat(n);

describe('useStableCodeRenderer', () => {
    beforeEach(() => {
        document.body.innerHTML = '';
        lifecycle.mounts = lifecycle.unmounts = lifecycle.renders = 0;
    });

    it('keeps an explicitly keyed block mounted across streamed tokens', async () => {
        const { host, render } = await mount();
        await render({ markdown: streamed(1), variant: 'keyed' });
        const first = host.querySelector('[data-testid="card"]');
        expect(first).not.toBeNull();

        for (let n = 2; n <= 12; n++) await render({ markdown: streamed(n), variant: 'keyed' });

        expect(host.querySelector('[data-testid="card"]')).toBe(first); // same DOM node
        expect(lifecycle.mounts).toBe(1);
        expect(lifecycle.unmounts).toBe(0);
        expect(lifecycle.renders).toBeGreaterThan(1); // it still receives the new content
    });

    it('passes later prop changes (ready flipping) to the same instance', async () => {
        const { host, render } = await mount();
        await render({ markdown: streamed(3), variant: 'keyed', ready: false });
        const card = host.querySelector('[data-testid="card"]');
        expect(card?.getAttribute('data-ready')).toBe('false');
        // Streaming ended: same text plus the closing fence changes children, ready becomes true.
        await render({ markdown: streamed(3) + '\n```\n', variant: 'keyed', ready: true });
        expect(host.querySelector('[data-testid="card"]')).toBe(card);
        expect(card?.getAttribute('data-ready')).toBe('true');
        expect(lifecycle.mounts).toBe(1);
    });

    it('still remounts an unkeyed non-code element on every render (previous behaviour is kept)', async () => {
        const { host, render } = await mount();
        await render({ markdown: streamed(1), variant: 'unkeyed' });
        const first = host.querySelector('[data-testid="card"]');
        for (let n = 2; n <= 5; n++) await render({ markdown: streamed(n), variant: 'unkeyed' });
        expect(host.querySelector('[data-testid="card"]')).not.toBe(first);
        expect(lifecycle.mounts).toBe(5);
        expect(lifecycle.unmounts).toBe(4);
    });

    it('keeps plain code blocks mounted while their text grows (the #361 behaviour)', async () => {
        const { host, render } = await mount();
        await render({ markdown: '```js\nconst a', variant: 'keyed' });
        const block = host.querySelector('[data-testid="codeblock"]');
        expect(block).not.toBeNull();
        await render({ markdown: '```js\nconst a = 1;', variant: 'keyed' });
        expect(host.querySelector('[data-testid="codeblock"]')).toBe(block);
        expect(block?.textContent).toContain('const a = 1;');
    });

    it('keeps inline <code> mounted', async () => {
        const { host, render } = await mount();
        await render({ markdown: 'use `foo` here', variant: 'keyed' });
        const code = host.querySelector('code');
        await render({ markdown: 'use `foo` here and there', variant: 'keyed' });
        expect(host.querySelector('code')).toBe(code);
    });
});
