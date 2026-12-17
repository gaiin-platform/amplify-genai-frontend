/**
 * ParameterBindingEditor — per-parameter AI/Manual binding, in the new UI.
 *
 * Replaces `components/AssistantApi/ApiParameterBindingEditor` at this call site;
 * that component is untouched and still serves the classic editor
 * (NEW_UI_GUIDE §1). Prop names are kept identical so the port is a swap.
 *
 * This component is deliberately controlled and stateless: the draft
 * (`paramModes` / `paramValues`) lives in the panel, which seeds it from the
 * op's saved bindings via `toolSelectionModel#bindingsToDraft`. The old editors
 * kept the draft locally and mounted it *empty*, so editing one parameter of a
 * saved op rebuilt the binding map from nothing and wiped every other parameter
 * the user had configured.
 *
 * Required/optional is a label rather than the old red asterisk / green dash
 * pair, which spent two semantic colors on a distinction that reads better as a
 * word.
 */

import React, { useId } from 'react';
import { IconPlus, IconRobot, IconUserCog, IconX } from '@tabler/icons-react';
import { OpBindingMode, Schema } from '@/types/op';
import { bindingInputValue, getArrayItemError, parseBindingJson, validateManualParam } from '../../shared/opParamValidation';

export interface ParameterBindingEditorProps {
    paramSource: Schema | undefined;
    paramModes: Record<string, OpBindingMode>;
    paramValues: Record<string, string>;
    onParamModeChange: (param: string, mode: OpBindingMode) => void;
    onParamValueChange: (param: string, value: string) => void;
    validateManual?: boolean;
}

/** Port of ApiParameterBindingEditor#formatOperationName. */
const formatParamName = (name: string): string =>
    name
        .split('_')
        .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
        .join(' ')
        .replace(/([A-Z])/g, ' $1')
        .trim()
        .replace(/\s+/g, ' ');

const MODES: { id: OpBindingMode; label: string; icon: typeof IconRobot; title: string }[] = [
    {
        id: 'ai',
        label: 'AI',
        icon: IconRobot,
        title: 'Let AI generate the parameter value. Add hints to influence it (optional).',
    },
    {
        id: 'manual',
        label: 'Manual',
        icon: IconUserCog,
        title: 'Manually specify the parameter value.',
    },
];

const readArray = (raw: string): unknown[] | undefined => {
    if (!raw.trim()) return [];
    try {
        const value = parseBindingJson(raw);
        return Array.isArray(value) ? value : undefined;
    } catch {
        return undefined;
    }
};

const arrayItemValue = (text: string, itemType?: string) => {
    if (!itemType || itemType === 'string') return text;
    try {
        return parseBindingJson(text);
    } catch {
        // Keep partial input editable and let item validation show the error.
        return text;
    }
};

