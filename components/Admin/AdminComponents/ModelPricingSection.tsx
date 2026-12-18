import { FC, useEffect, useState } from "react";
import { ToggleOptionButtons } from "@/components/ReusableComponents/ToggleOptionButtons";
import {
    COST_UNIT_LABELS,
    CostUnit,
    costToDisplay,
    parseCostInput,
} from "./supportedModelsUtils";

export type CostKey = 'inputTokenCost' | 'outputTokenCost' | 'inputCachedTokenCost' | 'inputWriteCachedTokenCost';

export const COST_FIELDS: { key: CostKey; label: string; description: string }[] = [
    { key: 'inputTokenCost', label: 'Input', description: "Cost of input (prompt) tokens" },
    { key: 'outputTokenCost', label: 'Output', description: "Cost of output (completion) tokens" },
    { key: 'inputCachedTokenCost', label: 'Cached input (read)', description: "Cost of input tokens read from the prompt cache" },
    { key: 'inputWriteCachedTokenCost', label: 'Cached input (write)', description: "Cost of input tokens written to the prompt cache" },
];

/** Unit switch shared by the editor and the table. Switching only changes how costs are displayed. */
export const CostUnitToggle: FC<{ unit: CostUnit; onChange: (u: CostUnit) => void }> = ({ unit, onChange }) => (
    <ToggleOptionButtons
        options={[
            { id: 'perM', name: 'per 1M tokens', title: 'Show and enter costs per 1,000,000 tokens' },
            { id: 'perK', name: 'per 1K tokens', title: 'Show and enter costs per 1,000 tokens' },
        ]}
        selected={unit}
        onToggle={(id: string) => onChange(id as CostUnit)}
    />
);

interface CostInputProps {
    id: string;
    /** stored value, always per 1K tokens */
    stored: number;
    unit: CostUnit;
    onChange: (perK: number) => void;
}

/**
 * Text input that shows a stored per-1K cost in the chosen unit. It keeps what the admin is typing
 * in local state, so "0." or an empty box are not rewritten mid-edit, and converts with decimal
 * string math so there is no floating point drift.
 */
export const CostInput: FC<CostInputProps> = ({ id, stored, unit, onChange }) => {
    const [draft, setDraft] = useState<string>(() => costToDisplay(stored, unit));

    // follow external changes (unit switch, template load) but never fight the user's typing
    useEffect(() => {
        if ((parseCostInput(draft, unit) ?? 0) !== stored) setDraft(costToDisplay(stored, unit));
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [stored, unit]);

    return (
        <div className="flex items-center rounded border border-neutral-500 dark:border-neutral-800 dark:border-opacity-50 dark:bg-[#40414F] bg-gray-200 focus-within:ring-1 focus-within:ring-blue-500">
            <span className="pl-2 text-neutral-500 dark:text-neutral-400">$</span>
            <input
                id={id}
                type="text"
                inputMode="decimal"
                autoComplete="off"
                spellCheck={false}
                aria-label={`${id} (${COST_UNIT_LABELS[unit]})`}
                className="w-[110px] bg-transparent px-1 py-1 text-right tabular-nums dark:text-neutral-100 text-neutral-900 focus:outline-none"
                value={draft}
                onChange={(e) => {
                    const text = e.target.value;
                    if (!/^\d*\.?\d*$/.test(text)) return; // digits and one decimal point only
                    setDraft(text);
                    onChange(parseCostInput(text, unit) ?? 0);
                }}
                onBlur={() => setDraft(costToDisplay(stored, unit))}
            />
            <span className="pr-2 text-xs whitespace-nowrap text-neutral-500 dark:text-neutral-400">
                / {COST_UNIT_LABELS[unit]} tokens
            </span>
        </div>
    );
};

interface SectionProps {
    values: Record<CostKey, number>;
    unit: CostUnit;
    onUnitChange: (u: CostUnit) => void;
    onCostChange: (key: CostKey, perK: number) => void;
}

export const ModelPricingSection: FC<SectionProps> = ({ values, unit, onUnitChange, onCostChange }) => (
    <div id="modelPricing" className="mt-2 rounded-md border border-neutral-400 dark:border-[#40414F] p-3 text-neutral-900 dark:text-neutral-200">
        <div className="flex flex-row items-center justify-between gap-3 mb-2">
            <span className="font-bold text-[0.95rem]">Pricing</span>
            <CostUnitToggle unit={unit} onChange={onUnitChange} />
        </div>
        <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-sm">
            {COST_FIELDS.map(({ key, label, description }) => (
                <div key={key} className="contents" title={description}>
                    <label htmlFor={`${key}Input`} className="whitespace-nowrap">{label}</label>
                    <CostInput id={`${key}Input`} stored={values[key] ?? 0} unit={unit}
                               onChange={(v) => onCostChange(key, v)} />
                </div>
            ))}
        </div>
        <div className="mt-2 text-xs text-neutral-500 dark:text-neutral-400">
            Costs are saved per 1K tokens; the unit above only changes how they are entered and shown.
        </div>
    </div>
);
