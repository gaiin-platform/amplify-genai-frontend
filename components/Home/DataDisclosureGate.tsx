import React, { useCallback, useEffect, useRef, useState } from 'react';
import Loader from '@/components/Loader/Loader';
import { sanitizeHtml } from '@/utils/sanitizeHtml';
import { acceptDataDisclosure, DataDisclosureContent } from '@/services/dataDisclosureService';

interface Props {
    disclosure: DataDisclosureContent | null;
    /** The signed-in user's email; the user must retype it to accept. */
    userEmail?: string | null;
    /** Set when the agreement could not be loaded; shows a Retry instead of an endless spinner. */
    loadError?: boolean;
    onRetry?: () => void;
    onAccepted: () => void;
    lightMode?: string;
}

/** Full-page Data Disclosure Agreement gate shared by the home page and the URL assistant page. */
export const DataDisclosureGate: React.FC<Props> = ({ disclosure, userEmail, loadError, onRetry, onAccepted, lightMode = '' }) => {
    const [inputEmail, setInputEmail] = useState('');
    const [hasScrolledToBottom, setHasScrolledToBottom] = useState(false);
    const [saving, setSaving] = useState(false);
    const [saveError, setSaveError] = useState(false);
    const scrollRef = useRef<HTMLDivElement>(null);

    const updateScrolled = useCallback((el: HTMLElement | null) => {
        if (!el) return;
        const scrollable = el.scrollHeight > el.clientHeight;
        const atBottom = el.scrollHeight - el.scrollTop <= el.clientHeight + 1;
        if (!scrollable || atBottom) setHasScrolledToBottom(true);
    }, []);

    // Short agreements that fit without scrolling count as read.
    useEffect(() => {
        if (disclosure?.html) requestAnimationFrame(() => updateScrolled(scrollRef.current));
    }, [disclosure, updateScrolled]);

    const accept = async () => {
        if (saving) return;
        if (!userEmail) {
            console.error('Session or user is undefined.');
            return;
        }
        if (inputEmail.toLowerCase() !== userEmail.toLowerCase()) {
            alert('The entered email does not match your account email.');
            return;
        }
        if (!hasScrolledToBottom) {
            alert('You must scroll to the bottom of the disclosure before accepting.');
            return;
        }
        setSaving(true);
        setSaveError(false);
        const saved = await acceptDataDisclosure();
        setSaving(false);
        if (saved) onAccepted();
        else setSaveError(true);
    };

    return (
        <main className={`flex h-screen w-screen flex-col text-sm ${lightMode}`}>
            <div className="flex flex-col items-center justify-center min-h-screen text-center dark:bg-[#444654] bg-white dark:text-white text-black">
                <h1 className="text-2xl font-bold dark:text-white">Amplify Data Disclosure Agreement</h1>
                {disclosure?.url && <a className="hover:text-blue-500" href={disclosure.url} target="_blank" rel="noopener noreferrer" style={{ textDecoration: 'underline', marginBottom: '10px' }}>Download the data disclosure agreement</a>}
                {disclosure && disclosure.html ? (
                    <>
                        {/* Scoped typography for Word-generated MsoNormal markup. */}
                        <style>{`
                            .disclosure-gate .MsoNormal,
                            .disclosure-gate p.MsoNormal,
                            .disclosure-gate li.MsoNormal,
                            .disclosure-gate div.MsoNormal {
                                margin: 0 0 8pt 0; line-height: 115%;
                                font-size: 12pt; font-family: "Times New Roman", serif;
                            }
                            .disclosure-gate h1.MsoNormal,
                            .disclosure-gate h2.MsoNormal,
                            .disclosure-gate h3.MsoNormal {
                                margin: 12pt 0 8pt 0; line-height: 115%;
                                font-size: 14pt; font-family: "Times New Roman", serif;
                            }
                            .disclosure-gate a { color: #467886; text-decoration: underline; }
                        `}</style>
                        <div
                            ref={scrollRef}
                            className="disclosure-gate data-disclosure dark:bg-[#343541] bg-gray-50 dark:text-white text-black text-left"
                            style={{
                                overflowY: 'scroll',
                                border: '1px solid #ccc',
                                padding: '20px',
                                marginBottom: '10px',
                                height: '500px',
                                width: '35%',
                            }}
                            onScroll={(e) => updateScrolled(e.currentTarget)}
                            dangerouslySetInnerHTML={{ __html: sanitizeHtml(disclosure.html ?? '') }}
                        />
                    </>
                ) : loadError ? (
                    <div role="alert" className="flex flex-col items-center justify-center" style={{ height: '500px', width: '30%' }}>
                        <p className="mb-4">Could not load the agreement.</p>
                        {onRetry && <button onClick={onRetry} style={{ padding: '4px 20px', borderRadius: '5px', border: '1px solid #ccc' }}>Retry</button>}
                    </div>
                ) : (
                    <div className="flex flex-col items-center justify-center" style={{ height: '500px', width: '30%' }}>
                        <Loader />
                        <p className="mt-4">Loading agreement...</p>
                    </div>
                )}
                <input
                    type="email"
                    placeholder="Enter your email"
                    value={inputEmail}
                    onChange={(e) => setInputEmail(e.target.value)}
                    style={{
                        marginBottom: '10px',
                        padding: '4px 10px',
                        borderRadius: '5px',
                        border: '1px solid #ccc',
                        color: 'black',
                        backgroundColor: 'white',
                        width: '300px',
                        boxSizing: 'border-box',
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter') accept(); }}
                />
                {saveError && <p role="alert" className="mb-2 text-red-500">Could not save your acceptance. Please try again.</p>}
                <button
                    onClick={accept}
                    disabled={saving || !disclosure?.html}
                    style={{
                        backgroundColor: 'white',
                        color: 'black',
                        fontWeight: 'bold',
                        padding: '4px 20px',
                        borderRadius: '5px',
                        border: '1px solid #ccc',
                        cursor: 'pointer',
                        transition: 'background-color 0.3s ease-in-out',
                        opacity: saving ? 0.6 : 1,
                    }}
                    onMouseOver={(e) => e.currentTarget.style.backgroundColor = '#48bb78'}
                    onMouseOut={(e) => e.currentTarget.style.backgroundColor = 'white'}
                >
                    Accept
                </button>
            </div>
        </main>
    );
};

export default DataDisclosureGate;