export const ParameterBindingEditor: React.FC<ParameterBindingEditorProps> = ({
    paramSource,
    paramModes,
    paramValues,
    onParamModeChange,
    onParamValueChange,
    validateManual = false,
}) => {
    const id = useId();
    const properties = paramSource?.properties;

    if (!properties || Object.keys(properties).length === 0) {
        return (
            <p style={{ margin: 0, fontSize: 12, color: 'var(--text-muted)', textAlign: 'center' }}>
                No parameters to configure.
            </p>
        );
    }

    return (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {Object.entries(properties).map(([paramName, paramInfo]: [string, any]) => {
                const mode: OpBindingMode = paramModes[paramName] ?? 'ai';
                const required = paramSource?.required?.includes(paramName);
                const inputId = `${id}-${paramName}`;
                const raw = paramValues[paramName] ?? '';
                const manual = validateManual && mode === 'manual';
                const { error, warning } = manual
                    ? validateManualParam(paramName, raw, paramInfo)
                    : { error: undefined, warning: undefined };
                const options: unknown[] | undefined = manual
                    ? paramInfo.enum ?? (paramInfo.type === 'boolean' ? [true, false] : undefined)
                    : undefined;
                const items = manual && !options && paramInfo.type === 'array' ? readArray(raw) : undefined;
                const hints = manual ? [
                    paramInfo.minimum !== undefined && `Minimum ${paramInfo.minimum}`,
                    paramInfo.maximum !== undefined && `Maximum ${paramInfo.maximum}`,
                    paramInfo.multipleOf !== undefined && `Multiple of ${paramInfo.multipleOf}`,
                    paramInfo.default !== undefined && `Default ${bindingInputValue(paramInfo.default)}`,
                    paramInfo.type === 'array' && !options && !items && 'Enter a JSON array to restore the list',
                    paramInfo.type === 'object' && !options && 'Enter a JSON object',
                ].filter(Boolean).join(' · ') : '';
                const helper = [error || warning, hints, paramInfo.description].filter(Boolean).join(' ');
                const control = {
                    id: inputId,
                    value: raw,
                    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
                        onParamValueChange(paramName, event.target.value),
                    'aria-invalid': error ? true : undefined,
                    'aria-describedby': helper ? `${inputId}-help` : undefined,
                    className: 'min-w-[140px] flex-1 rounded-[6px] border bg-[--bg-app] px-[9px] py-[6px] text-[12.5px] text-[--text-primary] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[--accent]',
                    style: { borderColor: error ? 'var(--text-error)' : 'var(--border-subtle)' },
                };

                return (
                    <div
                        key={paramName}
                        style={{
                            border: '1px solid var(--border-subtle)',
                            borderRadius: 8,
                            background: 'var(--bg-card)',
                            padding: 10,
                        }}
                    >
                        {/* Name + type + required */}
                        <div
                            style={{
                                display: 'flex',
                                alignItems: 'baseline',
                                gap: 6,
                                flexWrap: 'wrap',
                                marginBottom: 8,
                            }}
                        >
                            <label
                                htmlFor={inputId}
                                style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-primary)' }}
                            >
                                {formatParamName(paramName)}
                            </label>
                            {paramInfo?.type && (
                                <span style={{ fontSize: 11, color: 'var(--text-muted)' }}>
                                    {paramInfo.type}
                                </span>
                            )}
                            <span
                                style={{
                                    fontSize: 11,
                                    color: required ? 'var(--text-secondary)' : 'var(--text-muted)',
                                    fontWeight: required ? 500 : 400,
                                }}
                            >
                                {required ? 'required' : 'optional'}
                            </span>
                        </div>

                        {/* Mode toggle + value */}
                        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                            <div
                                role="group"
                                aria-label={`How to fill ${formatParamName(paramName)}`}
                                style={{
                                    display: 'flex',
                                    flexShrink: 0,
                                    border: '1px solid var(--border-subtle)',
                                    borderRadius: 6,
                                    overflow: 'hidden',
                                }}
                            >
                                {MODES.map(({ id, label, icon: Icon, title }) => {
                                    const active = mode === id;
                                    return (
                                        <button
                                            key={id}
                                            type="button"
                                            title={title}
                                            aria-pressed={active}
                                            onClick={() => onParamModeChange(paramName, id)}
                                            style={{
                                                display: 'flex',
                                                alignItems: 'center',
                                                gap: 4,
                                                padding: '5px 9px',
                                                border: 'none',
                                                background: active ? 'var(--accent)' : 'transparent',
                                                color: active ? 'var(--accent-fg)' : 'var(--text-secondary)',
                                                fontSize: 11.5,
                                                fontWeight: active ? 500 : 400,
                                                fontFamily: 'inherit',
                                                cursor: 'pointer',
                                                transition: 'background 100ms ease, color 100ms ease',
                                            }}
                                        >
                                            <Icon size={13} aria-hidden="true" />
                                            {label}
                                        </button>
                                    );
                                })}
                            </div>

                            {options ? (
                                <select {...control}>
                                    <option value="">Choose a value</option>
                                    {error && raw && !options.some((option) => bindingInputValue(option) === raw) &&
                                        <option value={raw} disabled>{raw}</option>}
                                    {options.map((option) => {
                                        const value = bindingInputValue(option);
                                        return <option key={value} value={value}>{value}</option>;
                                    })}
                                </select>
                            ) : items ? (
                                <div className="min-w-[140px] flex-1 space-y-1.5">
                                    {items.map((item, index) => (
                                        <div key={index} className="flex items-center gap-1">
                                            <input {...control} id={index === 0 ? inputId : `${inputId}-${index}`}
                                                aria-label={`${formatParamName(paramName)} item ${index + 1}`}
                                                aria-invalid={Boolean(getArrayItemError(paramInfo, item)) || undefined}
                                                style={{ borderColor: getArrayItemError(paramInfo, item) ? 'var(--text-error)' : 'var(--border-subtle)' }}
                                                value={bindingInputValue(item)}
                                                onChange={(event) => onParamValueChange(paramName, JSON.stringify(
                                                    items.map((entry, position) => position === index
                                                        ? arrayItemValue(event.target.value, paramInfo.items?.type) : entry),
                                                ))} />
                                            <button type="button" aria-label={`Remove item ${index + 1}`}
                                                className="rounded p-1 text-[--text-muted] hover:bg-[--bg-hover]"
                                                onClick={() => onParamValueChange(paramName, JSON.stringify(
                                                    items.filter((_entry, position) => position !== index),
                                                ))}><IconX size={14} /></button>
                                        </div>
                                    ))}
                                    <button type="button" id={items.length === 0 ? inputId : undefined}
                                        aria-label={`Add item to ${formatParamName(paramName)}`}
                                        aria-describedby={control['aria-describedby']}
                                        className="flex items-center gap-1 rounded px-2 py-1 text-xs text-[--text-secondary] hover:bg-[--bg-hover]"
                                        onClick={() => onParamValueChange(paramName, JSON.stringify([...items, '']))}>
                                        <IconPlus size={13} />Add item
                                    </button>
                                </div>
                            ) : manual && (paramInfo.type === 'array' || paramInfo.type === 'object') ? (
                                <textarea {...control} rows={2} spellCheck={false} />
                            ) : (
                                <input
                                    {...control}
                                    type="text"
                                    inputMode={manual && ['integer', 'number'].includes(paramInfo.type) ? 'decimal' : undefined}
                                    placeholder={mode === 'manual'
                                        ? `Enter ${formatParamName(paramName)}…`
                                        : 'Hints for the AI (optional)'}
                                />
                            )}
                        </div>

                        {helper && (
                            <p id={`${inputId}-help`} style={{ margin: '7px 0 0', fontSize: 11.5, color: 'var(--text-muted)', lineHeight: 1.45 }}>
                                {error && <span style={{ color: 'var(--text-error)' }}>{error} </span>}
                                {[warning, hints, paramInfo.description].filter(Boolean).join(' ')}
                            </p>
                        )}
                    </div>
                );
            })}
        </div>
    );
};

export default ParameterBindingEditor;
