// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { observeElementWidth } from '@/utils/app/observeElementWidth';

class FakeResizeObserver {
    static instances: FakeResizeObserver[] = [];
    observed: Element[] = [];
    disconnected = false;
    constructor(private callback: () => void) {
        FakeResizeObserver.instances.push(this);
    }
    observe(element: Element) { this.observed.push(element); }
    unobserve() {}
    disconnect() { this.disconnected = true; }
    fire() { this.callback(); }
}

class FakeMutationObserver {
    static instances: FakeMutationObserver[] = [];
    targets: { node: Node; options: MutationObserverInit }[] = [];
    disconnected = false;
    constructor(private callback: () => void) {
        FakeMutationObserver.instances.push(this);
    }
    observe(node: Node, options: MutationObserverInit) { this.targets.push({ node, options }); }
    disconnect() { this.disconnected = true; }
    takeRecords() { return []; }
    fire() { this.callback(); }
}

const ctors = {
    ResizeObserverCtor: FakeResizeObserver as unknown as typeof ResizeObserver,
    MutationObserverCtor: FakeMutationObserver as unknown as typeof MutationObserver,
};

const makeContainer = (width: number) => {
    const element = document.createElement('div');
    element.className = 'chatcontainer';
    let current = width;
    element.getBoundingClientRect = () => ({ width: current } as DOMRect);
    return { element, setWidth: (w: number) => { current = w; } };
};

afterEach(() => {
    document.body.innerHTML = '';
    FakeResizeObserver.instances = [];
    FakeMutationObserver.instances = [];
});

