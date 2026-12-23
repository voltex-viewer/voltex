export interface TextValue {
    text: string;
    value?: number;
}

export interface SerializableConversion {
    fnBody: string;
    context: Record<string, unknown>;
}

export interface SerializableConversionData {
    conversion: SerializableConversion | null;
    textValues: TextValue[];
    unit: string | null;
}

export function deserializeConversion(data: SerializableConversionData): undefined | ((value: number) => number | string) {
    if (data.conversion === null) {
        return undefined;
    }

    const { fnBody, context } = data.conversion;
    const contextKeys = Object.keys(context);
    const contextValues = Object.values(context);
    
    const bind = new Function(...contextKeys, `return function(value) { ${fnBody} }`);
    return bind(...contextValues) as (value: number) => number | string;
}
