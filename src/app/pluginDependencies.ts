type Version = [number, number, number];

function parse(version: string): Version | null {
    const match = /^v?(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/.exec(version.trim());
    return match ? [Number(match[1]), Number(match[2]), Number(match[3])] : null;
}

function compare(a: Version, b: Version): number {
    for (let i = 0; i < 3; i++) {
        if (a[i] !== b[i]) return a[i] - b[i];
    }
    return 0;
}

/** Supports `*`, exact (`1.2.3`), `>=1.2.3`, `~1.2.3` and `^1.2.3` ranges */
export function satisfies(version: string, range: string): boolean {
    range = range.trim();
    if (range === '*' || range === '') return parse(version) !== null;
    const v = parse(version);
    if (!v) return false;
    const op = /^(\^|~|>=)?(.*)$/.exec(range)!;
    const base = parse(op[2]);
    if (!base) return false;
    switch (op[1]) {
        case undefined:
            return compare(v, base) === 0;
        case '>=':
            return compare(v, base) >= 0;
        case '~':
            return compare(v, base) >= 0 && compare(v, [base[0], base[1] + 1, 0]) < 0;
        case '^': {
            const upper: Version = base[0] > 0 ? [base[0] + 1, 0, 0]
                : base[1] > 0 ? [0, base[1] + 1, 0]
                    : [0, 0, base[2] + 1];
            return compare(v, base) >= 0 && compare(v, upper) < 0;
        }
    }
    return false;
}

export function supportsApi(range: string): boolean {
    return satisfies(__PLUGIN_API_VERSION__, range);
}
