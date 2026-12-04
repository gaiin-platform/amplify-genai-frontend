export interface ObserveElementWidthOptions {
    /** CSS selector of the element whose width is reported. */
    selector: string;
    /** Called with the element's border-box width each time that width changes. */
    onWidth: (width: number) => void;
    /** Node searched for the element and watched while the element is missing. Defaults to document.body. */
    root?: ParentNode & Node;
    /** Pass null to run without a ResizeObserver. */
    ResizeObserverCtor?: typeof ResizeObserver | null;
    MutationObserverCtor?: typeof MutationObserver;
}

/**
 * Reports the width of the first element matching `selector` under `root`.
 *
 * A ResizeObserver on the element drives the measurements, so nothing runs
 * while the element keeps its size. While no element matches, a childList-only
 * MutationObserver on `root` waits for one and is disconnected as soon as it
 * appears. A rendered element that leaves the DOM shrinks to zero, which fires
 * the ResizeObserver; the element is then released and the search starts again.
 * An element that is already zero-sized when it is removed fires nothing.
 *
 * Where ResizeObserver does not exist, the width is reported once when the
 * element is found.
 *
 * Returns a cleanup function that disconnects every observer.
 */
export const observeElementWidth = ({
    selector,
    onWidth,
    root = document.body,
    ResizeObserverCtor = globalThis.ResizeObserver,
    MutationObserverCtor = globalThis.MutationObserver,
}: ObserveElementWidthOptions): (() => void) => {
    let disposed = false;
    let target: Element | null = null;
    let lastWidth: number | undefined;
    let resizeObserver: ResizeObserver | null = null;
    let mutationObserver: MutationObserver | null = null;

    const stopWaiting = () => {
        mutationObserver?.disconnect();
        mutationObserver = null;
    };

    const release = () => {
        resizeObserver?.disconnect();
        resizeObserver = null;
        target = null;
    };

    const measure = () => {
        if (disposed || !target) return;
        if (!target.isConnected) {
            release();
            find();
            return;
        }
        const width = target.getBoundingClientRect().width;
        if (width === lastWidth) return;
        lastWidth = width;
        onWidth(width);
    };

    const attach = (element: Element) => {
        stopWaiting();
        target = element;
        if (ResizeObserverCtor) {
            resizeObserver = new ResizeObserverCtor(measure);
            resizeObserver.observe(element);
        }
        measure();
    };

    const find = () => {
        const element = root.querySelector(selector);
        if (element) {
            attach(element);
            return;
        }
        if (mutationObserver) return;
        mutationObserver = new MutationObserverCtor(() => {
            if (disposed) return;
            const found = root.querySelector(selector);
            if (found) attach(found);
        });
        mutationObserver.observe(root, { childList: true, subtree: true });
    };

    find();

    return () => {
        disposed = true;
        stopWaiting();
        release();
    };
};
