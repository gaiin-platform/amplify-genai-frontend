import { FC, useEffect, useRef, useState } from "react";
import { IconChevronDown, IconX } from "@tabler/icons-react";
import { SupportedModel } from "@/types/admin";
import { filterTemplateOptions } from "./supportedModelsUtils";

interface Props {
    models: SupportedModel[];
    selectedId: string;
    onSelect: (modelId: string) => void;
    onClear: () => void;
}

/** Searchable "start from an existing model" selector for the add-model form. */
export const ModelTemplatePicker: FC<Props> = ({ models, selectedId, onSelect, onClear }) => {
    const [isOpen, setIsOpen] = useState(false);
    const [query, setQuery] = useState('');
    const containerRef = useRef<HTMLDivElement>(null);

    const selected = models.find((m) => m.id === selectedId);
    const options = filterTemplateOptions(models, query);

    useEffect(() => {
        if (!isOpen) return;
        const handleOutside = (e: MouseEvent) => {
            if (containerRef.current && !containerRef.current.contains(e.target as Node)) setIsOpen(false);
        };
        document.addEventListener('mousedown', handleOutside);
        return () => document.removeEventListener('mousedown', handleOutside);
    }, [isOpen]);

    return (
        <div ref={containerRef} className="relative mb-3 grid grid-cols-[122px_1fr] mr-2">
            <label htmlFor="modelTemplateSearch"
                   className="border border-neutral-400 dark:border-[#40414F] p-2 rounded-l text-[0.9rem] whitespace-nowrap text-center text-gray-700 dark:text-neutral-200"
                   title="Copy an existing model's values (except ID, name and availability) into this form">
                Start from
            </label>
            <div className="flex items-center rounded-r border border-neutral-500 dark:bg-[#40414F] bg-gray-200 dark:border-neutral-800 dark:border-opacity-50">
                <input
                    id="modelTemplateSearch"
                    role="combobox"
                    aria-expanded={isOpen}
                    aria-controls="modelTemplateList"
                    autoComplete="off"
                    spellCheck={false}
                    className="w-full border-0 px-4 py-1 bg-transparent dark:text-neutral-100 text-neutral-900 focus:outline-none"
                    placeholder={selected ? `${selected.name} (${selected.id})` : "Search existing models to use as a template (optional)"}
                    value={query}
                    onFocus={() => setIsOpen(true)}
                    onChange={(e) => { setQuery(e.target.value); setIsOpen(true); }}
                    onKeyDown={(e) => {
                        if (e.key === 'Escape') { e.stopPropagation(); setIsOpen(false); }
                        if (e.key === 'Enter' && options.length > 0 && isOpen) {
                            e.preventDefault();
                            onSelect(options[0].id);
                            setQuery('');
                            setIsOpen(false);
                        }
                    }}
                />
                {selected && (
                    <button type="button" id="clearModelTemplate" title="Clear template"
                            className="px-1 text-neutral-500 hover:text-neutral-900 dark:text-neutral-400 dark:hover:text-neutral-100"
                            onClick={() => { setQuery(''); setIsOpen(false); onClear(); }}>
                        <IconX size={16} />
                    </button>
                )}
                <IconChevronDown size={16} className="mr-2 flex-shrink-0 text-neutral-500 dark:text-neutral-300 pointer-events-none" />
            </div>
            {isOpen && (
                <ul id="modelTemplateList" role="listbox"
                    className="absolute left-0 right-0 top-full z-[9999] mt-1 max-h-[40vh] overflow-auto rounded-lg border border-neutral-200 bg-white py-1 text-sm shadow-lg ring-1 ring-black ring-opacity-5 dark:border-neutral-600 dark:bg-[#343541]">
                    {options.length === 0 && (
                        <li className="px-4 py-2 text-neutral-500 dark:text-neutral-400">No matching models</li>
                    )}
                    {options.map((m) => (
                        <li key={m.id} role="option" aria-selected={m.id === selectedId}
                            // mousedown + preventDefault keeps focus in the search box
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => { onSelect(m.id); setQuery(''); setIsOpen(false); }}
                            className={`flex cursor-pointer items-center justify-between gap-3 px-4 py-2 text-neutral-900 hover:bg-neutral-100 dark:text-white dark:hover:bg-neutral-600 ${m.id === selectedId ? 'font-medium' : ''}`}>
                            <span className="truncate">{m.name}</span>
                            <span className="flex-shrink-0 text-xs text-neutral-500 dark:text-neutral-400">
                                {m.provider ? `${m.provider} · ` : ''}{m.id}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
        </div>
    );
};