describe('observeElementWidth', () => {
    it('reports the width of an element already in the DOM and watches it with a ResizeObserver, not a MutationObserver', () => {
        const { element } = makeContainer(640);
        document.body.appendChild(element);
        const onWidth = vi.fn();

        observeElementWidth({ selector: '.chatcontainer', onWidth, ...ctors });

        expect(onWidth).toHaveBeenCalledTimes(1);
        expect(onWidth).toHaveBeenCalledWith(640);
        expect(FakeResizeObserver.instances).toHaveLength(1);
        expect(FakeResizeObserver.instances[0].observed).toEqual([element]);
        expect(FakeMutationObserver.instances).toHaveLength(0);
    });

    it('waits for a late element with a childList-only MutationObserver on the root, reports its width, then disconnects that observer', () => {
        const onWidth = vi.fn();

        observeElementWidth({ selector: '.chatcontainer', onWidth, ...ctors });

        expect(onWidth).not.toHaveBeenCalled();
        expect(FakeMutationObserver.instances).toHaveLength(1);
        const waiter = FakeMutationObserver.instances[0];
        expect(waiter.targets).toEqual([{ node: document.body, options: { childList: true, subtree: true } }]);

        waiter.fire();
        expect(onWidth).not.toHaveBeenCalled();
        expect(waiter.disconnected).toBe(false);

        const { element } = makeContainer(512);
        document.body.appendChild(element);
        waiter.fire();

        expect(onWidth).toHaveBeenCalledWith(512);
        expect(waiter.disconnected).toBe(true);
        expect(FakeResizeObserver.instances[0].observed).toEqual([element]);
        expect(FakeMutationObserver.instances).toHaveLength(1);
    });

    it('reports the new width when the ResizeObserver fires after the element is resized', () => {
        const { element, setWidth } = makeContainer(640);
        document.body.appendChild(element);
        const onWidth = vi.fn();
        observeElementWidth({ selector: '.chatcontainer', onWidth, ...ctors });

        setWidth(400);
        FakeResizeObserver.instances[0].fire();

        expect(onWidth.mock.calls).toEqual([[640], [400]]);
    });

    it('does not report again when the ResizeObserver fires with the width unchanged', () => {
        const { element } = makeContainer(640);
        document.body.appendChild(element);
        const onWidth = vi.fn();
        observeElementWidth({ selector: '.chatcontainer', onWidth, ...ctors });

        FakeResizeObserver.instances[0].fire();
        FakeResizeObserver.instances[0].fire();

        expect(onWidth).toHaveBeenCalledTimes(1);
    });

    it('moves to a replacement element when the observed one leaves the DOM', () => {
        const first = makeContainer(640);
        document.body.appendChild(first.element);
        const onWidth = vi.fn();
        observeElementWidth({ selector: '.chatcontainer', onWidth, ...ctors });

        const second = makeContainer(300);
        first.element.replaceWith(second.element);
        FakeResizeObserver.instances[0].fire();

        expect(FakeResizeObserver.instances[0].disconnected).toBe(true);
        expect(FakeResizeObserver.instances[1].observed).toEqual([second.element]);
        expect(onWidth.mock.calls).toEqual([[640], [300]]);
    });

    it('starts waiting again when the observed element leaves the DOM with no replacement', () => {
        const first = makeContainer(640);
        document.body.appendChild(first.element);
        const onWidth = vi.fn();
        observeElementWidth({ selector: '.chatcontainer', onWidth, ...ctors });

        first.element.remove();
        FakeResizeObserver.instances[0].fire();

        expect(FakeResizeObserver.instances[0].disconnected).toBe(true);
        expect(FakeMutationObserver.instances).toHaveLength(1);

        const second = makeContainer(300);
        document.body.appendChild(second.element);
        FakeMutationObserver.instances[0].fire();

        expect(onWidth.mock.calls).toEqual([[640], [300]]);
        expect(FakeMutationObserver.instances[0].disconnected).toBe(true);
    });

    it('cleanup disconnects the ResizeObserver and nothing is reported afterwards', () => {
        const { element, setWidth } = makeContainer(640);
        document.body.appendChild(element);
        const onWidth = vi.fn();
        const cleanup = observeElementWidth({ selector: '.chatcontainer', onWidth, ...ctors });

        cleanup();
        setWidth(400);
        FakeResizeObserver.instances[0].fire();

        expect(FakeResizeObserver.instances[0].disconnected).toBe(true);
        expect(onWidth).toHaveBeenCalledTimes(1);
    });

    it('cleanup disconnects the waiting MutationObserver and a later element is not reported', () => {
        const onWidth = vi.fn();
        const cleanup = observeElementWidth({ selector: '.chatcontainer', onWidth, ...ctors });

        cleanup();
        document.body.appendChild(makeContainer(512).element);
        FakeMutationObserver.instances[0].fire();

        expect(FakeMutationObserver.instances[0].disconnected).toBe(true);
        expect(FakeResizeObserver.instances).toHaveLength(0);
        expect(onWidth).not.toHaveBeenCalled();
    });

    it('without a ResizeObserver, reports the width once for an existing element and does not throw', () => {
        const { element } = makeContainer(640);
        document.body.appendChild(element);
        const onWidth = vi.fn();

        const cleanup = observeElementWidth({
            selector: '.chatcontainer',
            onWidth,
            ResizeObserverCtor: null,
            MutationObserverCtor: ctors.MutationObserverCtor,
        });

        expect(onWidth).toHaveBeenCalledTimes(1);
        expect(onWidth).toHaveBeenCalledWith(640);
        expect(() => cleanup()).not.toThrow();
    });

    it('without a ResizeObserver, still waits for a late element and reports its width', () => {
        const onWidth = vi.fn();
        observeElementWidth({
            selector: '.chatcontainer',
            onWidth,
            ResizeObserverCtor: null,
            MutationObserverCtor: ctors.MutationObserverCtor,
        });

        document.body.appendChild(makeContainer(512).element);
        FakeMutationObserver.instances[0].fire();

        expect(onWidth).toHaveBeenCalledTimes(1);
        expect(onWidth).toHaveBeenCalledWith(512);
        expect(FakeMutationObserver.instances[0].disconnected).toBe(true);
    });
});
